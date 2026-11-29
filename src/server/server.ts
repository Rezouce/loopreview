import { createReadStream, existsSync, readFileSync, statSync, watch } from "node:fs";
import http from "node:http";
import { extname, join, normalize, sep } from "node:path";
import * as g from "../core/git.ts";
import { extOf } from "../core/manifest.ts";
import { IMAGE_MAX_BYTES, MEDIA_MIME } from "../core/media.ts";
import type { Actor, CommentAction, Kind, RoundScope, Side, ThreadTarget, Verdict } from "../core/model.ts";
import { shownReady } from "../core/approval.ts";
import { browse, describeProject, type Project, type Projects } from "../core/projects.ts";
import { Dispatcher, type Events } from "../core/dispatch.ts";
import type { Delivery } from "../core/notify.ts";
import { createPr, planPr, runGh, type GhRunner } from "../core/pr.ts";
import { ReviewError, Reviews } from "../core/reviews.ts";
import type { UpdateStatus } from "../core/update.ts";
import * as writes from "../core/writes.ts";

export interface ServerOptions {
  projects: Projects;
  me?: Actor;
  webDir: string | null;
  pollMs?: number;
  delivery?: Delivery;
  gh?: GhRunner;
  updates?: { status(): UpdateStatus | null; subscribe(fn: () => void): () => void } | null;
  watch?: WatchDir;
  /** How often the media nothing refers to are deleted in the opened projects (default 1 hour, 0 disables). */
  pruneMs?: number;
  /** What this server runs, answered on GET /api/server so a later `lr serve` can tell whether to reuse it. */
  identity?: { version: string; build: string };
  /** Called on POST /api/server/stop, when a newer `lr serve` takes the port over. Without it the route refuses. */
  onStop?: () => void;
}

/** What GET /api/server answers: enough for `lr serve` to recognise another LoopReview server and its build. */
export interface ServerInfo {
  app: "loopreview";
  version: string;
  build: string;
  pid: number;
}

export type WatchDir = (dir: string, onFile: (file: string) => void) => { close(): void };

const watchDir: WatchDir = (dir, onFile) => watch(dir, (_ev, file) => onFile(String(file ?? "")));

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".map": "application/json",
  ...Object.fromEntries(Object.entries(MEDIA_MIME).map(([ext, type]) => [`.${ext}`, type])),
};

const IMAGE_UPLOAD = /^\/reviews\/(\d+)\/images$/;

const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'";

class RawFile {
  constructor(
    readonly file: string,
    readonly type: string,
  ) {}
}

interface Entry {
  project: Project;
  reviews: Reviews;
  me: Actor;
  watcher: { close(): void } | null;
  dispatcher: Dispatcher;
}

type Handler = (m: RegExpExecArray, body: any, url: URL) => unknown;
type ProjectHandler = (e: Entry, m: RegExpExecArray, body: any, url: URL) => unknown;
type Route<H> = { method: string; pattern: RegExp; handle: H; readOnly?: boolean };

export interface LocalServer {
  server: http.Server;
  notify: (project: string | null, id: number | null) => void;
  deliveries: () => Promise<void>;
  flushChanges: () => void;
  close: () => Promise<void>;
}

