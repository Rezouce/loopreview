import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Agents, type CreateResult } from "../src/core/agents.ts";
import type { Notification } from "../src/core/notify.ts";
import type { GhRunner } from "../src/core/pr.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen, type LocalServer } from "../src/server/server.ts";
import { lines, makeRepo, TEST_DELIVERY, type Repo } from "./helpers.ts";

/*
 * Décision humaine (§5), création de la PR et branche disparue, depuis l'interface : routes du
 * serveur, refus attendus et notifications à l'owner.
 */

/* ---------- serveur http de test qui reçoit les notifications ---------- */

const received: { path: string; body: Notification }[] = [];
let hookServer: http.Server;
let hookPort = 0;
const hook = (path: string) => `http://127.0.0.1:${hookPort}${path}`;
const got = (path: string) => received.filter((x) => x.path === path).map((x) => x.body);

beforeAll(async () => {
  hookServer = http.createServer((rq, rs) => {
    const chunks: Buffer[] = [];
    rq.on("data", (c: Buffer) => chunks.push(c));
    rq.on("end", () => {
      received.push({ path: rq.url ?? "/", body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      rs.writeHead(200);
      rs.end();
    });
  });
  hookPort = await listen(hookServer, 0);
});
afterAll(
  () =>
    new Promise<void>((resolve) => {
      hookServer.close(() => resolve());
      hookServer.closeAllConnections();
    }),
);

/* ---------- une revue d'agents, servie à l'interface ---------- */

const manifest = { version: 1, review: "code", summary: "Exporte la liste en CSV." };

let repo: Repo;
let reviews: Reviews;
let agents: Agents;
let local: LocalServer;
let configDir: string;
let scratch: string;
let base: string;
let P: string;
let owner: CreateResult;
let reviewerKey: string;
/** gh factice : chaque test choisit sa réponse ; les appels sont notés avec le corps lu à ce moment-là. */
let ghReply: ReturnType<GhRunner>;
let ghCalls: { args: string[]; body: string | null }[];

beforeEach(async () => {
  received.length = 0;
  repo = makeRepo();
  repo.write("a.ts", lines(10));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat");
  repo.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
  repo.commit("feat");
  scratch = mkdtempSync(join(tmpdir(), "lr-decision-"));
  reviews = new Reviews(repo.dir);
  agents = new Agents(reviews);
  owner = agents.create({ payload: { title: "Export CSV", manifest }, baseDir: scratch, notify: { kind: "url", url: hook("/owner") } });
  reviewerKey = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/reviewer") }).key;
  configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
  const projects = new Projects(configDir);
  P = `/api/p/${projects.add(repo.dir).project.id}`;
  ghCalls = [];
  ghReply = { status: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" };
  const gh: GhRunner = (args) => {
    const i = args.indexOf("--body-file");
    const file = i >= 0 ? args[i + 1]! : null;
    ghCalls.push({ args, body: file && existsSync(file) ? readFileSync(file, "utf8") : null });
    return ghReply;
  };
  local = createServer({ projects, webDir: null, pollMs: 0, delivery: TEST_DELIVERY, gh });
  base = `http://127.0.0.1:${await listen(local.server, 0)}`;
});
afterEach(async () => {
  await local.close();
  repo.cleanup();
  rmSync(configDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-loopreview": "1" }) => {
  const res = await fetch(base + P + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  return { status: res.status, json: (await res.json()) as any };
};
const ok = async (method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json;
};
const view = () => ok("GET", `/reviews/${owner.review.id}`);
const R = () => `/reviews/${owner.review.id}`;
/** Le corps d'« Approuver » : la publication que montre la vue, comme le fait l'interface. */
const seen = async () => ({ publication: (await view()).publication.uid });
/** Le reviewer approuve la dernière publication, comme lr publish --key. */
const reviewerApproves = () => {
  const ref = agents.key(reviewerKey);
  const n = ref.review.rounds.filter((x) => x.role === "author").length;
  agents.publish(ref, { publication: n, verdict: "approve" }, scratch);
};

describe("panneau des participants", () => {
  it("donne l'owner puis les reviewers, leur état, leur verdict, sans clé ni contact", async () => {
    reviewerApproves();
    const v = await view();
    expect(v.participants.map((p: any) => [p.role, p.name, p.state, p.verdict, p.here, p.counted])).toEqual([
      ["owner", "owner", "active", null, true, true],
      ["reviewer", "reviewer 1", "active", "approve", true, true],
    ]);
    expect(v.publication).toMatchObject({ n: 1, revision: 1, review: "code" });
    const text = JSON.stringify(v.participants);
    expect(text).not.toContain(owner.key);
    expect(text).not.toContain(hook("/owner"));
  });
});

describe("décision humaine : approuver", () => {
  it("enregistre un round humain approve sur la dernière publication, rend la revue prête et prévient l'owner", async () => {
    expect((await view()).summary).toMatchObject({ readyForPr: false, notReady: "en attente de l'approbation de reviewer 1" });
    const round = await ok("POST", `${R()}/approve`, await seen());
    expect(round).toMatchObject({ verdict: "approve", role: "reviewer", author: { name: "Humain Test", agent: false } });
    const s = (await view()).summary;
    expect(s).toMatchObject({ readyForPr: true, approvedBy: ["Humain Test"] });
    await local.deliveries();
    expect(got("/owner").map((n) => n.event)).toEqual(["approved"]);
    expect(got("/owner")[0]!.message).toContain("Humain Test (humain) a approuvé la revue");
    expect(got("/reviewer")).toEqual([]);
  });

  it("approuve sans rendre prête une revue qui a des commits non publiés", async () => {
    repo.write("b.ts", "b\n");
    repo.commit("pas encore publié");
    await ok("POST", `${R()}/approve`, await seen());
    const s = (await view()).summary;
    expect(s.readyForPr).toBe(false);
    expect(s.notReady).toBe("1 commit pas encore publié par l'owner");
  });

  it("refuse d'approuver une publication dépassée : l'owner a publié depuis, rien n'est écrit", async () => {
    const shown = await seen();
    repo.write("b.ts", "b\n");
    repo.commit("nouveau code");
    agents.publish(agents.key(owner.key), { message: "Deuxième passe." }, scratch);
    const file = join(reviews.store.reviewsDir, `${owner.review.id}.json`);
    const before = readFileSync(file, "utf8");
    const stale = await call("POST", `${R()}/approve`, shown);
    expect(stale.status).toBe(409);
    expect(stale.json.error).toContain("L'owner a publié depuis : relisez la publication 2");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect((await call("POST", `${R()}/approve`, { publication: "zzzzzzzzzz" })).status).toBe(409);
    expect((await call("POST", `${R()}/approve`, {})).status).toBe(400);
    await local.deliveries();
    expect(got("/owner")).toEqual([]);
    // Avec la publication affichée maintenant, l'approbation passe.
    await ok("POST", `${R()}/approve`, await seen());
    expect((await view()).summary.readyForPr).toBe(true);
  });

  it("après un reset qui abandonne des commits non publiés, montre et fait approuver la tête courante", async () => {
    const published = repo.git("rev-parse", "HEAD").trim();
    repo.write("x.ts", "x\n");
    const x = repo.commit("X, jamais publié");
    let v = await view();
    expect(v.review.revisions.at(-1).head).toBe(x);
    expect(v.summary.unpublishedCommits).toBe(1);
    repo.git("reset", "-q", "--hard", published);
    v = await view();
    // La tête courante redevient une révision : plus de X dans la vue ni dans les commits.
    const last = v.review.revisions.at(-1);
    expect(last).toMatchObject({ n: 3, head: published });
    expect(v.commits.map((c: any) => c.sha)).toEqual([published]);
    expect(v.files.map((f: any) => f.path)).toEqual(["a.ts"]);
    expect(v.summary).toMatchObject({ unpublishedCommits: 0, revision: 3, published: 1 });
    const round = await ok("POST", `${R()}/approve`, await seen());
    expect(round.revision).toBe(3);
    expect((await view()).summary.readyForPr).toBe(true);
    const readyCount = async () => ((await (await fetch(base + "/api/projects")).json()) as any[])[0].ready;
    expect(await readyCount()).toBe(1);
    // La branche disparaît ensuite : pas de commit non publié inventé, mais pas de PR d'ici.
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-q", "-D", "feat");
    v = await view();
    expect(v.summary).toMatchObject({ branchMissing: true, unpublishedCommits: 0 });
    // La liste des projets suit la même règle que l'interface : pas « prête » sans branche.
    expect(await readyCount()).toBe(0);
    expect(v.summary.notReady ?? "").not.toContain("pas encore publié");
    const preview = await call("POST", `${R()}/pr/preview`);
    expect(preview.status).toBe(409);
    expect(preview.json.error).toContain("rattachez la revue à une branche locale");
  });

  it("crée aussi la révision quand les commits abandonnés restent sur une autre branche ou ont été poussés", async () => {
    const published = repo.git("rev-parse", "HEAD").trim();
    repo.write("x.ts", "x\n");
    repo.commit("X");
    await view();
    // Commits déplacés sur une autre branche avant le reset : le reflog de feat dit qu'elle a reculé.
    repo.git("branch", "-q", "suite");
    repo.git("reset", "-q", "--hard", published);
    let v = await view();
    expect(v.review.revisions.at(-1)).toMatchObject({ n: 3, head: published });
    expect(v.summary.unpublishedCommits).toBe(0);

    // Reset après avoir poussé Y : même chose, sans attendre un push --force.
    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.write("y.ts", "y\n");
      repo.commit("Y");
      repo.git("push", "-q", "-u", "origin", "feat");
      expect((await view()).review.revisions).toHaveLength(4);
      repo.git("reset", "-q", "--hard", published);
      v = await view();
      expect(v.review.revisions.at(-1)).toMatchObject({ n: 5, head: published });
      expect(v.commits.map((c: any) => c.sha)).toEqual([published]);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("refuse sans en-tête, avec des brouillons, sur une revue fermée, d'architecture ou sans owner", async () => {
    expect((await call("POST", `${R()}/approve`, {}, {})).status).toBe(403);

    await ok("POST", `${R()}/threads`, { path: "a.ts", start: 3, kind: "question", body: "Pourquoi ?" });
    const drafts = await call("POST", `${R()}/approve`, await seen());
    expect(drafts.status).toBe(409);
    expect(drafts.json.error).toContain("Vous avez 1 brouillon");
    await ok("DELETE", `${R()}/threads/1`);

    await ok("PATCH", R(), { state: "closed" });
    const closed = await call("POST", `${R()}/approve`, await seen());
    expect(closed.status).toBe(409);
    expect(closed.json.error).toContain("est fermée");
    await ok("PATCH", R(), { state: "open" });

    agents.publish(agents.key(owner.key), { manifest: { version: 1, review: "architecture", summary: "Plan." } }, scratch);
    const arch = await call("POST", `${R()}/approve`, await seen());
    expect(arch.status).toBe(409);
    expect(arch.json.error).toContain("revue d'architecture");

    repo.git("checkout", "-q", "-b", "autre", "main");
    repo.write("c.ts", "c\n");
    repo.commit("autre");
    const ui = await ok("POST", "/reviews", { base: "main", head: "autre" });
    const none = await call("POST", `/reviews/${ui.id}/approve`, { publication: "aaaaaaaaaa" });
    expect(none.status).toBe(409);
    expect(none.json.error).toContain("pas de publication de l'owner");
  });
});

describe("décision humaine : relancer les revues", () => {
  it("arrête les reviewers (relancé), efface les verdicts et prévient l'owner", async () => {
    reviewerApproves();
    await ok("POST", `${R()}/approve`, await seen());
    expect((await view()).summary.readyForPr).toBe(true);
    const res = await ok("POST", `${R()}/relaunch`);
    expect(typeof res.relaunchedAt).toBe("string");
    const v = await view();
    expect(v.summary).toMatchObject({ readyForPr: false, approvedBy: [], notReady: "aucun reviewer" });
    expect(v.participants[1]).toMatchObject({ state: "relaunched", counted: false, verdict: null });
    await local.deliveries();
    const events = got("/owner").map((n) => n.event);
    expect(events).toEqual(["approved", "relaunched"]);
    expect(got("/owner")[1]!.message).toContain("Humain Test (humain) a relancé les revues");
    expect(got("/owner")[1]!.message).toContain(`lr resume --key ${owner.key}`);
    // Le reviewer relancé ne relit plus : ni notification ni nouvelle revue.
    expect(got("/reviewer")).toEqual([]);
    expect(() => reviewerApproves()).toThrow(/ne relisez plus/);
    // Un nouveau reviewer compte, lui.
    const fresh = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/reviewer2") });
    // Il a rejoint en connaissant la relance : aucune horloge à comparer.
    expect(fresh.participant.knownRelaunch).toBe(res.relaunchedAt);
    agents.publish(fresh, { publication: 1, verdict: "approve" }, scratch);
    expect((await view()).summary).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 2"] });
  });

  it("à la limite de rounds, la relance redonne une série de publications à l'owner", async () => {
    await ok("PATCH", R(), { maxRounds: 1 });
    expect((await view()).summary.needsHuman).toBe("limite de 1 publications atteinte");
    const more = () => {
      repo.write("b.ts", `b ${Math.random()}\n`);
      repo.commit("encore");
      return agents.publish(agents.key(owner.key), { message: "Encore." }, scratch);
    };
    expect(more).toThrow(/Limite de 1 publications atteinte/);
    await ok("POST", `${R()}/relaunch`);
    expect((await view()).summary.needsHuman).toBeNull();
    expect(more().round.role).toBe("author");
  });

  it("refuse une revue fermée ou sans owner", async () => {
    expect((await call("POST", `${R()}/relaunch`, {}, {})).status).toBe(403);
    await ok("PATCH", R(), { state: "closed" });
    expect((await call("POST", `${R()}/relaunch`)).status).toBe(409);
    repo.git("checkout", "-q", "-b", "autre", "main");
    repo.write("c.ts", "c\n");
    repo.commit("autre");
    const ui = await ok("POST", "/reviews", { base: "main", head: "autre" });
    const none = await call("POST", `/reviews/${ui.id}/relaunch`);
    expect(none.status).toBe(409);
    expect(none.json.error).toContain("pas d'owner");
  });
});

describe("créer la PR", () => {
  it("refuse une revue pas prête, montre l'aperçu, exige la branche poussée, puis crée la PR et partage la revue", async () => {
    const early = await call("POST", `${R()}/pr/preview`);
    expect(early.status).toBe(409);
    expect(early.json.error).toContain("n'est pas prête pour la PR : en attente de l'approbation de reviewer 1");

    await ok("POST", `${R()}/approve`, await seen());
    const preview = await ok("POST", `${R()}/pr/preview`);
    expect(preview.command).toBe('gh pr create --base main --head feat --title "Export CSV" --body-file <corps>');
    expect(preview.body).toContain("Exporte la liste en CSV.");
    expect(preview.body).toContain("approuvé par Humain Test");
    expect(preview.notPushed).toBe("la branche feat n'est pas poussée : git push -u origin feat");
    const refused = await call("POST", `${R()}/pr`);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain("git push -u origin feat");
    expect(ghCalls).toEqual([]);

    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.git("push", "-q", "-u", "origin", "main", "feat");
      expect((await ok("POST", `${R()}/pr/preview`)).notPushed).toBeNull();
      const created = await ok("POST", `${R()}/pr`);
      expect(created).toEqual({ url: "https://github.com/acme/app/pull/7", share: { remote: "origin" } });
      expect(ghCalls).toHaveLength(1);
      expect(ghCalls[0]!.args.slice(0, 8)).toEqual(["pr", "create", "--base", "main", "--head", "feat", "--title", "Export CSV"]);
      expect(ghCalls[0]!.body).toBe(preview.body);
      expect(repo.git("ls-remote", bare, `refs/loopreview/${owner.review.uid}`)).toContain(owner.review.uid);

      // Erreurs de gh : absent, ou refus de GitHub.
      ghReply = { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) };
      const missing = await call("POST", `${R()}/pr`);
      expect(missing.status).toBe(503);
      expect(missing.json.error).toContain("gh (GitHub CLI) est introuvable");
      ghReply = { status: 1, stdout: "", stderr: "a pull request for branch \"feat\" already exists" };
      const exists = await call("POST", `${R()}/pr`);
      expect(exists.status).toBe(502);
      expect(exists.json.error).toContain("already exists");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("refuse une branche locale en retard sur la tête publiée, même approuvée", async () => {
    const first = repo.git("rev-parse", "HEAD").trim();
    repo.write("b.ts", "b\n");
    repo.commit("deuxième");
    agents.publish(agents.key(owner.key), { message: "Deuxième passe." }, scratch);
    await ok("POST", `${R()}/approve`, await seen());
    repo.git("reset", "-q", "--hard", first);
    const v = await view();
    expect(v.summary).toMatchObject({ branchBehind: true, readyForPr: true });
    const preview = await call("POST", `${R()}/pr/preview`);
    expect(preview.status).toBe(409);
    expect(preview.json.error).toContain("en retard sur la tête publiée");
  });

  it("l'aperçu n'écrit rien et ne signale aucun changement", async () => {
    await ok("POST", `${R()}/approve`, await seen());
    const before = readFileSync(join(reviews.store.reviewsDir, `${owner.review.id}.json`), "utf8");
    await ok("POST", `${R()}/pr/preview`);
    expect(readFileSync(join(reviews.store.reviewsDir, `${owner.review.id}.json`), "utf8")).toBe(before);
  });
});

describe("branche disparue", () => {
  it("propose les branches locales et rattache la revue à celle choisie", async () => {
    // Deux branches contiennent la dernière révision : la revue ne peut pas deviner laquelle suivre.
    repo.git("branch", "copie");
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-m", "feat", "feat-v2");
    expect((await view()).summary.branchMissing).toBe(true);

    const { branches } = await ok("GET", `${R()}/branches`);
    expect(branches.slice(0, 2).map((b: any) => [b.name, b.contains, b.takenBy]).sort()).toEqual([
      ["copie", true, null],
      ["feat-v2", true, null],
    ]);
    expect(branches.map((b: any) => b.name)).not.toContain("main");

    expect((await call("POST", `${R()}/link`, { branch: "nope" })).status).toBe(404);
    expect((await call("POST", `${R()}/link`, { branch: "main" })).status).toBe(400);
    expect((await call("POST", `${R()}/link`, {})).status).toBe(400);
    expect((await call("POST", `${R()}/link`, { branch: "feat-v2" }, {})).status).toBe(403);
    const other = await ok("POST", "/reviews", { base: "main", head: "copie" });
    const taken = await call("POST", `${R()}/link`, { branch: "copie" });
    expect(taken.status).toBe(409);
    expect(taken.json.error).toContain(`suivie par la revue #${other.id}`);
    expect((await ok("GET", `${R()}/branches`)).branches.find((b: any) => b.name === "copie").takenBy).toBe(other.id);

    expect(await ok("POST", `${R()}/link`, { branch: "feat-v2" })).toEqual({ head: "feat-v2" });
    const v = await view();
    expect(v.summary.branchMissing).toBe(false);
    expect(v.review.head).toBe("feat-v2");
  });
});
