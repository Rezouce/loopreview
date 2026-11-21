import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli/main.ts";
import { Projects } from "../src/core/projects.ts";
import type { Exec, ExecResult } from "../src/core/selfupdate.ts";
import { checkForUpdate, compareVersions, isNewer, readCache, UpdateWatcher, type UpdateStatus } from "../src/core/update.ts";
import { VERSION } from "../src/core/version.ts";
import { createServer, listen } from "../src/server/server.ts";
import { dismissedVersion, dismissVersion, updateBannerHTML } from "../web/update.ts";

/* Aucun accès réseau réel : un registre factice sur 127.0.0.1, et LR_HOME temporaire. */

interface Registry {
  url: string;
  hits: http.IncomingMessage[];
  close: () => Promise<void>;
}

/** Registre npm factice : `reply` répond à GET /loopreview/latest (ou ne répond jamais). */
async function registry(reply: (res: http.ServerResponse) => void): Promise<Registry> {
  const hits: http.IncomingMessage[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req);
    if (req.url !== "/loopreview/latest") {
      res.writeHead(404).end();
      return;
    }
    reply(res);
  });
  const port = await listen(server, 0);
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const latest = (version: string) => (res: http.ServerResponse) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ name: "loopreview", version }));
};

const PKG_VERSION = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")).version as string;
const NEWER = "99.0.0";

let home: string;
let reg: Registry | null;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lr-update-"));
  reg = null;
});
afterEach(async () => {
  await reg?.close();
  rmSync(home, { recursive: true, force: true });
});

const envFor = (extra: Record<string, string> = {}) => ({ LR_HOME: home, ...(reg ? { LR_REGISTRY_URL: reg.url } : {}), ...extra });

describe("versions", () => {
  it("compare les versions semver, pré-versions comprises", () => {
    const ordered = ["0.1.0", "0.1.1", "0.2.0-alpha", "0.2.0-alpha.1", "0.2.0-alpha.beta", "0.2.0-beta", "0.2.0-beta.2", "0.2.0-beta.11", "0.2.0-rc.1", "0.2.0", "0.10.0", "1.0.0"];
    for (let i = 0; i < ordered.length; i++) {
      for (let j = 0; j < ordered.length; j++) {
        expect(Math.sign(compareVersions(ordered[i]!, ordered[j]!)), `${ordered[i]} / ${ordered[j]}`).toBe(Math.sign(i - j));
      }
    }
    expect(compareVersions("v1.2.3", "1.2.3+build.5")).toBe(0);
    expect(isNewer("0.2.0", "0.1.0")).toBe(true);
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.1.0-rc.1", "0.1.0")).toBe(false);
    expect(isNewer("pas une version", "0.1.0")).toBe(false);
    expect(() => compareVersions("1.2", "1.2.0")).toThrow("Version invalide");
  });

  it("lr version et --version donnent la version de package.json", async () => {
    expect(VERSION).toBe(PKG_VERSION);
    for (const arg of ["version", "--version"]) {
      let out = "";
      await main([arg], { cwd: home, env: envFor(), out: (s) => (out += s), err: () => {} });
      expect(out).toBe(`${PKG_VERSION}\n`);
    }
  });
});