export function createServer(opts: ServerOptions): LocalServer {
  const { projects } = opts;
  const clients = new Set<http.ServerResponse>();
  const entries = new Map<string, Entry>();
  const num = (s: string | undefined) => Number(s);

  const notify = (project: string | null, id: number | null, origin: string | null = null) => {
    const msg = `event: change\ndata: ${JSON.stringify({ project, id, origin })}\n\n`;
    for (const c of clients) c.write(msg);
  };

  const sending = new Set<Promise<void>>();
  const tell = (e: Entry, events: Events | Events[]) => {
    const p = e.dispatcher
      .later(events)
      .then(
        (reports) => {
          if (reports.length && !Array.isArray(events)) notify(e.project.id, events.review);
        },
        (err) => console.error(err),
      )
      .finally(() => sending.delete(p));
    sending.add(p);
  };

  const pending = new Map<string, Set<number>>();
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const [pid, ids] of pending) for (const id of ids) notify(pid, id);
    pending.clear();
  };

  function entry(pid: string): Entry {
    const cached = entries.get(pid);
    if (cached) return cached;
    const project = projects.require(pid);
    if (!existsSync(project.path)) throw new HttpError(410, `The folder ${project.path} no longer exists.`);
    const reviews = new Reviews(project.path);
    const me = opts.me ?? { name: g.userName(project.path), agent: false };
    let watcher: Entry["watcher"] = null;
    try {
      watcher = (opts.watch ?? watchDir)(reviews.store.reviewsDir, (file) => {
        const id = Number(/^(\d+)\.json$/.exec(file)?.[1]);
        if (!id || reviews.store.isOwnWrite(id)) return;
        const set = pending.get(pid) ?? new Set<number>();
        set.add(id);
        pending.set(pid, set);
        timer ??= setTimeout(flush, 120);
      });
    } catch {}
    const e: Entry = { project, reviews, me, watcher, dispatcher: new Dispatcher(reviews, opts.delivery, opts.gh ?? runGh) };
    entries.set(pid, e);
    prune(e);
    return e;
  }

  const prune = (e: Entry) => {
    try {
      e.reviews.pruneAllImages();
    } catch (err) {
      console.error(`lr: media cleanup failed for ${e.project.path}: ${(err as Error).message}`);
    }
  };
  const pruning = opts.pruneMs === 0 ? null : setInterval(() => entries.forEach(prune), opts.pruneMs ?? 60 * 60 * 1000);
  pruning?.unref();

  function projectInfo(p: Project) {
    const empty = { ...p, worktree: null as string | null, missing: true, branch: null as string | null, open: 0, needsHuman: 0, ready: 0 };
    if (!existsSync(p.path)) return empty;
    try {
      const reviews = new Reviews(p.path);
      const list = reviews.list().filter((r) => r.state === "open").map((r) => reviews.summary(r));
      return {
        ...p,
        ...describeProject(p.path),
        missing: false,
        branch: g.currentBranch(p.path),
        open: list.length,
        needsHuman: list.filter((s) => s.needsHuman).length,
        ready: list.filter((s) => shownReady(s) && !s.pr).length,
      };
    } catch {
      return empty;
    }
  }

  const global: Route<Handler>[] = [
    { method: "GET", pattern: /^\/api\/projects$/, handle: () => projects.list().map(projectInfo) },
    {
      method: "POST",
      pattern: /^\/api\/projects$/,
      handle: (_m, b) => {
        const { project, existing } = projects.add(req(b.path, "path"));
        return { project: projectInfo(project), existing };
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/projects\/([0-9a-f]+)$/,
      handle: (m) => {
        projects.remove(m[1]!);
        entries.get(m[1]!)?.watcher?.close();
        entries.delete(m[1]!);
        return { ok: true };
      },
    },
    { method: "GET", pattern: /^\/api\/fs$/, handle: (_m, _b, url) => browse(url.searchParams.get("path") ?? undefined) },
    { method: "GET", pattern: /^\/api\/update$/, handle: () => opts.updates?.status() ?? null },
    {
      method: "GET",
      pattern: /^\/api\/server$/,
      handle: (): ServerInfo => ({ app: "loopreview", version: opts.identity?.version ?? "unknown", build: opts.identity?.build ?? "unknown", pid: process.pid }),
    },
    {
      method: "POST",
      pattern: /^\/api\/server\/stop$/,
      readOnly: true,
      handle: () => {
        const stop = opts.onStop;
        if (!stop) throw new HttpError(409, "This server cannot be stopped from the API.");
        setImmediate(stop); // Once the answer is sent.
        return { ok: true };
      },
    },
  ];

  const scoped: Route<ProjectHandler>[] = [
    { method: "GET", pattern: /^\/me$/, handle: (e) => ({ me: e.me, project: projectInfo(e.project) }) },
    {
      method: "GET",
      pattern: /^\/branches$/,
      handle: (e) => ({ branches: g.branches(e.project.path), current: g.currentBranch(e.project.path), defaultBase: g.defaultBase(e.project.path) }),
    },
    { method: "GET", pattern: /^\/reviews$/, handle: (e) => e.reviews.summaries() },
    {
      method: "POST",
      pattern: /^\/sync$/,
      handle: (e) => {
        const {
          report: { remote, pulled, pushed },
          events,
        } = writes.sync(e.reviews);
        tell(e, events);
        return {
          remote,
          imported: pulled?.imported.length ?? 0,
          updated: (pulled?.updated.length ?? 0) + pushed.results.filter((x) => x.merged).length,
          pushed: pushed.results.filter((x) => x.pushed).length,
          saved: pushed.results.filter((x) => x.written).length,
          errors: [...(pulled?.errors ?? []), ...pushed.errors.map((x) => ({ uid: x.uid, message: `#${x.id} not pushed: ${x.message}` }))],
        };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews$/,
      handle: (e, _m, b) => {
        const { review, existing } = e.reviews.open({
          base: str(b.base),
          head: str(b.head),
          title: str(b.title),
          description: str(b.description),
          maxRounds: b.maxRounds === undefined ? undefined : Number(b.maxRounds),
          author: b.author === undefined || b.author === null ? e.me : authorOf(b.author),
        });
        return { id: review.id, existing };
      },
    },
    { method: "GET", pattern: /^\/reviews\/(\d+)$/, handle: (e, m) => e.reviews.view(num(m[1]), e.me) },
    {
      method: "PATCH",
      pattern: /^\/reviews\/(\d+)$/,
      handle: (e, m, b) => {
        const id = num(m[1]);
        if (b.state === "open" || b.state === "closed") tell(e, writes.setState(e.reviews, id, b.state, e.me.name).events);
        const patch = { title: str(b.title), description: str(b.description), maxRounds: b.maxRounds === undefined ? undefined : Number(b.maxRounds) };
        tell(e, writes.update(e.reviews, id, patch, e.me.name).events);
        return { ok: true };
      },
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/file$/,
      handle: (e, m, _b, url) => {
        const path = url.searchParams.get("path");
        if (!path) throw new HttpError(400, "Missing path parameter.");
        const side = (url.searchParams.get("side") ?? "new") as Side;
        const rev = url.searchParams.get("rev");
        return { lines: e.reviews.fileLines(num(m[1]), path, side, rev ? Number(rev) : undefined) };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/threads$/,
      handle: (e, m, b) => {
        if (b.target !== undefined && b.target !== null) {
          return e.reviews.addThread(num(m[1]), e.me, {
            target: b.target as ThreadTarget,
            kind: b.kind as Kind | undefined,
            body: str(b.body) ?? "",
            suggestion: str(b.suggestion),
            quote: str(b.quote),
          });
        }
        return e.reviews.addThread(num(m[1]), e.me, {
          path: req(b.path, "path"),
          side: b.side as Side | undefined,
          start: Number(b.start),
          end: b.end === undefined ? undefined : Number(b.end),
          kind: b.kind as Kind | undefined,
          body: str(b.body) ?? "",
          suggestion: str(b.suggestion),
          quote: str(b.quote),
          revision: b.revision === undefined || b.revision === null ? undefined : Number(b.revision),
        });
      },
    },
    {
      method: "PATCH",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)$/,
      handle: (e, m, b) =>
        e.reviews.editThread(num(m[1]), num(m[2]), e.me, {
          body: str(b.body),
          kind: b.kind as Kind | undefined,
          suggestion: b.suggestion === null ? null : str(b.suggestion),
        }),
    },
    {
      method: "DELETE",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)$/,
      handle: (e, m) => (e.reviews.deleteThread(num(m[1]), num(m[2]), e.me), { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)\/comments$/,
      handle: (e, m, b) =>
        e.reviews.reply(num(m[1]), num(m[2]), e.me, {
          body: str(b.body),
          action: b.action as CommentAction | undefined,
          suggestion: str(b.suggestion),
        }),
    },
    {
      method: "DELETE",
      pattern: /^\/reviews\/(\d+)\/threads\/(\d+)\/comments\/(\d+)$/,
      handle: (e, m) => (e.reviews.deleteComment(num(m[1]), num(m[2]), num(m[3]), e.me), { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/viewed$/,
      handle: (e, m, b) => (e.reviews.setViewed(num(m[1]), e.me, req(b.path, "path"), b.blob ? String(b.blob) : null), { ok: true }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/preview$/,
      readOnly: true,
      handle: (e, m, b) => ({
        markdown: e.reviews.preview(num(m[1]), e.me, b.verdict as Verdict | undefined, str(b.body) ?? "", str(b.scope) as RoundScope | undefined),
      }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/submit$/,
      handle: (e, m, b) => {
        const { round, events } = writes.submit(e.reviews, num(m[1]), e.me, {
          verdict: b.verdict as Verdict | undefined,
          body: str(b.body),
          scope: str(b.scope) as RoundScope | undefined,
          createPrWhenReady: b.createPrWhenReady === true,
        });
        tell(e, events);
        return round;
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/approve$/,
      handle: (e, m, b) => {
        const { round, events } = writes.approve(e.reviews, num(m[1]), e.me, req(b.publication, "publication"), str(b.body) ?? "", b.createPrWhenReady === true);
        tell(e, events);
        return round;
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/rounds$/,
      handle: (e, m, b) => {
        if (!Array.isArray(b.reviewers) || !b.reviewers.every((x: unknown) => typeof x === "string")) throw new HttpError(400, "reviewers must be a list of participant ids.");
        const { review, events } = writes.raiseRounds(e.reviews, num(m[1]), Number(b.maxRounds), b.reviewers as string[], e.me.name);
        tell(e, events);
        return { maxRounds: review.maxRounds };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/relaunch$/,
      handle: (e, m) => {
        const { review, events } = writes.relaunch(e.reviews, num(m[1]), e.me.name);
        tell(e, events);
        return { relaunchedAt: review.relaunchedAt };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/pr\/preview$/,
      readOnly: true,
      handle: (e, m) => {
        const plan = planPr(e.reviews, e.reviews.get(num(m[1])));
        return { command: plan.command, body: plan.body, notPushed: plan.notPushed };
      },
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/pr$/,
      handle: (e, m, b) => createPr(e.reviews, e.reviews.get(num(m[1])), opts.gh, { push: b.push === true }),
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/branches$/,
      handle: (e, m) => ({ branches: e.reviews.linkCandidates(num(m[1])), current: g.currentBranch(e.project.path) }),
    },
    {
      method: "POST",
      pattern: /^\/reviews\/(\d+)\/link$/,
      handle: (e, m, b) => ({ head: e.reviews.link(num(m[1]), req(b.branch, "branch")).head }),
    },
    {
      method: "POST",
      pattern: IMAGE_UPLOAD,
      readOnly: true,
      handle: (e, m, b) => ({ id: e.reviews.addImage(num(m[1]), b as Buffer) }),
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/media\/([^/]+)$/,
      handle: (e, m) => {
        const file = e.reviews.mediaFile(num(m[1]), m[2]!);
        return new RawFile(file, MEDIA_MIME[extOf(file)] ?? "application/octet-stream");
      },
    },
    {
      method: "GET",
      pattern: /^\/reviews\/(\d+)\/rounds\/(\d+)\/feedback$/,
      handle: (e, m) => ({ markdown: e.reviews.roundFeedback(num(m[1]), num(m[2])) }),
    },
  ];

  const server = http.createServer(async (rq, rs) => {
    try {
      const host = rq.headers.host ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) throw new HttpError(403, "Host refused.");
      const url = new URL(rq.url ?? "/", `http://${host}`);
      const method = rq.method ?? "GET";

      if (url.pathname === "/api/events") {
        rs.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        rs.write(": ok\n\n");
        clients.add(rs);
        rq.on("close", () => clients.delete(rs));
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        if (method !== "GET" && rq.headers["x-loopreview"] !== "1") throw new HttpError(403, "Missing x-loopreview header.");
        const pm = /^\/api\/p\/([0-9a-f]+)(\/.*)$/.exec(url.pathname);
        const upload = method === "POST" && !!pm && IMAGE_UPLOAD.test(pm[2]!);
        const body = method === "GET" || method === "DELETE" ? {} : upload ? await readBody(rq, IMAGE_MAX_BYTES, "Images are limited to 10 MB.") : await readJson(rq);
        let result: unknown;
        let changed: [string | null, number | null] = [null, null];
        let readOnly = method === "GET";
        if (pm) {
          const rest = pm[2]!;
          const route = scoped.find((r) => r.method === method && r.pattern.test(rest));
          if (!route) throw new HttpError(404, "Unknown route.");
          const e = entry(pm[1]!);
          result = g.sameRefs(() => route.handle(e, route.pattern.exec(rest)!, body, url));
          changed = [pm[1]!, Number(/^\/reviews\/(\d+)/.exec(rest)?.[1]) || null];
          readOnly ||= !!route.readOnly;
        } else {
          const route = global.find((r) => r.method === method && r.pattern.test(url.pathname));
          if (!route) throw new HttpError(404, "Unknown route.");
          result = g.sameRefs(() => route.handle(route.pattern.exec(url.pathname)!, body, url));
          readOnly ||= !!route.readOnly;
        }
        if (result instanceof RawFile) return sendFile(rq, rs, result);
        send(rs, 200, result);
        if (!readOnly) {
          const [cp, cid] = changed;
          const origin = rq.headers["x-loopreview-client"];
          notify(cp, cid, typeof origin === "string" && /^[a-z0-9]{1,32}$/.test(origin) ? origin : null);
        }
        return;
      }

      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed.");
      serveStatic(opts.webDir, url.pathname, rs);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof ReviewError ? e.status : e instanceof g.GitError ? 400 : 500;
      if (status === 500) console.error(e);
      if (!rs.headersSent) send(rs, status, { error: (e as Error).message });
      else rs.end();
    }
  });

  const seen = new Map<string, string>();
  const poll =
    opts.pollMs === 0
      ? null
      : setInterval(() => {
          if (!clients.size) return;
          for (const [pid, e] of entries) {
            try {
              const heads = g.branchHeads(e.project.path);
              for (const r of e.reviews.list()) {
                if (r.state !== "open") continue;
                const head = heads.get(r.head);
                const key = `${pid}:${r.id}`;
                const known = seen.get(key) ?? r.revisions.at(-1)!.head;
                if (head) seen.set(key, head);
                if (head && head !== known) notify(pid, r.id);
              }
            } catch {}
          }
        }, opts.pollMs ?? 2500);
  const beat = setInterval(() => {
    for (const c of clients) c.write(": ping\n\n");
  }, 25_000);

  const unsubscribe = opts.updates?.subscribe(() => {
    for (const c of clients) c.write("event: update\ndata: {}\n\n");
  });

  return {
    server,
    notify,
    flushChanges: flush,
    deliveries: async () => {
      while (sending.size) await Promise.all([...sending]);
    },
    close: () =>
      new Promise((resolve) => {
        for (const e of entries.values()) e.watcher?.close();
        if (poll) clearInterval(poll);
        clearInterval(beat);
        if (pruning) clearInterval(pruning);
        unsubscribe?.();
        if (timer) clearTimeout(timer);
        for (const c of clients) c.end();
        clients.clear();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

function authorOf(v: unknown): Actor {
  const a = v as { name?: unknown; agent?: unknown };
  const name = typeof a?.name === "string" ? a.name.trim() : "";
  if (!name || name.length > 60) throw new HttpError(400, "Invalid owner name (1 to 60 characters).");
  return { name, agent: a.agent === true };
}

function str(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : String(v);
}

function req(v: unknown, name: string): string {
  if (v === undefined || v === null || v === "") throw new HttpError(400, `Missing ${name} field.`);
  return String(v);
}

function send(rs: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data ?? null);
  rs.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  rs.end(body);
}

function sendFile(rq: http.IncomingMessage, rs: http.ServerResponse, f: RawFile) {
  const size = statSync(f.file).size;
  const headers = {
    "content-type": f.type,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
    "cache-control": "private, max-age=31536000, immutable",
    "accept-ranges": "bytes",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(rq.headers.range ?? ""));
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else start = Math.max(0, size - Number(range[2]));
    if (start > end) {
      rs.writeHead(416, { "content-range": `bytes */${size}` });
      rs.end();
      return;
    }
    rs.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
  } else rs.writeHead(200, { ...headers, "content-length": size });
  if (size === 0) return void rs.end();
  createReadStream(f.file, { start, end })
    .on("error", () => rs.destroy())
    .pipe(rs);
}

function readBody(rq: http.IncomingMessage, limit: number, tooLarge = "Request too large."): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    rq.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
      else chunks.length = 0;
    });
    rq.on("end", () => (size > limit ? reject(new HttpError(413, tooLarge)) : resolve(Buffer.concat(chunks))));
    rq.on("error", reject);
  });
}

async function readJson(rq: http.IncomingMessage): Promise<any> {
  const raw = await readBody(rq, 4 * 1024 * 1024);
  if (!raw.length) return {};
  try {
    const v = JSON.parse(raw.toString("utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

function serveStatic(webDir: string | null, pathname: string, rs: http.ServerResponse) {
  if (!webDir || !existsSync(webDir)) throw new HttpError(404, "UI not built: run `npm run build`.");
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const file = normalize(join(webDir, rel));
  if (!file.startsWith(normalize(webDir) + sep) || !existsSync(file)) throw new HttpError(404, "Not found.");
  const type = MIME[extname(file)] ?? "application/octet-stream";
  rs.writeHead(200, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "cache-control": "no-cache",
    ...(type.startsWith("text/html") ? { "content-security-policy": CSP, "referrer-policy": "no-referrer" } : {}),
  });
  rs.end(readFileSync(file));
}

export function listen(server: http.Server, port: number, tries = 20): Promise<number> {
  return new Promise((resolve, reject) => {
    const attempt = (p: number, left: number) => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        if (e.code === "EADDRINUSE" && left > 0 && port !== 0) attempt(p + 1, left - 1);
        else reject(e);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : p);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(p, "127.0.0.1");
    };
    attempt(port, tries);
  });
}
