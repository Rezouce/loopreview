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

/* No real network access: a fake registry on 127.0.0.1, and a temporary LR_HOME. */

interface Registry {
  url: string;
  hits: http.IncomingMessage[];
  close: () => Promise<void>;
}

/** Fake npm registry: `reply` answers GET /loopreview/latest (or never answers). */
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
  it("compares semver versions, pre-releases included", () => {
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
    expect(isNewer("not a version", "0.1.0")).toBe(false);
    expect(() => compareVersions("1.2", "1.2.0")).toThrow("Invalid version: 1.2");
  });

  it("lr version and --version print the version from package.json", async () => {
    expect(VERSION).toBe(PKG_VERSION);
    for (const arg of ["version", "--version"]) {
      let out = "";
      await main([arg], { cwd: home, env: envFor(), out: (s) => (out += s), err: () => {} });
      expect(out).toBe(`${PKG_VERSION}\n`);
    }
  });
});

describe("update check", () => {
  it("queries the registry with a generic User-Agent and keeps the result", async () => {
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

  it("same version: nothing available", async () => {
    reg = await registry(latest("0.1.0"));
    expect(await checkForUpdate({ env: envFor(), current: "0.1.0" })).toMatchObject({ latest: "0.1.0", available: false });
  });

  it("an error (500, invalid JSON, missing version, timeout) throws nothing and is recorded", async () => {
    const cases: [string, (res: http.ServerResponse) => void, string][] = [
      ["500", (res) => res.writeHead(500).end("boom"), "registry: HTTP 500"],
      ["invalid JSON", (res) => res.writeHead(200, { "content-type": "application/json" }).end("{not json"), "registry: unreadable response"],
      ["no version", (res) => res.writeHead(200).end(JSON.stringify({ name: "loopreview" })), "registry: missing or invalid version"],
      ["timeout", () => {}, "registry: no response within 0.3 s"],
      ["endless body", (res) => res.writeHead(200, { "content-type": "application/json" }).write('{"vers'), "registry: no response within 0.3 s"],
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
    // Registry unreachable (closed port).
    rmSync(join(home, "update.json"), { force: true });
    const closed = await registry(latest(NEWER));
    await closed.close();
    expect(await checkForUpdate({ env: { LR_HOME: home, LR_REGISTRY_URL: closed.url }, current: "0.1.0" })).toMatchObject({ available: false });
    expect(readCache({ LR_HOME: home })!.error).toContain("registry unreachable");
  });

  it("does not query the registry again before 24 h, and keeps the latest known version after a failure", async () => {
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
      throw new Error("network down");
    };
    const after = await check();
    expect(calls).toBe(2);
    // The failure does not forget the known version, and also waits 24 h.
    expect(after).toMatchObject({ latest: NEWER, available: true });
    expect(readCache(envFor())).toMatchObject({ latest: NEWER, error: "network down" });
    await check();
    expect(calls).toBe(2);
    // A date in the future (clock set back) does not block the check.
    now -= 3 * DAY;
    answer = () => "0.1.0";
    expect(await check()).toMatchObject({ latest: "0.1.0", available: false });
    expect(calls).toBe(3);
  });

  it("an unreadable cache is ignored", async () => {
    writeFileSync(join(home, "update.json"), "{oops");
    let calls = 0;
    await checkForUpdate({ env: envFor(), current: "0.1.0", fetchLatest: async () => (calls++, NEWER) });
    expect(calls).toBe(1);
  });

  it("LR_NO_UPDATE_CHECK=1 turns everything off", async () => {
    reg = await registry(latest(NEWER));
    expect(await checkForUpdate({ env: envFor({ LR_NO_UPDATE_CHECK: "1" }), current: "0.1.0" })).toBeNull();
    expect(reg.hits).toHaveLength(0);
    expect(existsSync(join(home, "update.json"))).toBe(false);
    // 0 or empty: the check stays on.
    expect(await checkForUpdate({ env: envFor({ LR_NO_UPDATE_CHECK: "0" }), current: "0.1.0" })).toMatchObject({ available: true });
  });

  it("checks again while the server runs, with a timer that does not keep the process alive", async () => {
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

/** lr serve with an injected server that starts the check then stops. */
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
      out += "LoopReview: http://127.0.0.1:4747/\n";
      await updates?.start();
      await after?.(updates);
    },
  };
  const code = await main(["serve", "--no-open"], io);
  return { code, out, err, watcher };
}

describe("lr serve", () => {
  it("announces a new version in its terminal, below the URL", async () => {
    reg = await registry(latest(NEWER));
    const res = await serve(envFor());
    expect(res.code, res.err).toBe(0);
    expect(res.out).toBe(`LoopReview: http://127.0.0.1:4747/\nVersion ${NEWER} available: lr self-update\n`);
    expect(reg.hits).toHaveLength(1);
  });

  it("says nothing when the version is the latest, nor when the registry answers badly", async () => {
    reg = await registry(latest(PKG_VERSION));
    expect((await serve(envFor())).out).toBe("LoopReview: http://127.0.0.1:4747/\n");
    await reg.close();
    reg = await registry((res) => res.writeHead(500).end());
    rmSync(join(home, "update.json"));
    const res = await serve(envFor());
    expect(res.code).toBe(0);
    expect(res.out + res.err).toBe("LoopReview: http://127.0.0.1:4747/\n");
  });

  it("LR_NO_UPDATE_CHECK=1: no check", async () => {
    reg = await registry(latest(NEWER));
    const res = await serve(envFor({ LR_NO_UPDATE_CHECK: "1" }));
    expect(res.watcher).toBeNull();
    expect(res.out).not.toContain("available");
    expect(reg.hits).toHaveLength(0);
  });

  it("agent commands never query the registry", async () => {
    reg = await registry(latest(NEWER));
    const io: Io = { cwd: home, env: envFor(), out: () => {}, err: () => {}, home };
    await main(["help"], io);
    await main(["version"], io);
    await main(["resume", "--key", "x.y.z"], io);
    await main(["install-skills", "--dir", join(home, "skills")], io);
    expect(reg.hits).toHaveLength(0);
    expect(existsSync(join(home, "update.json"))).toBe(false);
  });

  it("exposes the state to the UI (/api/update) and notifies open pages", async () => {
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
    /** Waits for a chunk of the event stream that contains `text` (after the previous ones). */
    const waitFor = (text: string, from: number) =>
      new Promise<void>((resolve) => {
        wake = () => events.slice(from).some((e) => e.includes(text)) && resolve();
        wake();
      });
    try {
      await waitFor(": ok", 0);
      // Nothing known before the first check.
      expect(await (await fetch(`${base}/api/update`)).json()).toBeNull();
      let seen = events.length;
      await w.start();
      await waitFor("event: update", seen);
      expect(await (await fetch(`${base}/api/update`)).json()).toEqual({ current: "0.1.0", latest: NEWER, available: true, checkedAt: "2026-11-21T10:00:00.000Z" });
      // 25 h later, an even newer version.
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

  it("without a check, /api/update returns null", async () => {
    const local = createServer({ projects: new Projects(home), webDir: null, pollMs: 0 });
    const port = await listen(local.server, 0);
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/api/update`)).json()).toBeNull();
    } finally {
      await local.close();
    }
  });
});

/* ---------- UI banner ---------- */

describe("update banner", () => {
  const status = (o: Partial<UpdateStatus> = {}): UpdateStatus => ({ current: "0.1.0", latest: "0.2.0", available: true, checkedAt: "2026-11-21T10:00:00.000Z", ...o });

  it("announces the version and the command, and closes for the session", () => {
    const html = updateBannerHTML(status(), null);
    expect(html).toContain("LoopReview 0.2.0 available");
    expect(html).toContain("lr self-update");
    expect(html).toContain('data-upd-x="0.2.0"');
    expect(updateBannerHTML(status({ available: false, latest: "0.1.0" }), null)).toBe("");
    expect(updateBannerHTML(null, null)).toBe("");
    // Hidden for 0.2.0, it comes back for a newer version.
    expect(updateBannerHTML(status(), "0.2.0")).toBe("");
    expect(updateBannerHTML(status({ latest: "0.3.0" }), "0.2.0")).toContain("0.3.0");
    expect(updateBannerHTML(status({ latest: "<b>" as string }), null)).not.toContain("<b> available");
  });

  it("remembers the hidden version, without breaking when storage is unavailable", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(dismissedVersion(store)).toBeNull();
    dismissVersion("0.2.0", store);
    expect(dismissedVersion(store)).toBe("0.2.0");
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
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
 * Simulated execution: records the commands, answers with `answer`. A line passed to the shell
 * (npm.cmd on Windows) is split into command and arguments; `raw` keeps the call as is.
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
  /** What `npm view loopreview@latest version` and the new `lr --version` answer. */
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

  /** Answers of a global install. */
  const globalAnswers = (c: Call): Partial<ExecResult> | undefined => {
    if (c.cmd === NPM && c.args.join(" ") === "root -g") return { stdout: `${globalRoot}\n` };
    if (c.cmd === NPM && c.args.join(" ") === "view loopreview@latest version") return { stdout: `${published}\n` };
    if (c.cmd === process.execPath && c.args[1] === "--version") return { stdout: `${installed}\n` };
    return undefined;
  };
  /** The steps, one word each. */
  const steps = (calls: Call[]) => calls.map((c) => (c.args[0] === bin() ? c.args[1] : c.args[0]));

  async function selfUpdate(exec: Exec, dir = installDir, ...args: string[]) {
    let out = "";
    let err = "";
    const code = await main(["self-update", ...args], { cwd: home, env: envFor(), out: (s) => (out += s), err: (s) => (err += s), exec, installDir: dir });
    return { code, out, err };
  }

  it("global install: version asked from npm, npm install -g, then the new binary reinstalls the skills", async () => {
    // The registry is never queried directly: npm follows its own configuration (.npmrc, proxy).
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
    // On Windows, npm.cmd goes through the shell as one line written by lr; the new lr never does.
    expect(raw[2]).toEqual(
      win ? { cmd: "npm.cmd install -g loopreview@latest", args: [], shell: true } : { cmd: "npm", args: ["install", "-g", "loopreview@latest"], shell: undefined },
    );
    expect(raw.slice(3).every((c) => !c.shell)).toBe(true);
    expect(res.out).toContain(`Updating LoopReview ${PKG_VERSION} → ${NEWER}: npm install -g loopreview@latest\n`);
    expect(res.out).toContain(`LoopReview ${PKG_VERSION} → ${NEWER}\n`);
    expect(res.out).toContain(`Skills reinstalled:\n  ${targets()[0]}\n  ${targets()[1]}\n`);
    // The cache knows the latest version.
    expect(readCache(envFor())!.latest).toBe(NEWER);
  });

  it("version unchanged after the install (mirror behind, rights): error, skills not reinstalled", async () => {
    installed = PKG_VERSION;
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code).toBe(1);
    expect(res.err).toContain(`is still at version ${PKG_VERSION} (npm announced ${NEWER})`);
    expect(res.err).toContain("mirror that is behind");
    expect(res.err).toContain("insufficient rights");
    expect(res.out).not.toContain(`LoopReview ${PKG_VERSION} → ${PKG_VERSION}`);
    expect(steps(calls)).toEqual(["root", "view", "install", "--version"]);

    // Unreadable version: same thing.
    const broken = fakeExec((c) => (c.args[1] === "--version" ? { status: 1, stderr: "SyntaxError" } : globalAnswers(c)));
    const res2 = await selfUpdate(broken.exec);
    expect(res2.code).toBe(1);
    expect(res2.err).toContain("does not report its version");
  });

  it("moves an old ~/.codex/skills target to ~/.agents/skills, where Codex reads skills now", async () => {
    const user = join(home, "user");
    const legacy = join(user, ".codex", "skills");
    mkdirSync(join(legacy, "loopreview-reviewer"), { recursive: true });
    writeFileSync(join(home, "skills.json"), JSON.stringify({ targets: [targets()[0], legacy] }));
    const { exec, calls } = fakeExec(globalAnswers);
    const code = await main(["self-update"], { cwd: home, home: user, env: envFor(), out: () => {}, err: () => {}, exec, installDir });
    expect(code).toBe(0);
    const agents = join(user, ".agents", "skills");
    expect(calls.filter((c) => c.args[1] === "install-skills").map((c) => c.args[3])).toEqual([targets()[0], agents]);
    expect(JSON.parse(readFileSync(join(home, "skills.json"), "utf8")).targets).toEqual([targets()[0], agents]);
    expect(existsSync(join(legacy, "loopreview-reviewer"))).toBe(false);
  });

  it("skips a target whose parent folder is gone and removes it from skills.json", async () => {
    rmSync(join(home, "codex"), { recursive: true });
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code, res.err).toBe(0);
    expect(calls.filter((c) => c.args[1] === "install-skills").map((c) => c.args[3])).toEqual([targets()[0]]);
    expect(existsSync(join(home, "codex"))).toBe(false);
    expect(res.out).toContain(`Targets skipped and removed from skills.json (parent folder gone):\n  ${targets()[1]}\n`);
    expect(JSON.parse(readFileSync(join(home, "skills.json"), "utf8")).targets).toEqual([targets()[0]]);
  });

  it("reports a failed skills target, and an npm failure", async () => {
    const failing = fakeExec((c) => (c.args.includes(targets()[1]!) ? { status: 1, stderr: "EACCES" } : globalAnswers(c)));
    const res = await selfUpdate(failing.exec);
    expect(res.code).toBe(1);
    expect(res.out).toContain(`${targets()[1]}: failed (EACCES)`);

    const npmDown = fakeExec((c) => (c.args[0] === "install" ? { status: 1, stderr: "npm ERR! 403" } : globalAnswers(c)));
    const down = await selfUpdate(npmDown.exec);
    expect(down.code).toBe(1);
    expect(down.err).toContain("npm install -g loopreview@latest failed: npm ERR! 403");
    expect(npmDown.calls.some((c) => c.args.includes("install-skills"))).toBe(false);
  });

  it("already up to date: says so without reinstalling anything, unless --force", async () => {
    published = installed = PKG_VERSION;
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec);
    expect(res.code, res.err).toBe(0);
    expect(res.out).toBe(`LoopReview is up to date (version ${PKG_VERSION}).\n`);
    expect(steps(calls)).toEqual(["root", "view"]);

    const forced = fakeExec(globalAnswers);
    const again = await selfUpdate(forced.exec, installDir, "--force");
    expect(again.code, again.err).toBe(0);
    expect(again.out).toContain(`LoopReview reinstalled (version ${PKG_VERSION})`);
    expect(steps(forced.calls)).toEqual(["root", "view", "install", "--version", "install-skills", "install-skills"]);
  });

  it("npm view failing (proxy, registry): refused, unless --force", async () => {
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

  it("development install (git clone, npm link): refused with the steps to follow", async () => {
    const clone = join(home, "clone");
    mkdirSync(join(clone, ".git"), { recursive: true });
    const linked = join(home, "copy");
    mkdirSync(linked);
    for (const dir of [clone, linked]) {
      const { exec, calls } = fakeExec(() => undefined);
      const res = await selfUpdate(exec, dir);
      expect(res.code).toBe(1);
      expect(res.err).toContain("is a development install");
      for (const step of ["git pull", "npm install", "npm run build"]) expect(res.err).toContain(step);
      expect(calls).toEqual([]);
    }
  });

  it("local copy in a project (node_modules outside npm root -g): refused", async () => {
    const local = join(home, "project", "node_modules", "loopreview");
    mkdirSync(local, { recursive: true });
    const { exec, calls } = fakeExec(globalAnswers);
    const res = await selfUpdate(exec, local);
    expect(res.code).toBe(1);
    expect(res.err).toContain("not from the global npm install");
    expect(calls).toHaveLength(1);
  });
});
