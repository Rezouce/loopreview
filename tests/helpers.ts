import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";
import http from "node:http";
import { main, type Io } from "../src/cli/main.ts";
import { hooks, type Delivery, type DirectNotify, type Notification } from "../src/core/notify.ts";
import { listen } from "../src/server/server.ts";

export interface Repo {
  dir: string;
  git: (...args: string[]) => string;
  write: (path: string, content: string) => void;
  commit: (msg: string) => string;
  cleanup: () => void;
}

export function repoAt(dir: string): Repo {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "", GIT_COMMITTER_DATE: "" } });
  const write = (path: string, content: string) => {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const head = () => {
    const h = readFileSync(join(dir, ".git", "HEAD"), "utf8").trim();
    const ref = h.startsWith("ref: ") ? join(dir, ".git", h.slice(5)) : null;
    return ref === null ? h : existsSync(ref) ? readFileSync(ref, "utf8").trim() : git("rev-parse", "HEAD").trim();
  };
  const commit = (msg: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", msg);
    return head();
  };
  return { dir, git, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

let template: string | undefined;
function emptyRepo(): string {
  if (template) return template;
  const dir = mkdtempSync(join(tmpdir(), "lr-template-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Human Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git("config", "maintenance.auto", "false");
  git("config", "gc.auto", "0");
  rmSync(join(dir, ".git", "hooks"), { recursive: true, force: true });
  return (template = dir);
}

export function makeRepo(): Repo {
  return repoAt(copyDirs([emptyRepo()])[0]!);
}

export function copyDirs(dirs: string[]): string[] {
  const copies = dirs.map(() => mkdtempSync(join(tmpdir(), "lr-test-")));
  const forms = (p: string) => [p.replaceAll("\\", "\\\\"), p, p.replaceAll("\\", "/")];
  dirs.forEach((src, i) => {
    cpSync(src, copies[i]!, { recursive: true });
    const config = [join(copies[i]!, ".git", "config"), join(copies[i]!, "config")].find((f) => existsSync(f));
    if (!config) return;
    let text = readFileSync(config, "utf8");
    dirs.forEach((d, j) => forms(d).forEach((f, k) => (text = text.replaceAll(f, forms(copies[j]!)[k]!))));
    writeFileSync(config, text);
  });
  return copies;
}

export function fixture<T extends Record<string, string>>(build: () => T): () => T {
  let built: T | undefined;
  return () => {
    built ??= build();
    const keys = Object.keys(built) as (keyof T)[];
    const copies = copyDirs(keys.map((k) => built![k]!));
    return Object.fromEntries(keys.map((k, i) => [k, copies[i]])) as T;
  };
}

export function repoFixture(build: (r: Repo) => void): () => Repo {
  const make = fixture(() => {
    const r = makeRepo();
    build(r);
    return { dir: r.dir };
  });
  return () => repoAt(make().dir);
}

export const CONFIG_DIR = mkdtempSync(join(tmpdir(), "lr-config-"));
afterAll(() => rmSync(CONFIG_DIR, { recursive: true, force: true }));

export const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";

export async function lr(dir: string, ...argv: string[]) {
  return lrWith({}, dir, ...argv);
}

export const TEST_DELIVERY = hooks({ waitMs: 1500 });

export type Reply = number | "hang" | "stream";

export interface Hooks {
  url: (path: string) => string;
  got: (path: string) => Notification[];
  reply: Map<string, Reply>;
}

export interface HookServer extends Hooks {
  closed: (path: string) => number;
  close: () => Promise<void>;
}

export async function hookServer(): Promise<HookServer> {
  const received: { path: string; body: Notification }[] = [];
  const reply = new Map<string, Reply>();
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

export interface Recorder extends Hooks {
  delivery: Delivery;
  sent: { notify: DirectNotify; notification: Notification }[];
}

const RECORDED = "http://hooks.invalid";

export function recorder(): Recorder {
  const sent: Recorder["sent"] = [];
  const reply = new Map<string, Reply>();
  const pathOf = (notify: DirectNotify) => (notify.kind === "url" && notify.url.startsWith(RECORDED) ? notify.url.slice(RECORDED.length) : null);
  return {
    sent,
    reply,
    url: (path) => RECORDED + path,
    got: (path) => sent.filter((x) => pathOf(x.notify) === path).map((x) => x.notification),
    delivery: async (notify, notification) => {
      sent.push({ notify, notification });
      const path = pathOf(notify);
      const r = (path !== null && reply.get(path)) || 200;
      if (r === "hang") return { ok: false, error: "no response within 1500 ms" };
      return r === "stream" || (r >= 200 && r < 300) ? { ok: true } : { ok: false, error: `HTTP response ${r}` };
    },
  };
}

export async function lrWith(opts: { env?: Record<string, string>; home?: string; delivery?: Delivery }, dir: string, ...argv: string[]) {
  let out = "";
  let err = "";
  const io: Io = {
    cwd: dir,
    env: { LR_HOME: CONFIG_DIR, ...opts.env },
    home: opts.home,
    delivery: opts.delivery ?? TEST_DELIVERY,
    out: (s) => (out += s),
    err: (s) => (err += s),
    stdin: () => "",
  };
  const code = await main(argv, io);
  return { code, out, err, json: () => JSON.parse(out) };
}

export const cloneArgs = (name: string) =>
  ["-c", `user.name=${name}`, "-c", "user.email=b@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0"];

export const sharedClones = () =>
  fixture(() => {
    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    execFileSync("git", ["init", "-q", "--bare", "-b", "main"], { cwd: bare });
    execFileSync("git", ["config", "receive.autogc", "false"], { cwd: bare });
    const a = makeRepo();
    a.write("src/csv.ts", lines(20));
    a.commit("init");
    a.git("checkout", "-q", "-b", "feat");
    a.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    a.commit("feat: csv");
    a.git("remote", "add", "origin", bare);
    a.git("push", "-q", "origin", "main", "feat");
    const b = mkdtempSync(join(tmpdir(), "lr-clone-"));
    execFileSync("git", ["clone", "-q", ...cloneArgs("Human B"), bare, "."], { cwd: b });
    execFileSync("git", ["branch", "-q", "feat", "origin/feat"], { cwd: b });
    return { bare, a: a.dir, b };
  });
