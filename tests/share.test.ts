import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Projects } from "../src/core/projects.ts";
import { ReviewError, Reviews } from "../src/core/reviews.ts";
import { contentKey } from "../src/core/sync.ts";
import { createServer, listen } from "../src/server/server.ts";
import { lines, lr, makeRepo, type Repo } from "./helpers.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);

let bare: string;
let a: Repo;
let b: Repo;
let scratch: string;

const gitIn = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });

/** Un clone de travail du dépôt nu, configuré comme makeRepo. */
function clone(): Repo {
  const dir = mkdtempSync(join(tmpdir(), "lr-clone-"));
  gitIn(dir, "clone", "-q", bare, ".");
  for (const [k, v] of [
    ["user.name", "Humain B"],
    ["user.email", "b@example.invalid"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ]) gitIn(dir, "config", k!, v!);
  const git = (...args: string[]) => gitIn(dir, ...args);
  return {
    dir,
    git,
    write: (path, content) => writeFileSync(join(dir, path), content),
    commit: (msg) => {
      git("add", "-A");
      git("commit", "-q", "-m", msg);
      return git("rev-parse", "HEAD").trim();
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

beforeEach(() => {
  bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
  gitIn(bare, "init", "-q", "--bare", "-b", "main");
  a = makeRepo();
  a.write("src/csv.ts", lines(20));
  a.commit("init");
  a.git("checkout", "-q", "-b", "feat");
  a.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  a.commit("feat: csv");
  a.git("remote", "add", "origin", bare);
  a.git("push", "-q", "origin", "main", "feat");
  b = clone();
  b.git("branch", "-q", "feat", "origin/feat");
  scratch = mkdtempSync(join(tmpdir(), "lr-share-"));
});
afterEach(() => {
  a.cleanup();
  b.cleanup();
  rmSync(bare, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

const ok = async (dir: string, ...argv: string[]) => {
  const res = await lr(dir, ...argv);
  if (res.code !== 0) throw new Error(`lr ${argv.join(" ")} : ${res.err}`);
  return res;
};

/** Revue sur A : manifeste avec média, un fil du relecteur, la réponse de l'auteur. */
async function reviewOnA(): Promise<string> {
  const id = String((await ok(a.dir, "open", "--base", "main", "--head", "feat", "--title", "Export CSV", "--as", "codex", "--json")).json().id);
  writeFileSync(join(scratch, "csv.png"), PNG);
  const manifest = { version: 1, summary: "Export CSV", media: [{ id: "csv", title: "Écran", after: "csv.png" }] };
  writeFileSync(join(scratch, "m.json"), JSON.stringify(manifest));
  await ok(a.dir, "describe", id, "--file", join(scratch, "m.json"), "--as", "codex");
  await ok(a.dir, "comment", id, "src/csv.ts:5", "--kind", "fix", "--body", "Pas d'échappement", "--as", "claude");
  await ok(a.dir, "submit", id, "--as", "claude");
  await ok(a.dir, "reply", id, "T1", "--fixed", "--body", "Échappé", "--as", "codex");
  await ok(a.dir, "submit", id, "--as", "codex");
  return id;
}

const reviewsOf = (repo: Repo) => new Reviews(repo.dir);
const only = (repo: Repo) => {
  const list = reviewsOf(repo).list();
  expect(list).toHaveLength(1);
  return list[0]!;
};
const bareRef = (uid: string) => gitIn(bare, "rev-parse", "--verify", "--quiet", `refs/loopreview/${uid}`).trim();

describe("lr push / lr pull entre deux clones", () => {
  it("partage fils, rounds, manifeste et médias sans toucher au working tree", async () => {
    const id = await reviewOnA();
    // Un brouillon reste sur A.
    await ok(a.dir, "comment", id, "src/csv.ts:6", "--body", "Brouillon secret", "--as", "claude");
    const headBefore = a.git("rev-parse", "HEAD");
    const pushed = await ok(a.dir, "push", id, "--json");
    expect(pushed.json().remote).toBe("origin");
    expect(pushed.json().results[0]).toMatchObject({ written: true, pushed: true, merged: false });
    expect(a.git("status", "--porcelain")).toBe("");
    expect(a.git("rev-parse", "HEAD")).toBe(headBefore);

    const uid = only(a).uid;
    const tree = gitIn(bare, "ls-tree", "-r", "--name-only", `refs/loopreview/${uid}`).split("\n").filter(Boolean);
    expect(tree).toContain("review.json");
    expect(tree.filter((p) => p.startsWith("threads/"))).toHaveLength(1);
    expect(tree.filter((p) => p.startsWith("rounds/"))).toHaveLength(2);
    expect(tree.filter((p) => p.startsWith("manifests/"))).toHaveLength(1);
    expect(tree.filter((p) => p.startsWith("media/"))).toHaveLength(1);
    const json = tree.filter((p) => p.endsWith(".json")).map((p) => gitIn(bare, "show", `refs/loopreview/${uid}:${p}`));
    expect(json.join("\n")).toContain("Pas d'échappement");
    expect(json.join("\n")).not.toContain("Brouillon secret");
  }, 30_000);

  it("importe la revue sur l'autre clone, à l'identique", async () => {
    await reviewOnA();
    await ok(a.dir, "push");
    const pulled = await ok(b.dir, "pull", "--json");
    expect(pulled.json()).toMatchObject({ remote: "origin", updated: [], unchanged: 0, errors: [] });
    expect(pulled.json().imported).toHaveLength(1);
    const ra = only(a);
    const rb = only(b);
    expect(rb.uid).toBe(ra.uid);
    expect(contentKey(rb)).toBe(contentKey(ra));
    expect(rb.threads.map((t) => [t.id, t.status, t.comments.map((c) => c.body)])).toEqual([[1, "fixed", ["Pas d'échappement", "Échappé"]]]);
    expect(rb.rounds).toHaveLength(2);
    expect(rb.manifests).toHaveLength(1);
    const media = readdirSync(reviewsOf(b).store.mediaDir(rb.id));
    expect(media).toHaveLength(1);
    expect(readFileSync(join(reviewsOf(b).store.mediaDir(rb.id), media[0]!))).toEqual(PNG);

    // B voit la revue comme A, et l'adresse par son uid (ou un préfixe).
    const threads = await ok(b.dir, "threads", rb.uid.slice(0, 5), "--json", "--as", "claude");
    expect(threads.json()[0]).toMatchObject({ id: "T1", status: "fixed", line: 5 });
    const show = await ok(b.dir, "show", rb.uid, "--json", "--as", "claude");
    expect(show.json().summary).toMatchObject({ uid: ra.uid, branchMissing: false });
    // La ref locale de B pointe sur le snapshot reçu : rien à repousser.
    const again = await ok(b.dir, "push", "--json", String(rb.id));
    expect(again.json().results[0]).toMatchObject({ written: false, pushed: false, merged: false });
    // Un second pull ne change rien.
    expect((await ok(b.dir, "pull", "--json")).json()).toMatchObject({ imported: [], updated: [], unchanged: 1 });
  }, 30_000);

  it("fusionne des modifications concurrentes et converge", async () => {
    const id = await reviewOnA();
    await ok(a.dir, "push");
    await ok(b.dir, "pull");
    const bid = String(only(b).id);
    // A : nouveau fil. B : le relecteur résout T1 et change le titre.
    await ok(a.dir, "comment", id, "src/csv.ts:7", "--kind", "nit", "--body", "Nom de variable", "--as", "claude");
    await ok(a.dir, "submit", id, "--as", "claude");
    await ok(b.dir, "resolve", bid, "T1", "--body", "OK", "--as", "humain", "--human");
    await ok(b.dir, "submit", bid, "--as", "humain", "--human");
    reviewsOf(b).update(Number(bid), { title: "Export CSV échappé" });

    expect((await ok(a.dir, "push", "--json")).json().results[0]).toMatchObject({ pushed: true, merged: false });
    const second = (await ok(b.dir, "push", bid, "--json")).json().results[0];
    expect(second).toMatchObject({ pushed: true, merged: true });
    const uid = only(b).uid;
    // Commit de fusion : deux parents.
    expect(gitIn(bare, "rev-list", "--parents", "-n", "1", `refs/loopreview/${uid}`).trim().split(" ")).toHaveLength(3);

    expect((await ok(a.dir, "pull", "--json")).json().updated).toHaveLength(1);
    const ra = only(a);
    const rb = only(b);
    expect(contentKey(ra)).toBe(contentKey(rb));
    expect(ra.title).toBe("Export CSV échappé");
    expect(ra.threads.map((t) => [t.uid, t.status]).sort()).toEqual(rb.threads.map((t) => [t.uid, t.status]).sort());
    expect(ra.threads.find((t) => t.id === 1)!.status).toBe("resolved");
    expect(ra.rounds).toHaveLength(4);
    // A est à jour : pas de commit vide, rien à pousser.
    const ref = bareRef(uid);
    expect((await ok(a.dir, "push", "--json")).json().results[0]).toMatchObject({ written: false, pushed: false });
    expect((await ok(b.dir, "push", "--json", bid)).json().results[0]).toMatchObject({ written: false, pushed: false });
    expect(bareRef(uid)).toBe(ref);
  }, 60_000);

  it("pousse toutes les revues, reste local sans remote et refuse un remote inconnu", async () => {
    await reviewOnA();
    a.git("checkout", "-q", "-b", "feat2", "main");
    a.write("b.ts", "x\n");
    a.commit("feat2");
    await ok(a.dir, "open", "--base", "main", "--head", "feat2", "--as", "codex");
    const all = (await ok(a.dir, "push", "--all", "--no-remote", "--json")).json();
    expect(all.remote).toBeNull();
    expect(all.results.map((x: { written: boolean; pushed: boolean }) => [x.written, x.pushed])).toEqual([
      [true, false],
      [true, false],
    ]);
    expect(a.git("for-each-ref", "refs/loopreview").trim().split("\n")).toHaveLength(2);
    expect(gitIn(bare, "for-each-ref", "refs/loopreview").trim()).toBe("");
    expect((await lr(a.dir, "push", "--all", "--remote", "nope")).err).toContain("Remote inconnu");
    a.git("remote", "remove", "origin");
    const text = await ok(a.dir, "push", "--all");
    expect(text.out).toContain("Aucun remote origin");
    expect(text.out).toContain("snapshot inchangé");
    expect((await lr(a.dir, "pull")).err).toContain("Aucun remote origin");
  }, 30_000);

  it("pousse les autres revues quand le snapshot distant de l'une est illisible", async () => {
    await reviewOnA();
    a.git("checkout", "-q", "-b", "feat2", "main");
    a.write("b.ts", "x\n");
    a.commit("feat2");
    await ok(a.dir, "open", "--base", "main", "--head", "feat2", "--as", "codex");
    const [first, second] = reviewsOf(a).list().sort((x, y) => x.id - y.id);
    // Snapshot distant de la première revue, écrit par une version inconnue : illisible ici.
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: bare, input: "{}", encoding: "utf8" }).trim();
    const tree = execFileSync("git", ["mktree"], { cwd: bare, input: `100644 blob ${blob}\treview.json\n`, encoding: "utf8" }).trim();
    const commit = execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.invalid", "commit-tree", tree, "-m", "futur"], { cwd: bare, encoding: "utf8" }).trim();
    gitIn(bare, "update-ref", `refs/loopreview/${first!.uid}`, commit);
    const res = await lr(a.dir, "push", "--all");
    expect(res.code).toBe(1);
    expect(res.err).toContain(`#${first!.id} non poussée`);
    expect(res.out).toContain(`#${second!.id} (${second!.uid}) : poussée vers origin`);
    expect(gitIn(bare, "for-each-ref", `refs/loopreview/${second!.uid}`).trim()).not.toBe("");
  }, 30_000);
});

describe("lien revue-branche", () => {
  it("ne rattache pas une revue dont la base a disparu (PR empilées fusionnées)", async () => {
    await reviewOnA();
    a.git("checkout", "-q", "-b", "feat-b", "feat");
    a.write("c.ts", "y\n");
    a.commit("feat-b");
    const second = (await ok(a.dir, "open", "--base", "feat", "--head", "feat-b", "--as", "codex", "--json")).json().id;
    a.git("checkout", "-q", "feat");
    a.git("merge", "-q", "--no-ff", "-m", "merge feat-b", "feat-b");
    a.git("checkout", "-q", "main");
    a.git("merge", "-q", "--no-ff", "-m", "merge feat", "feat");
    a.git("branch", "-D", "feat", "feat-b");
    const list = (await ok(a.dir, "list", "--json")).json();
    expect(list.find((x: { id: number }) => x.id === second)).toMatchObject({ head: "feat-b", branchMissing: true });
    expect(reviewsOf(a).get(second).revisions).toHaveLength(1);
  }, 30_000);

  it("ne rattache pas une revue à une branche déjà suivie par une autre revue ouverte (PR empilées)", async () => {
    const id = await reviewOnA();
    a.git("checkout", "-q", "-b", "feat-b", "feat");
    a.write("c.ts", "y\n");
    a.commit("feat-b");
    await ok(a.dir, "open", "--base", "main", "--head", "feat-b", "--as", "codex");
    a.git("branch", "-D", "feat");
    const first = (await ok(a.dir, "list", "--json")).json().find((x: { id: number }) => x.id === Number(id));
    expect(first).toMatchObject({ head: "feat", branchMissing: true });
  }, 30_000);

  it("ne rattache pas une revue fusionnée à la prochaine branche créée depuis la base", async () => {
    const id = await reviewOnA();
    a.git("checkout", "-q", "main");
    a.git("merge", "-q", "--no-ff", "-m", "merge feat", "feat");
    a.git("branch", "-D", "feat");
    a.git("checkout", "-q", "-b", "feat-b");
    a.write("c.ts", "y\n");
    a.commit("feat-b");
    expect((await ok(a.dir, "list", "--json")).json()[0]).toMatchObject({ head: "feat", branchMissing: true });
    expect(reviewsOf(a).get(Number(id)).revisions).toHaveLength(1);
    const opened = (await ok(a.dir, "open", "--base", "main", "--head", "feat-b", "--as", "codex", "--json")).json();
    expect(opened).toMatchObject({ existing: false });
    expect(opened.id).not.toBe(Number(id));
  }, 30_000);

  it("suit une branche renommée, signale une branche introuvable et se rattache avec lr link", async () => {
    const id = await reviewOnA();
    a.git("branch", "-m", "feat", "feat-csv");
    expect((await ok(a.dir, "list", "--json")).json()[0]).toMatchObject({ head: "feat-csv", branchMissing: false });
    expect(only(a).head).toBe("feat-csv");
    // Deux branches contiennent la dernière tête : ambigu.
    a.git("checkout", "-q", "main");
    a.git("branch", "-m", "feat-csv", "feat-x");
    a.git("branch", "feat-y", "feat-x");
    const list = (await ok(a.dir, "list", "--json")).json();
    expect(list[0]).toMatchObject({ head: "feat-csv", branchMissing: true });
    expect((await ok(a.dir, "list")).out).toContain("branche feat-csv introuvable");
    expect((await lr(a.dir, "link", id, "nope")).err).toContain("Branche locale inconnue");
    expect((await lr(a.dir, "link", id, "main")).err).toContain("identiques");
    const linked = await ok(a.dir, "link", id, "feat-y", "--json");
    expect(linked.json()).toMatchObject({ head: "feat-y", branchMissing: false, revision: 1 });
    // Un commit sur la branche rattachée crée une révision.
    a.git("checkout", "-q", "feat-y");
    a.write("src/csv.ts", lines(21));
    a.commit("more");
    expect(reviewsOf(a).get(Number(id)).revisions).toHaveLength(2);
    // Le nom partagé reste celui de la création.
    expect(only(a).shared).toEqual({ head: "feat", base: "main" });
  }, 30_000);

  it("ne crée pas de révision quand la branche locale est en retard sur une révision importée", async () => {
    const id = await reviewOnA();
    a.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    a.commit("fix");
    expect(reviewsOf(a).get(Number(id)).revisions).toHaveLength(2);
    await ok(a.dir, "push");
    a.git("push", "-q", "origin", "feat");
    // B n'a pas mis sa branche feat à jour : sa tête est l'ancienne révision.
    await ok(b.dir, "pull");
    const rb = reviewsOf(b);
    expect(rb.get(only(b).id).revisions).toHaveLength(2);
    // Commits présents (fetch fait) mais branche en retard : toujours rien de nouveau.
    b.git("fetch", "-q", "origin");
    expect(rb.get(only(b).id).revisions).toHaveLength(2);
    expect(rb.view(only(b).id, { name: "claude", agent: true }).files).toHaveLength(1);
  }, 30_000);

  it("affiche une revue importée sans ses commits : 409 pour la vue, liste et show fonctionnent", async () => {
    a.git("checkout", "-q", "-b", "secret", "main");
    a.write("src/secret.ts", "export const s = 1\n");
    a.commit("secret");
    const id = String((await ok(a.dir, "open", "--base", "main", "--head", "secret", "--as", "codex", "--json")).json().id);
    await ok(a.dir, "comment", id, "src/secret.ts:1", "--body", "Hum", "--as", "claude");
    await ok(a.dir, "submit", id, "--as", "claude");
    await ok(a.dir, "push", id);
    await ok(b.dir, "pull");
    const rb = only(b);
    const list = (await ok(b.dir, "list", "--json")).json();
    expect(list[0]).toMatchObject({ uid: rb.uid, branchMissing: true });
    const show = await ok(b.dir, "show", String(rb.id), "--as", "claude");
    expect(show.out).toContain("Les commits de cette revue sont absents : git fetch origin secret");
    let err: unknown;
    try {
      reviewsOf(b).view(rb.id, { name: "claude", agent: true });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ReviewError);
    expect((err as ReviewError).status).toBe(409);
    expect((err as ReviewError).message).toBe("Les commits de cette revue sont absents : git fetch origin secret");

    // Même chose par l'API ; la liste du projet reste disponible.
    const config = mkdtempSync(join(tmpdir(), "lr-config-"));
    const projects = new Projects(config);
    const pid = projects.add(b.dir).project.id;
    const local = createServer({ projects, webDir: null, pollMs: 0 });
    const base = `http://127.0.0.1:${await listen(local.server, 0)}/api/p/${pid}`;
    try {
      const view = await fetch(`${base}/reviews/${rb.id}`);
      expect(view.status).toBe(409);
      expect((await view.json()).error).toContain("git fetch origin secret");
      expect((await (await fetch(`${base}/reviews`)).json())[0]).toMatchObject({ branchMissing: true });
      // Une fois la branche poussée par A et récupérée par B, la vue s'ouvre.
      a.git("push", "-q", "origin", "secret");
      b.git("fetch", "-q", "origin", "secret:secret");
      expect((await fetch(`${base}/reviews/${rb.id}`)).status).toBe(200);
    } finally {
      await local.close();
      rmSync(config, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("autopush et identifiants", () => {
  it("pousse la revue à l'envoi quand loopreview.autopush est activé, sans faire échouer l'envoi", async () => {
    const id = String((await ok(a.dir, "open", "--base", "main", "--head", "feat", "--as", "codex", "--json")).json().id);
    await ok(a.dir, "comment", id, "src/csv.ts:5", "--body", "x", "--as", "claude");
    await ok(a.dir, "submit", id, "--as", "claude");
    const uid = only(a).uid;
    expect(gitIn(bare, "for-each-ref", "refs/loopreview").trim()).toBe("");

    a.git("config", "loopreview.autopush", "true");
    await ok(a.dir, "comment", id, "src/csv.ts:6", "--body", "y", "--as", "claude");
    const sent = await ok(a.dir, "submit", id, "--as", "claude");
    expect(sent.out).toContain("Revue poussée vers origin");
    expect(bareRef(uid)).toBe(a.git("rev-parse", `refs/loopreview/${uid}`).trim());

    // Remote injoignable : avertissement, l'envoi est fait quand même.
    a.git("remote", "set-url", "origin", join(scratch, "absent.git"));
    await ok(a.dir, "comment", id, "src/csv.ts:7", "--body", "z", "--as", "claude");
    const failed = await lr(a.dir, "submit", id, "--as", "claude", "--json");
    expect(failed.code).toBe(0);
    expect(failed.err).toContain("push automatique impossible");
    expect(failed.json().push.error).toBeTruthy();
    expect(only(a).rounds).toHaveLength(3);

    // Remote joignable qui refuse le push (hook) : même avertissement.
    a.git("remote", "set-url", "origin", bare);
    writeFileSync(join(bare, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await ok(a.dir, "comment", id, "src/csv.ts:8", "--body", "w", "--as", "claude");
    const refused = await lr(a.dir, "submit", id, "--as", "claude");
    expect(refused.code).toBe(0);
    expect(refused.err).toContain("push automatique impossible");
    expect(only(a).rounds).toHaveLength(4);
  }, 30_000);

  it("donne un uid stable aux revues anciennes et accepte uid ou préfixe dans la CLI", async () => {
    const id = await reviewOnA();
    const reviews = reviewsOf(a);
    const file = join(reviews.store.reviewsDir, `${id}.json`);
    // Revue enregistrée avant le partage : aucun uid.
    const old = JSON.parse(readFileSync(file, "utf8"));
    delete old.uid;
    delete old.shared;
    for (const t of old.threads) {
      delete t.uid;
      for (const c of t.comments) delete c.uid;
    }
    for (const x of old.rounds) delete x.uid;
    for (const m of old.manifests) delete m.uid;
    writeFileSync(file, JSON.stringify(old));
    const first = reviews.get(Number(id));
    expect(first.uid).toMatch(/^[a-z2-7]{10}$/);
    expect(reviews.get(Number(id)).uid).toBe(first.uid);
    expect(JSON.parse(readFileSync(file, "utf8")).threads[0].comments[0].uid).toBe(first.threads[0]!.comments[0]!.uid);

    expect((await ok(a.dir, "show", first.uid.slice(0, 4), "--json")).json().summary.id).toBe(Number(id));
    expect((await ok(a.dir, "show", `#${id}`, "--json")).json().uid).toBe(first.uid);
    expect((await lr(a.dir, "show", "abc")).code).toBe(2);
    expect((await lr(a.dir, "show", "zzzzzz")).err).toContain("Revue introuvable");

    // Préfixe partagé par deux revues : ambigu.
    a.git("checkout", "-q", "-b", "feat2", "main");
    a.write("b.ts", "x\n");
    a.commit("feat2");
    const id2 = (await ok(a.dir, "open", "--base", "main", "--head", "feat2", "--as", "codex", "--json")).json().id;
    const f2 = join(reviews.store.reviewsDir, `${id2}.json`);
    const r2 = JSON.parse(readFileSync(f2, "utf8"));
    r2.uid = first.uid.slice(0, 5) + "zzzzz";
    writeFileSync(f2, JSON.stringify(r2));
    expect((await lr(a.dir, "show", first.uid.slice(0, 5))).err).toContain("ambigu");
    expect((await ok(a.dir, "show", first.uid, "--json")).json().summary.id).toBe(Number(id));
  }, 30_000);
});

describe("Synchroniser depuis l'interface", () => {
  it("fait pull puis push de toutes les revues", async () => {
    await reviewOnA();
    const config = mkdtempSync(join(tmpdir(), "lr-config-"));
    const projects = new Projects(config);
    const pa = projects.add(a.dir).project.id;
    const pb = projects.add(b.dir).project.id;
    const local = createServer({ projects, webDir: null, pollMs: 0 });
    const base = `http://127.0.0.1:${await listen(local.server, 0)}`;
    const sync = (pid: string) => fetch(`${base}/api/p/${pid}/sync`, { method: "POST", headers: { "x-loopreview": "1" } });
    try {
      expect(await (await sync(pa)).json()).toMatchObject({ remote: "origin", imported: 0, pushed: 1, errors: [] });
      expect(await (await sync(pb)).json()).toMatchObject({ remote: "origin", imported: 1, pushed: 0 });
      expect(existsSync(join(reviewsOf(b).store.reviewsDir, "1.json"))).toBe(true);
      a.git("remote", "remove", "origin");
      expect(await (await sync(pa)).json()).toMatchObject({ remote: null, pushed: 0, saved: 0 });
      // Erreur git : renvoyée telle quelle pour le toast.
      b.git("remote", "set-url", "origin", join(scratch, "absent.git"));
      const bad = await sync(pb);
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toContain("git fetch");
    } finally {
      await local.close();
      rmSync(config, { recursive: true, force: true });
    }
  }, 30_000);
});
