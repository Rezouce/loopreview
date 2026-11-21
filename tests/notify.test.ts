import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Agents, type CreateResult } from "../src/core/agents.ts";
import type { Actor, Notify } from "../src/core/model.ts";
import { deliver, expandCommand, Notifier, shQuote, type Notification } from "../src/core/notify.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen } from "../src/server/server.ts";
import { lines, lr, makeRepo, TEST_DELIVERY, type Repo } from "./helpers.ts";

/* ---------- un serveur http de test qui reçoit les notifications ---------- */

interface Hook {
  url: (path: string) => string;
  /** Corps reçus, par chemin. */
  got: (path: string) => Notification[];
  /** Réponse de chaque chemin : un code HTTP, ou "hang" pour ne jamais répondre (200 par défaut). */
  reply: Map<string, number | "hang">;
  close: () => Promise<void>;
}

async function hookServer(): Promise<Hook> {
  const received: { path: string; body: Notification }[] = [];
  const reply = new Map<string, number | "hang">();
  const server = http.createServer((rq, rs) => {
    const chunks: Buffer[] = [];
    rq.on("data", (c: Buffer) => chunks.push(c));
    rq.on("end", () => {
      const path = rq.url ?? "/";
      received.push({ path, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      const r = reply.get(path) ?? 200;
      if (r === "hang") return;
      rs.writeHead(r);
      rs.end();
    });
  });
  const port = await listen(server, 0);
  return {
    url: (path) => `http://127.0.0.1:${port}${path}`,
    got: (path) => received.filter((x) => x.path === path).map((x) => x.body),
    reply,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

const manifest = { version: 1, review: "code", summary: "Exporte la liste en CSV." };
const human: Actor = { name: "Humain Test", agent: false };

let hook: Hook;
let scratch: string;
let script: string;

beforeAll(async () => {
  hook = await hookServer();
});
afterAll(async () => {
  await hook.close();
});
beforeEach(() => {
  hook.reply.clear();
  scratch = mkdtempSync(join(tmpdir(), "lr-notify-test-"));
  // Script de test : note ses arguments, le contenu de {file} et son pid, puis sort (0 ou 3) ou continue.
  script = join(scratch, "hook.cjs");
  writeFileSync(
    script,
    [
      `const fs = require("fs");`,
      `const [mode, out, message, file] = process.argv.slice(2);`,
      `fs.writeFileSync(out, JSON.stringify({ message, file: file && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, pid: process.pid }));`,
      `if (mode === "fail") process.exit(3);`,
      `if (mode === "hang") setTimeout(() => {}, 60000);`,
    ].join("\n"),
  );
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Commande qui lance le script de test avec {message} et {file}. */
const command = (mode: string, out: string) => `"${process.execPath}" "${script}" ${mode} "${out}" {message} {file}`;

const notification = (message: string): Notification => ({
  event: "publication",
  review: { id: 1, uid: "aaaaaaaaaa", title: "Export" },
  recipient: { pid: "bbbbbbbbbb", role: "reviewer", name: "reviewer 1" },
  message,
  context: "# Contexte\n\nTout le contexte.",
});

describe("envoi par url", () => {
  it("réussit sur 2xx, échoue sur 500 et quand le délai est dépassé", async () => {
    const n = notification("Une publication à relire.");
    expect(await deliver({ kind: "url", url: hook.url("/ok") }, n, { waitMs: 3000 })).toEqual({ ok: true });
    expect(hook.got("/ok")).toEqual([n]);

    hook.reply.set("/ko", 500);
    expect(await deliver({ kind: "url", url: hook.url("/ko") }, n, { waitMs: 3000 })).toEqual({ ok: false, error: "réponse HTTP 500" });

    hook.reply.set("/lent", "hang");
    const t0 = Date.now();
    expect(await deliver({ kind: "url", url: hook.url("/lent") }, n, { waitMs: 300 })).toEqual({ ok: false, error: "pas de réponse en 300 ms" });
    expect(Date.now() - t0).toBeLessThan(2500);

    const refused = await deliver({ kind: "url", url: "http://127.0.0.1:9/x" }, n, { waitMs: 3000 });
    expect(refused.ok).toBe(false);
  });
});

describe("envoi par commande", () => {
  it("réussit quand la commande sort avec 0, et lui passe {message} et {file}", async () => {
    const out = join(scratch, "ok.json");
    const n = notification("Une publication à relire.");
    expect(await deliver({ kind: "cmd", command: command("ok", out) }, n, { waitMs: 10_000 })).toEqual({ ok: true });
    const got = JSON.parse(readFileSync(out, "utf8"));
    expect(got.message).toBe("Une publication à relire.");
    // {file} : toute la notification en Markdown, contexte compris.
    expect(got.file).toContain("# LoopReview : notification (publication)");
    expect(got.file).toContain("Destinataire : reviewer « reviewer 1 »");
    expect(got.file).toContain("Une publication à relire.");
    expect(got.file).toContain("Tout le contexte.");
  });

  it("échoue quand la commande sort avec un autre code ou n'existe pas", async () => {
    const out = join(scratch, "fail.json");
    expect(await deliver({ kind: "cmd", command: command("fail", out) }, notification("x"), { waitMs: 10_000 })).toEqual({
      ok: false,
      error: "la commande est sortie avec le code 3",
    });
    expect(existsSync(out)).toBe(true);
    const missing = await deliver({ kind: "cmd", command: "lr-commande-qui-n-existe-pas {message}" }, notification("x"), { waitMs: 10_000 });
    expect(missing.ok).toBe(false);
  });

  it("réussit quand la commande tourne encore après le délai, sans l'attendre", async () => {
    const out = join(scratch, "hang.json");
    const t0 = Date.now();
    expect(await deliver({ kind: "cmd", command: command("hang", out) }, notification("x"), { waitMs: 1000 })).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(5000);
    await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 10_000 });
    const pid = JSON.parse(readFileSync(out, "utf8")).pid as number;
    process.kill(pid);
  });

  it("cite {message} pour le shell, sans injection possible (guillemets, $, %, &)", async () => {
    const out = join(scratch, "quote.json");
    const pwned = join(scratch, "pwned");
    const message = `L'owner a dit "ok" : $HOME %PATH% 100% & echo x > ${pwned}1 ; touch ${pwned}2 $(touch ${pwned}3) \`touch ${pwned}4\` | ^ < fin\\`;
    expect(await deliver({ kind: "cmd", command: command("ok", out) }, notification(message), { waitMs: 10_000 })).toEqual({ ok: true });
    const got = JSON.parse(readFileSync(out, "utf8"));
    // cmd.exe ne sait pas citer un guillemet sans risque : il devient une apostrophe. Le reste arrive tel quel.
    expect(got.message).toBe(process.platform === "win32" ? message.replace(/"/g, "'") : message);
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`)).toBe(false);
  });

  it("forme la commande de chaque plateforme, même avec des guillemets autour des marqueurs", () => {
    const values = { message: `it's "ok" $HOME %PATH% & x\\`, file: "/tmp/n.md" };
    expect(expandCommand("notify {message} --file {file}", values, "linux")).toEqual({
      command: `notify ${shQuote(values.message)} --file '/tmp/n.md'`,
      env: { LR_MESSAGE: values.message, LR_FILE: "/tmp/n.md" },
    });
    expect(shQuote(values.message)).toBe(`'it'\\''s "ok" $HOME %PATH% & x\\'`);
    expect(expandCommand(`notify "{message}" '{file}'`, values, "darwin").command).toBe(`notify ${shQuote(values.message)} '/tmp/n.md'`);
    expect(expandCommand(`notify "{message}" {file}`, values, "win32")).toEqual({
      command: `notify "%LR_MESSAGE%" "%LR_FILE%"`,
      env: { LR_MESSAGE: `it's 'ok' $HOME %PATH% & x\\\\`, LR_FILE: "/tmp/n.md" },
    });
  });
});

/* ---------- événements, sur une vraie revue ---------- */

describe("événements de la revue", () => {
  let repo: Repo;
  let reviews: Reviews;
  let agents: Agents;
  let notifier: Notifier;

  beforeEach(() => {
    repo = makeRepo();
    repo.write("src/csv.ts", lines(20));
    repo.commit("init");
    repo.git("checkout", "-q", "-b", "feat/csv");
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    repo.commit("feat: csv");
    reviews = new Reviews(repo.dir);
    agents = new Agents(reviews);
    notifier = new Notifier(reviews, TEST_DELIVERY);
  });
  afterEach(() => repo.cleanup());

  const url = (path: string): Notify => ({ kind: "url", url: hook.url(path) });
  const create = (path: string): CreateResult => agents.create({ payload: { title: "Export CSV", manifest }, baseDir: scratch, notify: url(path) });
  /** Un commit, puis une publication de l'owner, notifiée comme le fait lr publish. */
  const republish = async (c: CreateResult) => {
    repo.write("src/more.ts", `x ${Date.now()}\n`);
    repo.commit("more");
    const res = agents.publish(agents.key(c.key), { message: "Deuxième passe." }, scratch);
    return { res, reports: await notifier.send(res.review.id, { event: "publication", round: res.round }) };
  };
  const local = (key: string) => reviews.store.readLocal().keys[key]!;

  it("prévient les reviewers actifs d'une publication, avec leur clé et leur contexte", async () => {
    const c = create("/e1/owner");
    const r = agents.startReviewing(c.review.uid, url("/e1/reviewer"));
    const { reports } = await republish(c);
    expect(reports).toEqual([
      { event: "publication", recipient: { pid: r.participant.pid, role: "reviewer", name: "reviewer 1" }, via: `url:${hook.url("/e1/reviewer")}`, status: "sent", error: null },
    ]);
    const [n] = hook.got("/e1/reviewer");
    expect(n).toMatchObject({ event: "publication", review: { id: c.review.id, uid: c.review.uid, title: "Export CSV" }, recipient: { role: "reviewer", name: "reviewer 1" } });
    expect(n!.message).toBe(`LoopReview #${c.review.id} « Export CSV » : owner a publié la publication 2 (revue code), à relire. Reprenez avec : lr resume --key ${r.key}`);
    expect(n!.context).toContain(`clé \`${r.key}\``);
    expect(n!.context).toContain("publication 2");
    expect(hook.got("/e1/owner")).toEqual([]);
    expect(local(r.key).delivery.lastOk).toBeTruthy();
    // Le même événement ne part jamais deux fois.
    expect(await notifier.send(c.review.id, { event: "publication", round: reviews.get(c.review.id).rounds.at(-1)! })).toEqual([]);
  });

  it("relaie à l'owner, en une notification, celles des reviewers en --notify owner, avec leur clé", async () => {
    const c = create("/e2/owner");
    const r1 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const r2 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const { reports } = await republish(c);
    const via = `owner (url:${hook.url("/e2/owner")})`;
    expect(reports).toEqual([
      expect.objectContaining({ status: "sent", via, recipient: expect.objectContaining({ role: "reviewer", name: "reviewer 1" }) }),
      expect.objectContaining({ status: "sent", via, recipient: expect.objectContaining({ role: "reviewer", name: "reviewer 2" }) }),
    ]);
    const got = hook.got("/e2/owner");
    expect(got).toHaveLength(1);
    const n = got[0]!;
    expect(n).toMatchObject({ event: "publication", recipient: { role: "owner", name: "owner" } });
    expect(n.relay).toEqual({
      via: "owner",
      reviewers: [r1, r2].map((r) => ({ pid: r.participant.pid, name: r.participant.name, key: r.key, command: `lr resume --key ${r.key}` })),
    });
    expect(n.message).toBe(
      `LoopReview #${c.review.id} « Export CSV » : owner a publié la publication 2 (revue code), à relire. Pour vos reviewers en --notify owner, ` +
        `relancez un subagent par reviewer avec sa clé : « reviewer 1 » : lr resume --key ${r1.key} ; « reviewer 2 » : lr resume --key ${r2.key}`,
    );
    expect(local(r1.key).notified).toEqual([reviews.get(c.review.id).rounds.at(-1)!.uid]);
  });

  it("arrête un reviewer injoignable et prévient l'owner", async () => {
    hook.reply.set("/e3/reviewer", 500);
    const c = create("/e3/owner");
    const r = agents.startReviewing(c.review.uid, url("/e3/reviewer"));
    const { reports } = await republish(c);
    expect(reports.map((x) => [x.event, x.recipient.role, x.status, x.stopped ?? false])).toEqual([
      ["publication", "reviewer", "failed", true],
      ["unreachable", "owner", "sent", false],
    ]);
    expect(reviews.get(c.review.id).participants.find((p) => p.pid === r.participant.pid)!.stopped).toMatchObject({ reason: "unreachable" });
    expect(local(r.key).delivery.lastError).toBe("réponse HTTP 500");
    const [n] = hook.got("/e3/owner");
    expect(n).toMatchObject({ event: "unreachable", recipient: { role: "owner" } });
    expect(n!.message).toContain("reviewer 1 est injoignable (réponse HTTP 500) et ne relit plus");
    expect(reviews.summary(reviews.get(c.review.id)).needsHuman).toContain("reviewer 1 est injoignable");
    // Un reviewer arrêté ne reçoit plus rien.
    expect((await republish(c)).reports).toEqual([]);
  });

  it("montre dans la vue un owner injoignable, puis l'efface au succès suivant", async () => {
    hook.reply.set("/e4/owner", 500);
    const c = create("/e4/owner");
    const r1 = agents.startReviewing(c.review.uid, url("/e4/r1"));
    const r2 = agents.startReviewing(c.review.uid, url("/e4/r2"));
    const res = agents.publish(agents.key(r1.key), { publication: 1, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "question", body: "Pourquoi ?" }] }, scratch);
    const reports = await notifier.send(c.review.id, { event: "review", round: res.round });
    expect(reports).toEqual([expect.objectContaining({ event: "review", status: "failed", error: "réponse HTTP 500", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(hook.got("/e4/owner")[0]!.message).toContain("reviewer 1 a envoyé sa revue de la publication 1 : commentaires");
    const s = reviews.summary(reviews.get(c.review.id));
    expect(s.ownerUnreachable).toEqual({ at: expect.any(String), error: "réponse HTTP 500" });
    expect(reviews.view(c.review.id, human).summary.ownerUnreachable?.error).toBe("réponse HTTP 500");
    // Le reviewer n'est pas arrêté pour autant.
    expect(s.reviewers.every((x) => x.state === "active")).toBe(true);

    hook.reply.set("/e4/owner", 204);
    agents.stopReviewing(agents.key(r2.key));
    expect(await notifier.send(c.review.id, { event: "stopped", pid: r2.participant.pid })).toEqual([expect.objectContaining({ event: "stopped", status: "sent" })]);
    expect(hook.got("/e4/owner")[1]!.message).toContain("reviewer 2 ne relit plus, sans avoir approuvé la dernière publication");
    expect(reviews.summary(reviews.get(c.review.id)).ownerUnreachable).toBeNull();
    expect(local(c.key).delivery).toMatchObject({ lastError: null, lastOk: expect.any(String) });
  });
});

/* ---------- la CLI : sortie des commandes et lr sync entre deux machines ---------- */

describe("lr publish et lr sync", () => {
  let bare: string;
  let a: Repo;
  let b: Repo;
  const gitIn = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });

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
    const dir = mkdtempSync(join(tmpdir(), "lr-clone-"));
    gitIn(dir, "clone", "-q", bare, ".");
    for (const [k, v] of [["user.name", "Humain B"], ["user.email", "b@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) gitIn(dir, "config", k!, v!);
    gitIn(dir, "branch", "-q", "feat", "origin/feat");
    b = { dir, git: (...args) => gitIn(dir, ...args), write: () => {}, commit: () => "", cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  });
  afterEach(() => {
    a.cleanup();
    b.cleanup();
    rmSync(bare, { recursive: true, force: true });
  });

  const file = (data: unknown) => {
    const f = join(scratch, `p-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify(data));
    return f;
  };
  const json = async (dir: string, ...argv: string[]) => {
    const res = await lr(dir, ...argv, "--json");
    expect(res.err).toBe("");
    expect(res.code).toBe(0);
    return res.json();
  };

  it("affiche le résultat de chaque envoi sans sortir en erreur", async () => {
    hook.reply.set("/c1/reviewer", 500);
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${hook.url("/c1/owner")}`);
    await json(a.dir, "start-reviewing", owner.uid, "--notify", `url:${hook.url("/c1/reviewer")}`);
    a.write("src/more.ts", "x\n");
    a.commit("more");
    const res = await lr(a.dir, "publish", "--key", owner.key, "--file", file({ message: "Deuxième passe." }));
    expect(res.code).toBe(0);
    expect(res.out).toContain(`Notifications :\n  publication → reviewer « reviewer 1 » : échec (url:${hook.url("/c1/reviewer")}) : réponse HTTP 500 ; reviewer 1 est injoignable et ne relit plus\n`);
    expect(res.out).toContain(`  reviewer injoignable → owner « owner » : prévenu (url:${hook.url("/c1/owner")})\n`);
    expect(res.out).toContain("Arbitrage humain nécessaire : pas de consensus : reviewer 1 est injoignable sans approuver");
  });

  it("lr sync prévient les participants locaux des événements importés, une seule fois", async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${hook.url("/s/owner")}`);
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
    expect((await json(b.dir, "sync")).notifications).toEqual([]);

    // Le reviewer est sur la machine B : sa revue ne peut pas prévenir l'owner d'ici.
    const reviewer = (await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${hook.url("/s/reviewer")}`)).you.key as string;
    const sent = await json(b.dir, "publish", "--key", reviewer, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }] }));
    expect(sent.notifications).toEqual([expect.objectContaining({ event: "review", status: "remote", recipient: expect.objectContaining({ role: "owner" }) })]);
    await json(b.dir, "sync");
    expect(hook.got("/s/owner")).toEqual([]);

    // Sur A, lr sync importe la revue et en prévient l'owner, une fois.
    const first = await json(a.dir, "sync");
    expect(first.notifications).toEqual([expect.objectContaining({ event: "review", status: "sent", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(hook.got("/s/owner").map((n) => n.event)).toEqual(["review"]);
    expect(hook.got("/s/owner")[0]!.message).toContain("reviewer 1 a envoyé sa revue de la publication 1 : changements demandés");
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
    expect(hook.got("/s/owner")).toHaveLength(1);

    // L'owner publie sur A : le reviewer est prévenu au prochain lr sync de B, une fois.
    a.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',').escape()\n"));
    a.commit("fix");
    const pub = await json(a.dir, "publish", "--key", owner.key, "--file", file({ replies: [{ thread: "T1", action: "fixed", body: "Échappé." }] }));
    expect(pub.notifications).toEqual([expect.objectContaining({ event: "publication", status: "remote" })]);
    a.git("push", "-q", "origin", "feat");
    await json(a.dir, "sync");
    b.git("fetch", "-q", "origin");
    b.git("branch", "-q", "-f", "feat", "origin/feat");
    const onB = await json(b.dir, "sync");
    expect(onB.notifications).toEqual([expect.objectContaining({ event: "publication", status: "sent", recipient: expect.objectContaining({ role: "reviewer" }) })]);
    expect(hook.got("/s/reviewer")).toHaveLength(1);
    expect(hook.got("/s/reviewer")[0]!.message).toContain("owner a publié la publication 2");
    expect((await json(b.dir, "sync")).notifications).toEqual([]);
    expect(hook.got("/s/reviewer")).toHaveLength(1);
  }, 120_000);
});

/* ---------- le serveur : revue, fermeture et réouverture par l'humain ---------- */

describe("notifications depuis l'interface", () => {
  it("prévient l'owner d'une revue envoyée, d'une approbation et d'une fermeture par l'humain", async () => {
    const repo = makeRepo();
    const configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
    try {
      repo.write("a.ts", lines(10));
      repo.commit("init");
      repo.git("checkout", "-q", "-b", "feat");
      repo.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
      repo.commit("feat");
      const agents = new Agents(new Reviews(repo.dir));
      const c = agents.create({ payload: { title: "Export", manifest }, baseDir: scratch, notify: { kind: "url", url: hook.url("/h/owner") } });
      agents.startReviewing(c.review.uid, { kind: "url", url: hook.url("/h/reviewer") });
      const projects = new Projects(configDir);
      const P = `/api/p/${projects.add(repo.dir).project.id}`;
      const local = createServer({ projects, webDir: null, pollMs: 0, delivery: TEST_DELIVERY });
      const base = `http://127.0.0.1:${await listen(local.server, 0)}`;
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(base + P + path, { method, headers: { "content-type": "application/json", "x-loopreview": "1" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
        expect(res.status).toBe(200);
        return res.json();
      };
      try {
        await call("POST", `/reviews/${c.review.id}/threads`, { path: "a.ts", start: 3, kind: "question", body: "Pourquoi ?" });
        await call("POST", `/reviews/${c.review.id}/submit`, { verdict: "comment" });
        await local.deliveries();
        const [n] = hook.got("/h/owner");
        expect(n).toMatchObject({ event: "review", recipient: { role: "owner", name: "owner" } });
        expect(n!.message).toContain("Humain Test (humain) a envoyé sa revue : commentaires");
        expect(n!.message).toContain(`lr resume --key ${c.key}`);

        await call("POST", `/reviews/${c.review.id}/submit`, { verdict: "approve" });
        await local.deliveries();
        expect(hook.got("/h/owner")[1]).toMatchObject({ event: "approved" });

        // Fermer : l'owner et les reviewers actifs ; rouvrir : l'owner.
        await call("PATCH", `/reviews/${c.review.id}`, { state: "closed" });
        await local.deliveries();
        expect(hook.got("/h/owner")[2]).toMatchObject({ event: "closed" });
        expect(hook.got("/h/reviewer").map((x) => x.event)).toEqual(["closed"]);
        await call("PATCH", `/reviews/${c.review.id}`, { state: "open" });
        await local.deliveries();
        expect(hook.got("/h/owner")[3]).toMatchObject({ event: "reopened" });
        expect(hook.got("/h/reviewer")).toHaveLength(1);

        // Un owner injoignable apparaît dans la vue de l'interface.
        hook.reply.set("/h/owner", 503);
        await call("PATCH", `/reviews/${c.review.id}`, { state: "closed" });
        await local.deliveries();
        expect((await call("GET", `/reviews/${c.review.id}`)).summary.ownerUnreachable).toMatchObject({ error: "réponse HTTP 503" });
      } finally {
        await local.close();
      }
    } finally {
      repo.cleanup();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