describe("vérification des mises à jour", () => {
  it("interroge le registre avec un User-Agent générique et garde le résultat", async () => {
    reg = await registry(latest(NEWER));
    const now = Date.parse("2026-11-21T10:00:00Z");
    const s = await checkForUpdate({ env: envFor(), current: "0.1.0", now: () => now });
    expect(s).toEqual({ current: "0.1.0", latest: NEWER, available: true, checkedAt: "2026-11-21T10:00:00.000Z" });
    expect(reg.hits).toHaveLength(1);
    const h = reg.hits[0]!;
    expect(h.method).toBe("GET");
    expect(h.headers["user-agent"]).toBe("loopreview/0.1.0");
    expect(h.headers.cookie).toBeUndefined();
    expect(h.headers.authorization).toBeUndefined();
    expect(JSON.parse(readFileSync(join(home, "update.json"), "utf8"))).toEqual({ checkedAt: "2026-11-21T10:00:00.000Z", latest: NEWER });
  });

  it("même version : rien de disponible", async () => {
    reg = await registry(latest("0.1.0"));
    expect(await checkForUpdate({ env: envFor(), current: "0.1.0" })).toMatchObject({ latest: "0.1.0", available: false });
  });

  it("une erreur (500, JSON invalide, version absente, délai dépassé) ne lève rien et est notée", async () => {
    const cases: [string, (res: http.ServerResponse) => void, string][] = [
      ["500", (res) => res.writeHead(500).end("boom"), "HTTP 500"],
      ["JSON invalide", (res) => res.writeHead(200, { "content-type": "application/json" }).end("{pas du json"), "réponse illisible"],
      ["sans version", (res) => res.writeHead(200).end(JSON.stringify({ name: "loopreview" })), "version absente"],
      ["délai dépassé", () => {}, "pas de réponse en 0.3 s"],
      ["corps sans fin", (res) => res.writeHead(200, { "content-type": "application/json" }).write('{"vers'), "pas de réponse en 0.3 s"],
    ];
    for (const [name, reply, error] of cases) {
      rmSync(join(home, "update.json"), { force: true });
      reg = await registry(reply);
      const started = Date.now();
      const s = await checkForUpdate({ env: envFor(), current: "0.1.0", timeoutMs: 300 });
      expect(Date.now() - started, name).toBeLessThan(5000);
      expect(s, name).toMatchObject({ latest: null, available: false });
      const cache = readCache(envFor())!;
      expect(cache.latest, name).toBeNull();
      expect(cache.error, name).toContain(error);
      await reg.close();
      reg = null;
    }
    // Registre injoignable (port fermé).
    rmSync(join(home, "update.json"), { force: true });
    const closed = await registry(latest(NEWER));
    await closed.close();
    expect(await checkForUpdate({ env: { LR_HOME: home, LR_REGISTRY_URL: closed.url }, current: "0.1.0" })).toMatchObject({ available: false });
    expect(readCache({ LR_HOME: home })!.error).toContain("registre injoignable");
  });

  it("ne réinterroge pas le registre avant 24 h, et garde la dernière version connue après un échec", async () => {
    let calls = 0;
    let answer: () => string = () => NEWER;
    const fetchLatest = async () => {
      calls++;
      return answer();
    };
    let now = Date.parse("2026-11-21T10:00:00Z");
    const check = () => checkForUpdate({ env: envFor(), current: "0.1.0", now: () => now, fetchLatest });
    expect((await check())!.latest).toBe(NEWER);
    expect(calls).toBe(1);
    now += 23 * 60 * 60 * 1000;
    expect((await check())!.available).toBe(true);
    expect(calls).toBe(1);
    now += 2 * 60 * 60 * 1000;
    answer = () => {
      throw new Error("réseau coupé");
    };
    const after = await check();
    expect(calls).toBe(2);
    // L'échec ne fait pas oublier la version connue, et attend lui aussi 24 h.
    expect(after).toMatchObject({ latest: NEWER, available: true });
    expect(readCache(envFor())).toMatchObject({ latest: NEWER, error: "réseau coupé" });
    await check();
    expect(calls).toBe(2);
    // Une date dans le futur (horloge reculée) ne bloque pas la vérification.
    now -= 3 * DAY;
    answer = () => "0.1.0";
    expect(await check()).toMatchObject({ latest: "0.1.0", available: false });
    expect(calls).toBe(3);
  });

  it("un cache illisible est ignoré", async () => {
    writeFileSync(join(home, "update.json"), "{oups");
    let calls = 0;
    await checkForUpdate({ env: envFor(), current: "0.1.0", fetchLatest: async () => (calls++, NEWER) });
    expect(calls).toBe(1);
  });

  it("LR_NO_UPDATE_CHECK=1 désactive tout", async () => {
    reg = await registry(latest(NEWER));
    expect(await checkForUpdate({ env: envFor({ LR_NO_UPDATE_CHECK: "1" }), current: "0.1.0" })).toBeNull();
    expect(reg.hits).toHaveLength(0);
    expect(existsSync(join(home, "update.json"))).toBe(false);
    // 0 ou vide : la vérification reste active.
    expect(await checkForUpdate({ env: envFor({ LR_NO_UPDATE_CHECK: "0" }), current: "0.1.0" })).toMatchObject({ available: true });
  });

  it("vérifie de nouveau tant que le serveur tourne, avec une minuterie qui ne retient pas le processus", async () => {
    let calls = 0;
    let now = Date.parse("2026-11-21T10:00:00Z");
    const changes: (UpdateStatus | null)[] = [];
    const announced: string[] = [];
    let version = "0.1.0";
    const w = new UpdateWatcher({
      env: envFor(),
      current: "0.1.0",
      now: () => now,
      tickMs: 10,
      fetchLatest: async () => (calls++, version),
      announce: (s) => announced.push(s.latest!),
    });
    w.subscribe(() => changes.push(w.status()));
    try {
      await w.start();
      expect((w as unknown as { timer: NodeJS.Timeout }).timer.hasRef()).toBe(false);
      expect(calls).toBe(1);
      expect(announced).toEqual([]);
      version = NEWER;
      await new Promise((r) => setTimeout(r, 60));
      expect(calls).toBe(1);
      now += DAY + 1;
      await new Promise((r) => setTimeout(r, 60));
      await w.check();
      expect(calls).toBe(2);
      expect(announced).toEqual([NEWER]);
      expect(w.status()).toMatchObject({ latest: NEWER, available: true });
      expect(changes.map((c) => c?.latest)).toEqual(["0.1.0", NEWER]);
    } finally {
      w.stop();
    }
  });
});

