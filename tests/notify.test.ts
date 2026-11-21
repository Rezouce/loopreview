import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Agents, type CreateResult } from "../src/core/agents.ts";
import type { Actor, Notify } from "../src/core/model.ts";
import { commandProblem, parseNotify } from "../src/core/keys.ts";
import { deliver, expandCommand, Notifier, type Notification } from "../src/core/notify.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen } from "../src/server/server.ts";
import { lines, lr, makeRepo, TEST_DELIVERY, type Repo } from "./helpers.ts";

/* ---------- un serveur http de test qui reçoit les notifications ---------- */

interface Hook {
  url: (path: string) => string;
  /** Corps reçus, par chemin. */
  got: (path: string) => Notification[];
  /** Réponse de chaque chemin : un code HTTP, "hang" pour ne jamais répondre, "stream" pour 200 sans fin de corps (200 par défaut). */
  reply: Map<string, number | "hang" | "stream">;
  /** Nombre de connexions fermées par chemin. */
  closed: (path: string) => number;
  close: () => Promise<void>;
}

async function hookServer(): Promise<Hook> {
  const received: { path: string; body: Notification }[] = [];
  const reply = new Map<string, number | "hang" | "stream">();
  const closed = new Map<string, number>();
  const server = http.createServer((rq, rs) => {
    const chunks: Buffer[] = [];
    const path = rq.url ?? "/";
    rq.socket.once("close", () => closed.set(path, (closed.get(path) ?? 0) + 1));
    rq.on("data", (c: Buffer) => chunks.push(c));
    rq.on("end", () => {
      received.push({ path, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      const r = reply.get(path) ?? 200;
      if (r === "hang") return;
      if (r === "stream") {
        rs.writeHead(200, { "content-type": "text/event-stream" });
        rs.write("data: ok\n\n");
        return;
      }
      rs.writeHead(r);
      rs.end();
    });
  });
  const port = await listen(server, 0);
  return {
    url: (path) => `http://127.0.0.1:${port}${path}`,
    got: (path) => received.filter((x) => x.path === path).map((x) => x.body),
    reply,
    closed: (path) => closed.get(path) ?? 0,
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

  it("ferme la connexion dès le code reçu, même si le corps ne finit jamais", async () => {
    hook.reply.set("/flux", "stream");
    const t0 = Date.now();
    expect(await deliver({ kind: "url", url: hook.url("/flux") }, notification("x"), { waitMs: 3000 })).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(2500);
    // Plus rien n'est ouvert côté lr : le serveur voit la connexion se fermer, et la commande peut se terminer.
    await vi.waitFor(() => expect(hook.closed("/flux")).toBe(1), { timeout: 3000 });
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
    // Plusieurs fois : le code de sortie doit être stable (sous Windows, il passe par deux cmd.exe).
    for (let i = 0; i < 5; i++) {
      const out = join(scratch, `fail-${i}.json`);
      expect(await deliver({ kind: "cmd", command: command("fail", out) }, notification("x"), { waitMs: 10_000 })).toEqual({
        ok: false,
        error: "la commande est sortie avec le code 3",
      });
      expect(existsSync(out)).toBe(true);
    }
    const missing = await deliver({ kind: "cmd", command: "lr-commande-qui-n-existe-pas {message}" }, notification("x"), { waitMs: 10_000 });
    expect(missing.ok).toBe(false);
  });

  it.skipIf(process.platform !== "win32")("va au bout d'une commande composée après la sortie de lr (Windows)", async () => {
    // Un vrai sous-processus qui appelle deliver puis sort : la suite de la commande doit quand même s'exécuter.
    const bundle = join(scratch, "notify.mjs");
    buildSync({ entryPoints: [fileURLToPath(new URL("../src/core/notify.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", outfile: bundle, logLevel: "silent" });
    const done = join(scratch, "done.txt");
    const pwned = join(scratch, "pwned-batch");
    const n = notification(`titre & echo PWNED > ${pwned} & rem`);
    const cmd = `ping -n 13 127.0.0.1 >NUL & echo done 50%> "${done}" & echo {message} > "${done}.msg"`;
    const runner = join(scratch, "runner.mjs");
    writeFileSync(
      runner,
      `const { deliver } = await import(${JSON.stringify(pathToFileURL(bundle).href)});
` +
        `const r = await deliver({ kind: "cmd", command: ${JSON.stringify(cmd)} }, ${JSON.stringify(n)}, { waitMs: 1000 });
` +
        `console.log(JSON.stringify(r));
`,
    );
    const t0 = Date.now();
    const child = spawnSync(process.execPath, [runner], { encoding: "utf8", timeout: 20_000 });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout.trim())).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(existsSync(done)).toBe(false);
    await vi.waitFor(() => expect(existsSync(done)).toBe(true), { timeout: 30_000, interval: 500 });
    await vi.waitFor(() => expect(existsSync(`${done}.msg`)).toBe(true), { timeout: 5000 });
    expect(readFileSync(done, "utf8").trim()).toBe("done 50%");
    expect(readFileSync(`${done}.msg`, "utf8").trim()).toBe(`"${n.message}"`);
    expect(existsSync(pwned)).toBe(false);
  }, 60_000);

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

  it("forme la commande de chaque plateforme : les valeurs passent par l'environnement", () => {
    const values = { message: `it's "ok" $HOME %PATH% & x\\`, file: "/tmp/n.md" };
    expect(expandCommand("notify {message} --file {file}", values, "linux")).toEqual({
      command: `notify "$LR_MESSAGE" --file "$LR_FILE"`,
      env: { LR_MESSAGE: values.message, LR_FILE: "/tmp/n.md" },
    });
    expect(expandCommand(`notify {message} {file}`, values, "win32")).toEqual({
      command: `notify "%LR_MESSAGE%" "%LR_FILE%"`,
      env: { LR_MESSAGE: `it's 'ok' $HOME %PATH% & x\\\\`, LR_FILE: "/tmp/n.md" },
    });
    // Sous Windows, la commande est écrite dans un .cmd : ses % littéraux sont doublés, pas les marqueurs.
    expect(expandCommand("echo 100% %PATH% {message}", values, "win32").command).toBe(`echo 100%% %%PATH%% "%LR_MESSAGE%"`);
    expect(expandCommand("echo 100% {message}", values, "linux").command).toBe(`echo 100% "$LR_MESSAGE"`);
    // Sans {file} : LR_FILE vide, jamais une valeur héritée.
    expect(expandCommand("notify {message}", { message: "x", file: null }, "linux").env).toEqual({ LR_MESSAGE: "x", LR_FILE: "" });
  });

  it("refuse un marqueur collé, cité, ou une commande ambiguë pour cmd.exe, à l'enregistrement comme à l'envoi", async () => {
    const both = [
      `echo "Note: {message}"`,
      `echo "{message}"`,
      `notify --file '{file}'`,
      `echo x{message}`,
      `echo \\{message} '`,
      // sh : \" ne ferme pas la chaîne ; cmd.exe : guillemet non fermé.
      `echo "a\\" {message} "`,
    ];
    const onlySh = [`echo 'Note: {message} x'`, `echo it's {message}`];
    const onlyWin = [`echo '"' {message}`, `echo ^"x" {message}`, `echo ^ {message}`, `echo "a {message}`];
    const check = (c: string, platform: NodeJS.Platform, refused: boolean) => {
      expect(commandProblem(c, platform) !== null, `${platform} : ${c}`).toBe(refused);
      if (refused) expect(() => expandCommand(c, { message: "x", file: "/f" }, platform), `${platform} : ${c}`).toThrow();
    };
    for (const c of both) for (const p of ["linux", "win32"] as const) check(c, p, true);
    for (const c of onlySh) (check(c, "linux", true), check(c, "win32", false));
    for (const c of onlyWin) check(c, "win32", true);
    for (const c of [`echo {message}`, `echo "Note :" {message} '{x}' {file}`, `"C:\\Program Files\\n.exe" {message}`, `echo $'\\' {message} '`]) {
      check(c, "win32", false);
    }
    expect(commandProblem(`echo "Note: {message} fin"`, "win32")).toContain("lr le cite lui-même. Mettez le marqueur nu");
    expect(commandProblem(`echo x{message}`, "linux")).toContain("doit être un mot à part");
    expect(commandProblem(`echo ^"x" {message}`, "win32")).toContain("sous Windows, n'utilisez ni ^ ni guillemets non fermés dans cmd:");
    for (const c of both) expect(() => parseNotify(`cmd:${c}`, "owner"), c).toThrow(/^--notify : /);
    // Contact enregistré avant ce contrôle : l'envoi échoue au lieu de lancer la commande.
    const out = join(scratch, "jamais.json");
    const res = await deliver({ kind: "cmd", command: `"${process.execPath}" "${script}" ok "${out}" "Note: {message} fin"` }, notification("x"), { waitMs: 5000 });
    expect(res).toEqual({ ok: false, error: expect.stringContaining("{message} est dans une chaîne entre guillemets") });
    expect(existsSync(out)).toBe(false);
  });

  // Les contournements trouvés en revue : passés au vrai shell, ils sont refusés ou n'exécutent rien.
  const bypasses = [`echo '"' {message}`, `echo ^"x" {message}`, `echo \\{message} '`, `echo $'\\' {message} '`];

  it("n'exécute rien avec les contournements connus, par le shell de la plateforme", async () => {
    const pwned = join(scratch, "pwned-cmd");
    const message = `titre & echo PWNED > ${pwned}1 & rem $(touch ${pwned}2) \`touch ${pwned}3\` ; touch ${pwned}4`;
    for (const c of bypasses) {
      const res = await deliver({ kind: "cmd", command: c }, notification(message), { waitMs: 3000 });
      expect(res.ok === false || res.ok === true, c).toBe(true);
    }
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`), `${pwned}${i}`).toBe(false);
  });

  const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;
  it.skipIf(!hasSh)("cite {message} et {file} pour sh, sans injection ($(…), backticks, &, %, guillemets)", () => {
    const slash = (p: string) => p.replace(/\\/g, "/");
    const out = slash(join(scratch, "sh.json"));
    const pwned = slash(join(scratch, "pwned-sh"));
    const message = `L'owner "x" $(touch ${pwned}1) \`touch ${pwned}2\` & touch ${pwned}3 ; touch ${pwned}4 %PATH% $HOME fin\\`;
    // Pas de guillemet : interdit dans un nom de fichier sous Windows.
    const file = slash(join(scratch, `n'ote $(touch ${pwned.split("/").pop()}5) & x.md`));
    writeFileSync(file, "# Notification\n");
    const template = `"${slash(process.execPath)}" "${slash(script)}" ok "${out}" {message} {file}`;
    const { command, env } = expandCommand(template, { message, file }, "linux");
    expect(spawnSync("sh", ["-c", command], { cwd: scratch, env: { ...process.env, ...env } }).status).toBe(0);
    const got = JSON.parse(readFileSync(out, "utf8"));
    expect(got.message).toBe(message);
    expect(got.file).toBe("# Notification\n");
    for (const i of [1, 2, 3, 4, 5]) expect(existsSync(`${pwned}${i}`)).toBe(false);
  });

  it.skipIf(!hasSh)("n'exécute rien avec les contournements connus, sous sh", () => {
    const pwned = join(scratch, "pwned-sh-bypass").replace(/\\/g, "/");
    const message = `x $(touch ${pwned}1) \`touch ${pwned}2\` y ; touch ${pwned}3 & touch ${pwned}4`;
    const ran: string[] = [];
    for (const c of bypasses) {
      let expanded: ReturnType<typeof expandCommand>;
      try {
        expanded = expandCommand(c, { message, file: null }, "linux");
      } catch {
        continue; // refusée
      }
      ran.push(c);
      spawnSync("sh", ["-c", expanded.command], { cwd: scratch, env: { ...process.env, ...expanded.env } });
    }
    // Celles qui passent le contrôle (lecture des guillemets correcte) s'exécutent sans effet.
    expect(ran).toEqual([`echo '"' {message}`, `echo ^"x" {message}`, `echo $'\\' {message} '`]);
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`), `${pwned}${i}`).toBe(false);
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

  it("n'arrête pas les reviewers relayés quand l'owner est injoignable, et note l'échec chez l'owner", async () => {
    hook.reply.set("/e5/owner", 500);
    const c = create("/e5/owner");
    const r1 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const r2 = agents.startReviewing(c.review.uid, { kind: "owner" });
    const { reports, res } = await republish(c);
    expect(reports.map((x) => [x.recipient.name, x.status, x.error, x.stopped ?? false])).toEqual([
      ["reviewer 1", "failed", "réponse HTTP 500", false],
      ["reviewer 2", "failed", "réponse HTTP 500", false],
    ]);
    expect(hook.got("/e5/owner")).toHaveLength(1);
    const s = reviews.summary(reviews.get(c.review.id));
    expect(s.reviewers.map((x) => x.state)).toEqual(["active", "active"]);
    expect(s.ownerUnreachable).toEqual({ at: expect.any(String), error: "réponse HTTP 500" });
    for (const r of [r1, r2]) expect(local(r.key).notified).toEqual([res.round.uid]);
  });

  it("n'envoie qu'une fois un même événement envoyé deux fois en même temps", async () => {
    hook.reply.set("/e6/reviewer", "hang");
    const c = create("/e6/owner");
    agents.startReviewing(c.review.uid, url("/e6/reviewer"));
    repo.write("src/more.ts", "x\n");
    repo.commit("more");
    const res = agents.publish(agents.key(c.key), {}, scratch);
    const both = await Promise.all([1, 2].map(() => new Notifier(reviews, { waitMs: 500 }).send(c.review.id, { event: "publication", round: res.round })));
    expect(hook.got("/e6/reviewer")).toHaveLength(1);
    // Le premier envoi échoue (pas de réponse) : il compte quand même, le second n'a rien envoyé.
    expect(both.map((x) => x.filter((y) => y.event === "publication").length).sort()).toEqual([0, 1]);
  });

  it("n'arrête pas un reviewer injoignable à la fermeture ni à la réouverture, sans seconde notification à l'owner", async () => {
    hook.reply.set("/e7/reviewer", 404);
    const c = create("/e7/owner");
    const r = agents.startReviewing(c.review.uid, url("/e7/reviewer"));
    reviews.setState(c.review.id, "closed");
    const closed = await notifier.send(c.review.id, { event: "closed", by: "Humain Test" });
    expect(closed.map((x) => [x.event, x.recipient.role, x.status, x.stopped ?? false])).toEqual([
      ["closed", "owner", "sent", false],
      ["closed", "reviewer", "failed", false],
    ]);
    expect(local(r.key).delivery.lastError).toBe("réponse HTTP 404");
    reviews.setState(c.review.id, "open");
    expect((await notifier.send(c.review.id, { event: "reopened", by: "Humain Test" })).map((x) => x.recipient.role)).toEqual(["owner"]);
    expect(hook.got("/e7/owner").map((n) => n.event)).toEqual(["closed", "reopened"]);
    const s = reviews.summary(reviews.get(c.review.id));
    expect(s.reviewers[0]!.state).toBe("active");
    expect(s.needsHuman).toBeNull();
  });

  it("cite le titre de la revue et le nom du participant dans {message}, sans injection", async () => {
    const pwned = join(scratch, "pwned-titre");
    const title = `Export $(touch ${pwned}1) \`touch ${pwned}2\` & echo x > ${pwned}3 & rem %PATH% "q" 'a' ; touch ${pwned}4`;
    const name = `R "x" & ver & $(id) %OS% 'y' ; ls`;
    const ownerOut = join(scratch, "owner.json");
    const reviewerOut = join(scratch, "reviewer.json");
    const c = agents.create({ payload: { title, manifest }, baseDir: scratch, notify: { kind: "cmd", command: command("ok", ownerOut) } });
    const r = agents.startReviewing(c.review.uid, { kind: "cmd", command: command("ok", reviewerOut) }, name);
    const shown = (s: string) => (process.platform === "win32" ? s.replace(/"/g, "'") : s);

    const { reports } = await republish(c);
    expect(reports).toEqual([expect.objectContaining({ status: "sent" })]);
    expect(JSON.parse(readFileSync(reviewerOut, "utf8")).message).toBe(
      shown(`LoopReview #${c.review.id} « ${title} » : owner a publié la publication 2 (revue code), à relire. Reprenez avec : lr resume --key ${r.key}`),
    );

    const sent = agents.publish(agents.key(r.key), { publication: 2, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "question", body: "?" }] }, scratch);
    expect(await notifier.send(c.review.id, { event: "review", round: sent.round })).toEqual([expect.objectContaining({ status: "sent" })]);
    expect(JSON.parse(readFileSync(ownerOut, "utf8")).message).toBe(
      shown(`LoopReview #${c.review.id} « ${title} » : ${name} a envoyé sa revue de la publication 2 : commentaires. Reprenez avec : lr resume --key ${c.key}`),
    );
    for (const i of [1, 2, 3, 4]) expect(existsSync(`${pwned}${i}`)).toBe(false);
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

  /** Rattrape sur B la branche poussée par A (les commits publiés). */
  const catchUp = () => {
    a.git("push", "-q", "origin", "feat");
    b.git("fetch", "-q", "origin");
    b.git("branch", "-q", "-f", "feat", "origin/feat");
  };
  const publishOnA = async (key: string, n: number) => {
    a.write("src/more.ts", `passe ${n}\n`);
    a.commit(`passe ${n}`);
    return json(a.dir, "publish", "--key", key, "--file", file({ message: `Passe ${n}.` }));
  };

  it("lr sync : plusieurs publications importées donnent une notification, et les arrêts importés préviennent l'owner", async () => {
    hook.reply.set("/m/r2", 500);
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${hook.url("/m/owner")}`);
    await json(a.dir, "sync");
    await json(b.dir, "sync");
    const r1 = (await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${hook.url("/m/r1")}`)).you.key as string;
    await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${hook.url("/m/r2")}`);
    await json(b.dir, "sync");
    await json(a.dir, "sync");

    // Deux publications sur A : une seule notification sur B, pour la dernière.
    const p2 = await publishOnA(owner.key, 2);
    const p3 = await publishOnA(owner.key, 3);
    expect([p2, p3].map((p) => p.notifications.map((x: { status: string }) => x.status))).toEqual([["remote", "remote"], ["remote", "remote"]]);
    catchUp();
    await json(a.dir, "sync");
    const onB = await json(b.dir, "sync");
    expect(onB.notifications.map((x: { event: string; recipient: { name: string }; status: string }) => [x.event, x.recipient.name, x.status])).toEqual([
      ["publication", "reviewer 1", "sent"],
      ["publication", "reviewer 2", "failed"],
    ]);
    expect(onB.notifications[1].stopped).toBe(true);
    expect(hook.got("/m/r1").map((n) => n.message)).toEqual([expect.stringContaining("owner a publié la publication 3")]);
    const localB = JSON.parse(readFileSync(join(b.dir, ".git", "loopreview", "local.json"), "utf8")).keys[r1];
    expect(localB.notified).toEqual(expect.arrayContaining([p2.publication.uid, p3.publication.uid]));

    // reviewer 1 arrête sur B ; reviewer 2 y est devenu injoignable. L'owner l'apprend au lr sync de A, une fois.
    expect((await json(b.dir, "stop-reviewing", "--key", r1)).notifications).toEqual([expect.objectContaining({ event: "stopped", status: "remote" })]);
    await json(b.dir, "sync");
    expect(hook.got("/m/owner")).toEqual([]);
    const onA = await json(a.dir, "sync");
    expect(onA.notifications.map((x: { event: string; status: string }) => [x.event, x.status])).toEqual([
      ["stopped", "sent"],
      ["unreachable", "sent"],
    ]);
    expect(hook.got("/m/owner").map((n) => n.message)).toEqual([
      expect.stringContaining("reviewer 1 ne relit plus, sans avoir approuvé la dernière publication"),
      expect.stringContaining("reviewer 2 est injoignable et ne relit plus"),
    ]);
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
  }, 180_000);

  it("lr sync : une relance faite ailleurs prévient l'owner une fois, et arrête les reviewers arrivés avant elle", async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${hook.url("/rl/owner")}`);
    await json(a.dir, "sync");
    await json(b.dir, "sync");
    // Ce reviewer rejoint sur A, et B ne le connaît pas encore au moment de la relance.
    const r = (await json(a.dir, "start-reviewing", owner.uid, "--notify", `url:${hook.url("/rl/r")}`)).you.key as string;
    const onB = new Reviews(b.dir);
    const relaunched = onB.relaunch(onB.resolveId(owner.uid)).relaunchedAt!;
    await json(b.dir, "sync");

    const first = await json(a.dir, "sync");
    expect(first.notifications).toEqual([expect.objectContaining({ event: "relaunched", status: "sent", recipient: expect.objectContaining({ role: "owner" }) })]);
    expect(hook.got("/rl/owner").map((n) => n.message)).toEqual([expect.stringContaining("L'humain (sur une autre machine) a relancé les revues")]);
    expect(hook.got("/rl/r")).toEqual([]);
    const onA = new Reviews(a.dir);
    const reviewer = onA.get(onA.resolveId(owner.uid)).participants.find((p) => p.role === "reviewer")!;
    expect(reviewer.stopped).toEqual({ at: relaunched, reason: "relaunched" });
    expect((await lr(a.dir, "publish", "--key", r, "--file", file({ publication: 1, verdict: "approve" }))).err).toContain("ne relisez plus");
    // Une fois seulement, et la machine B l'apprend aussi à son tour.
    expect((await json(a.dir, "sync")).notifications).toEqual([]);
    expect(hook.got("/rl/owner")).toHaveLength(1);
    await json(b.dir, "sync");
    expect(onB.get(onB.resolveId(owner.uid)).participants.find((p) => p.role === "reviewer")!.stopped).toEqual({ at: relaunched, reason: "relaunched" });
  }, 120_000);

  it("le bouton « Synchroniser » (POST /sync) prévient l'owner des revues importées", async () => {
    const owner = await json(a.dir, "publish", "--file", file({ title: "Export CSV", manifest }), "--notify", `url:${hook.url("/btn/owner")}`);
    await json(a.dir, "sync");
    await json(b.dir, "sync");
    const r = (await json(b.dir, "start-reviewing", owner.uid, "--notify", `url:${hook.url("/btn/r")}`)).you.key as string;
    await json(b.dir, "publish", "--key", r, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Échapper." }] }));
    await json(b.dir, "sync");

    const configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
    const projects = new Projects(configDir);
    const P = `/api/p/${projects.add(a.dir).project.id}`;
    const local = createServer({ projects, webDir: null, pollMs: 0, delivery: TEST_DELIVERY });
    const base = `http://127.0.0.1:${await listen(local.server, 0)}`;
    try {
      const res = await fetch(`${base}${P}/sync`, { method: "POST", headers: { "content-type": "application/json", "x-loopreview": "1" }, body: "{}" });
      expect(res.status).toBe(200);
      await local.deliveries();
      expect(hook.got("/btn/owner").map((n) => n.event)).toEqual(["review"]);
    } finally {
      await local.close();
      rmSync(configDir, { recursive: true, force: true });
    }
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