/* ---------- lr serve ---------- */

/** lr serve avec un serveur injecté qui démarre la vérification puis s'arrête. */
async function serve(env: Record<string, string>, after?: (u: UpdateWatcher | null) => Promise<void>) {
  let out = "";
  let err = "";
  let watcher: UpdateWatcher | null | undefined;
  const io: Io = {
    cwd: home,
    env,
    out: (s) => (out += s),
    err: (s) => (err += s),
    serve: async ({ updates }) => {
      watcher = updates;
      out += "LoopReview : http://127.0.0.1:4747/\n";
      await updates?.start();
      await after?.(updates);
    },
  };
  const code = await main(["serve", "--no-open"], io);
  return { code, out, err, watcher };
}

describe("lr serve", () => {
  it("annonce une nouvelle version dans son terminal, sous l'adresse", async () => {
    reg = await registry(latest(NEWER));
    const res = await serve(envFor());
    expect(res.code, res.err).toBe(0);
    expect(res.out).toBe(`LoopReview : http://127.0.0.1:4747/\nVersion ${NEWER} disponible : lr self-update\n`);
    expect(reg.hits).toHaveLength(1);
  });

  it("ne dit rien quand la version est la dernière, ni quand le registre répond mal", async () => {
    reg = await registry(latest(PKG_VERSION));
    expect((await serve(envFor())).out).toBe("LoopReview : http://127.0.0.1:4747/\n");
    await reg.close();
    reg = await registry((res) => res.writeHead(500).end());
    rmSync(join(home, "update.json"));
    const res = await serve(envFor());
    expect(res.code).toBe(0);
    expect(res.out + res.err).toBe("LoopReview : http://127.0.0.1:4747/\n");
  });

  it("LR_NO_UPDATE_CHECK=1 : aucune vérification", async () => {
    reg = await registry(latest(NEWER));
    const res = await serve(envFor({ LR_NO_UPDATE_CHECK: "1" }));
    expect(res.watcher).toBeNull();
    expect(res.out).not.toContain("disponible");
    expect(reg.hits).toHaveLength(0);
  });

  it("les commandes des agents n'interrogent jamais le registre", async () => {
    reg = await registry(latest(NEWER));
    const io: Io = { cwd: home, env: envFor(), out: () => {}, err: () => {}, home };
    await main(["help"], io);
    await main(["version"], io);
    await main(["resume", "--key", "x.y.z"], io);
    await main(["install-skills", "--dir", join(home, "skills")], io);
    expect(reg.hits).toHaveLength(0);
    expect(existsSync(join(home, "update.json"))).toBe(false);
  });

  it("expose l'état à l'interface (/api/update) et prévient les pages ouvertes", async () => {
    let version = NEWER;
    let now = Date.parse("2026-11-21T10:00:00Z");
    const w = new UpdateWatcher({ env: envFor(), current: "0.1.0", now: () => now, fetchLatest: async () => version });
    const local = createServer({ projects: new Projects(home), webDir: null, pollMs: 0, updates: w });
    const port = await listen(local.server, 0);
    const base = `http://127.0.0.1:${port}`;
    const events: string[] = [];
    let wake = () => {};
    const sse = http.get(`${base}/api/events`, (rs) =>
      rs.on("data", (c: Buffer) => {
        events.push(c.toString());
        wake();
      }),
    );
    /** Attend un morceau du flux d'événements qui contient `text` (après les précédents). */
    const waitFor = (text: string, from: number) =>
      new Promise<void>((resolve) => {
        wake = () => events.slice(from).some((e) => e.includes(text)) && resolve();
        wake();
      });
    try {
      await waitFor(": ok", 0);
      // Rien de connu avant la première vérification.
      expect(await (await fetch(`${base}/api/update`)).json()).toBeNull();
      let seen = events.length;
      await w.start();
      await waitFor("event: update", seen);
      expect(await (await fetch(`${base}/api/update`)).json()).toEqual({ current: "0.1.0", latest: NEWER, available: true, checkedAt: "2026-11-21T10:00:00.000Z" });
      // 25 h plus tard, une version plus récente encore.
      version = "100.0.0";
      now += DAY + 60 * 60 * 1000;
      seen = events.length;
      await w.check();
      await waitFor("event: update", seen);
      expect((await (await fetch(`${base}/api/update`)).json()).latest).toBe("100.0.0");
    } finally {
      sse.destroy();
      w.stop();
      await local.close();
    }
  });

  it("sans vérification, /api/update renvoie null", async () => {
    const local = createServer({ projects: new Projects(home), webDir: null, pollMs: 0 });
    const port = await listen(local.server, 0);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/api/update`)).json()).toBeNull();
    } finally {
      await local.close();
    }
  });
});

/* ---------- bandeau de l'interface ---------- */

describe("bandeau de mise à jour", () => {
  const status = (o: Partial<UpdateStatus> = {}): UpdateStatus => ({ current: "0.1.0", latest: "0.2.0", available: true, checkedAt: "2026-11-21T10:00:00.000Z", ...o });

  it("annonce la version et la commande, et se referme pour la session", () => {
    const html = updateBannerHTML(status(), null);
    expect(html).toContain("LoopReview 0.2.0 disponible");
    expect(html).toContain("lr self-update");
    expect(html).toContain('data-upd-x="0.2.0"');
    expect(updateBannerHTML(status({ available: false, latest: "0.1.0" }), null)).toBe("");
    expect(updateBannerHTML(null, null)).toBe("");
    // Masqué pour 0.2.0, il revient pour une version plus récente.
    expect(updateBannerHTML(status(), "0.2.0")).toBe("");
    expect(updateBannerHTML(status({ latest: "0.3.0" }), "0.2.0")).toContain("0.3.0");
    expect(updateBannerHTML(status({ latest: "<b>" as string }), null)).not.toContain("<b>disponible");
  });

  it("retient la version masquée, sans casser si le stockage est indisponible", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(dismissedVersion(store)).toBeNull();
    dismissVersion("0.2.0", store);
    expect(dismissedVersion(store)).toBe("0.2.0");
    const broken = {
      getItem: () => {
        throw new Error("bloqué");
      },
      setItem: () => {
        throw new Error("bloqué");
      },
    };
    expect(dismissedVersion(broken)).toBeNull();
    expect(() => dismissVersion("0.2.0", broken)).not.toThrow();
    expect(dismissedVersion(null)).toBeNull();
  });
});

/* ---------- lr self-update ---------- */

interface Call {
  cmd: string;
  args: string[];
  shell?: boolean;
}

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

/**
 * Exécution simulée : enregistre les commandes, répond selon `answer`. Une ligne passée au shell
 * (npm.cmd sous Windows) est découpée en commande et arguments ; `raw` garde l'appel tel quel.
 */
function fakeExec(answer: (c: Call) => Partial<ExecResult> | undefined) {
  const calls: Call[] = [];
  const raw: Call[] = [];
  const exec: Exec = (cmd, args, opts) => {
    raw.push({ cmd, args, shell: opts.shell });
    const [bin, ...words] = opts.shell ? cmd.split(" ") : [cmd];
    const c = { cmd: bin!, args: [...words, ...args], shell: opts.shell };
    calls.push(c);
    return { status: 0, stdout: "", stderr: "", ...answer(c) };
  };
  return { exec, calls, raw };
}

describe("lr self-update", () => {
  let globalRoot: string;
  let installDir: string;
  /** Ce que répondent `npm view loopreview@latest version` et le nouveau `lr --version`. */
  let published: string;
  let installed: string;
  const targets = () => [join(home, "claude", "skills"), join(home, "codex", "skills")];

  beforeEach(() => {
    globalRoot = join(home, "npm-global", "node_modules");
    installDir = join(globalRoot, "loopreview");
    mkdirSync(join(installDir, "dist"), { recursive: true });
    writeFileSync(join(installDir, "package.json"), JSON.stringify({ name: "loopreview", version: PKG_VERSION }));
    for (const t of targets()) mkdirSync(join(t, ".."), { recursive: true });
    writeFileSync(join(home, "skills.json"), JSON.stringify({ targets: targets() }));
    published = NEWER;
    installed = NEWER;
  });

  const bin = () => join(globalRoot, "loopreview", "dist", "lr.js");

  /** Réponses d'une installation globale. */
  const globalAnswers = (c: Call): Partial<ExecResult> | undefined => {
    if (c.cmd === NPM && c.args.join(" ") === "root -g") return { stdout: `${globalRoot}\n` };
    if (c.cmd === NPM && c.args.join(" ") === "view loopreview@latest version") return { stdout: `${published}\n` };
    if (c.cmd === process.execPath && c.args[1] === "--version") return { stdout: `${installed}\n` };
    return undefined;
  };
  /** Les étapes, en un mot chacune. */
  const steps = (calls: Call[]) => calls.map((c) => (c.args[0] === bin() ? c.args[1] : c.args[0]));

  async function selfUpdate(exec: Exec, dir = installDir, ...args: string[]) {
    let out = "";
    let err = "";
    const code = await main(["self-update", ...args], { cwd: home, env: envFor(), out: (s) => (out += s), err: (s) => (err += s), exec, installDir: dir });
    return { code, out, err };
  }

  it("installation globale : version demandée à npm, npm install -g, puis le nouveau binaire réinstalle les skills", async () => {
    // Le registre direct n'est jamais interrogé : npm suit sa propre configuration (.npmrc, proxy).
    reg = await registry(latest("0.0.1"));
    const { exec, calls, raw } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code, res.err).toBe(0);
    const win = process.platform === "win32" || undefined;
    expect(calls).toEqual([
      { cmd: NPM, args: ["root", "-g"], shell: win },
      { cmd: NPM, args: ["view", "loopreview@latest", "version"], shell: win },
      { cmd: NPM, args: ["install", "-g", "loopreview@latest"], shell: win },
      { cmd: process.execPath, args: [bin(), "--version"], shell: undefined },
      ...targets().map((t) => ({ cmd: process.execPath, args: [bin(), "install-skills", "--dir", t], shell: undefined })),
    ]);
    expect(reg.hits).toHaveLength(0);
    // Sous Windows, npm.cmd passe par le shell en une ligne écrite par lr ; le nouveau lr, jamais.
    expect(raw[2]).toEqual(
      win ? { cmd: "npm.cmd install -g loopreview@latest", args: [], shell: true } : { cmd: "npm", args: ["install", "-g", "loopreview@latest"], shell: undefined },
    );
    expect(raw.slice(3).every((c) => !c.shell)).toBe(true);
    expect(res.out).toContain(`Mise à jour de LoopReview ${PKG_VERSION} → ${NEWER}`);
    expect(res.out).toContain(`LoopReview ${PKG_VERSION} → ${NEWER}\n`);
    expect(res.out).toContain(`Skills réinstallés :\n  ${targets()[0]}\n  ${targets()[1]}\n`);
    // Le cache connaît la dernière version.
    expect(readCache(envFor())!.latest).toBe(NEWER);
  });

  it("version inchangée après l'installation (miroir en retard, droits) : erreur, skills non réinstallés", async () => {
    installed = PKG_VERSION;
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code).toBe(1);
    expect(res.err).toContain(`est toujours en version ${PKG_VERSION} (npm annonçait ${NEWER})`);
    expect(res.err).toContain("miroir en retard");
    expect(res.err).toContain("droits insuffisants");
    expect(res.out).not.toContain(`LoopReview ${PKG_VERSION} → ${PKG_VERSION}`);
    expect(steps(calls)).toEqual(["root", "view", "install", "--version"]);

    // Version illisible : même chose.
    const broken = fakeExec((c) => (c.args[1] === "--version" ? { status: 1, stderr: "SyntaxError" } : globalAnswers(c)));
    const res2 = await selfUpdate(broken.exec);
    expect(res2.code).toBe(1);
    expect(res2.err).toContain("ne donne pas sa version");
  });

  it("ignore une cible dont le dossier parent a disparu et la retire de skills.json", async () => {
    rmSync(join(home, "codex"), { recursive: true });
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code, res.err).toBe(0);
    expect(calls.filter((c) => c.args[1] === "install-skills").map((c) => c.args[3])).toEqual([targets()[0]]);
    expect(existsSync(join(home, "codex"))).toBe(false);
    expect(res.out).toContain(`Cibles ignorées et retirées de skills.json (dossier parent disparu) :\n  ${targets()[1]}\n`);
    expect(JSON.parse(readFileSync(join(home, "skills.json"), "utf8")).targets).toEqual([targets()[0]]);
  });

  it("signale une cible de skills en échec, et un échec de npm", async () => {
    const failing = fakeExec((c) => (c.args.includes(targets()[1]!) ? { status: 1, stderr: "EACCES" } : globalAnswers(c)));
    const res = await selfUpdate(failing.exec);
    expect(res.code).toBe(1);
    expect(res.out).toContain(`${targets()[1]} : échec (EACCES)`);

    const npmDown = fakeExec((c) => (c.args[0] === "install" ? { status: 1, stderr: "npm ERR! 403" } : globalAnswers(c)));
    const down = await selfUpdate(npmDown.exec);
    expect(down.code).toBe(1);
    expect(down.err).toContain("npm install -g loopreview@latest a échoué : npm ERR! 403");
    expect(npmDown.calls.some((c) => c.args.includes("install-skills"))).toBe(false);
  });

  it("déjà à jour : le dit sans rien réinstaller, sauf avec --force", async () => {
    published = installed = PKG_VERSION;
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code, res.err).toBe(0);
    expect(res.out).toBe(`LoopReview est à jour (version ${PKG_VERSION}).\n`);
    expect(steps(calls)).toEqual(["root", "view"]);

    const forced = fakeExec(globalAnswers);
    const again = await selfUpdate(forced.exec, installDir, "--force");
    expect(again.code, again.err).toBe(0);
    expect(again.out).toContain(`LoopReview réinstallé (version ${PKG_VERSION})`);
    expect(steps(forced.calls)).toEqual(["root", "view", "install", "--version", "install-skills", "install-skills"]);
  });

  it("npm view en échec (proxy, registre) : refus, sauf avec --force", async () => {
    const down = (c: Call) => (c.args[0] === "view" ? { status: 1, stderr: "npm ERR! code ETIMEDOUT" } : globalAnswers(c));
    const { exec, calls } = fakeExec(down);
    const res = await selfUpdate(exec);
    expect(res.code).toBe(1);
    expect(res.err).toContain("ETIMEDOUT");
    expect(res.err).toContain("--force");
    expect(steps(calls)).toEqual(["root", "view"]);
    const forced = fakeExec(down);
    expect((await selfUpdate(forced.exec, installDir, "--force")).code).toBe(0);
    expect(steps(forced.calls)).toContain("install");
  });

  it("installation de développement (clone git, npm link) : refus avec la marche à suivre", async () => {
    const clone = join(home, "clone");
    mkdirSync(join(clone, ".git"), { recursive: true });
    const linked = join(home, "copie");
    mkdirSync(linked);
    for (const dir of [clone, linked]) {
      const { exec, calls } = fakeExec(() => undefined);
      const res = await selfUpdate(exec, dir);
      expect(res.code).toBe(1);
      expect(res.err).toContain("installation de développement");
      for (const step of ["git pull", "npm install", "npm run build"]) expect(res.err).toContain(step);
      expect(calls).toEqual([]);
    }
  });

  it("copie locale d'un projet (node_modules hors de npm root -g) : refus", async () => {
    const local = join(home, "projet", "node_modules", "loopreview");
    mkdirSync(local, { recursive: true });
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec, local);
    expect(res.code).toBe(1);
    expect(res.err).toContain("pas depuis l'installation globale");
    expect(calls).toHaveLength(1);
  });
});
