import { createReadStream, existsSync, mkdirSync, statSync, watch } from "node:fs";
import http from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { cancelAll, Evals, type NewAgent } from "../core/evals.ts";
import * as g from "../core/git.ts";
import { LrError } from "../core/model.ts";
import { describeProject, type Projects } from "../core/projects.ts";
import { launchAgent, type Launch } from "../core/runner.ts";
import { evalStatus, summarize } from "../core/scores.ts";

export interface ServerOptions {
  projects: Projects;
  webDir: string | null;
  launch?: Launch;
  /** What this server runs, answered on GET /api/server so a later `lr serve` can tell whether to reuse it. */
  identity?: { version: string; build: string };
  /** Called on POST /api/server/stop, when a newer `lr serve` takes the port over. Without it the route refuses. */
  onStop?: () => void;
  /** Watch the storage for writes from other lr processes (default true). */
  watch?: boolean;
}

/** What GET /api/server answers: enough for `lr serve` to recognise another LoopReview server and its build. */
export interface ServerInfo {
  app: "loopreview";
  version: string;
  build: string;
  pid: number;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".map": "application/json",
};

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'";
/** A file the owner attached runs nothing: an HTML or SVG file is shown as a sandboxed document. */
const FILE_CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";
const FILE_ROUTE = /^\/projects\/(\w+)\/evals\/(\d+)\/files\/([^/]+)$/;

type Handler = (m: RegExpExecArray, body: any, url: URL) => unknown | Promise<unknown>;

export interface LocalServer {
  server: http.Server;
  /** Resolves once the runs started by this server ended (for tests). */
  idle: () => Promise<void>;
  close: () => Promise<void>;
}

export function createServer(opts: ServerOptions): LocalServer {
  const { projects } = opts;
  const launch = opts.launch ?? launchAgent;
  const clients = new Set<http.ServerResponse>();
  const evals = new Map<string, Evals>();
  const watchers = new Map<string, { close(): void }>();
  const runs = new Set<Promise<unknown>>();

  const pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  const notify = (project: string) => {
    pending.add(project);
    timer ??= setTimeout(() => {
      timer = null;
      for (const p of pending) for (const c of clients) c.write(`event: change\ndata: ${JSON.stringify({ project: p })}\n\n`);
      pending.clear();
    }, 150);
  };

  function evalsOf(pid: string): Evals {
    const cached = evals.get(pid);
    if (cached) return cached;
    const project = projects.require(pid);
    if (!existsSync(project.path)) throw new LrError(`The folder ${project.path} no longer exists.`, 410);
    const e = new Evals(project.path);
    evals.set(pid, e);
    if (opts.watch !== false) {
      try {
        mkdirSync(e.dir, { recursive: true });
        // State and spec files only: an agent's log grows line by line, and its work folder churns.
        const relevant = (file: string | null) => !file || /\.json$/.test(file);
        watchers.set(pid, watch(e.dir, { recursive: true }, (_ev, file) => relevant(file ? String(file) : null) && notify(pid)));
      } catch {}
    }
    return e;
  }

  const start = (pid: string, e: Evals, id: number, only?: string[]) => {
    const p = e.run(id, { launch, onChange: () => notify(pid) }, only).catch((err) => console.error(err));
    runs.add(p);
    void p.finally(() => runs.delete(p));
  };

  const projectInfo = (p: ReturnType<Projects["list"]>[number]) => {
    const missing = !existsSync(p.path);
    let worktree: string | null = null;
    let status = { running: 0, total: 0 };
    if (!missing) {
      try {
        worktree = describeProject(p.path).worktree;
        const list = evalsOf(p.id).list();
        status = { running: list.filter((e) => evalStatus(e) === "running").length, total: list.length };
      } catch {}
    }
    return { ...p, missing, worktree, evaluations: status.total, running: status.running };
  };

  const routes: [string, RegExp, Handler][] = [
    ["GET", /^\/server$/, () => ({ app: "loopreview", version: opts.identity?.version ?? "", build: opts.identity?.build ?? "", pid: process.pid })],
    [
      "POST",
      /^\/server\/stop$/,
      () => {
        if (!opts.onStop) throw new LrError("This server cannot be stopped from here.", 403);
        setTimeout(opts.onStop, 50);
        return { ok: true };
      },
    ],
    ["GET", /^\/projects$/, () => ({ projects: projects.list().map(projectInfo) })],
    ["POST", /^\/projects$/, (_m, b) => projects.add(String(b?.path ?? ""))],
    [
      "DELETE",
      /^\/projects\/(\w+)$/,
      (m) => {
        projects.remove(m[1]!);
        watchers.get(m[1]!)?.close();
        watchers.delete(m[1]!);
        evals.delete(m[1]!);
        return { ok: true };
      },
    ],
    [
      "GET",
      /^\/projects\/(\w+)$/,
      (m) => projectInfo(projects.require(m[1]!)),
    ],
    [
      "GET",
      /^\/projects\/(\w+)\/branches$/,
      (m) => {
        const root = evalsOf(m[1]!).root;
        return { branches: g.branches(root), current: g.currentBranch(root), defaultBase: g.defaultBase(root) };
      },
    ],
    [
      "GET",
      /^\/projects\/(\w+)\/commits$/,
      (_m, _b, url) => {
        const e = evalsOf(_m[1]!);
        const base = url.searchParams.get("base") ?? "";
        const head = url.searchParams.get("head") ?? "";
        const headSha = g.revParse(e.root, head);
        const from = headSha && g.revParse(e.root, base) ? g.diffBase(e.root, base, headSha) : null;
        return { commits: from && headSha ? g.commitsBetween(e.root, from, headSha).slice(0, 50) : [] };
      },
    ],
    ["GET", /^\/projects\/(\w+)\/evals$/, (m) => ({ evaluations: evalsOf(m[1]!).list().map(summarize) })],
    [
      "POST",
      /^\/projects\/(\w+)\/evals$/,
      (m, b) => {
        const pid = m[1]!;
        const e = evalsOf(pid);
        const created = e.create({
          base: String(b?.base ?? ""),
          head: String(b?.head ?? ""),
          intent: String(b?.intent ?? ""),
          agents: (Array.isArray(b?.agents) ? b.agents : []) as NewAgent[],
          createdBy: g.userName(e.root),
          // Paths in a manifest loaded in the browser start from the repository root.
          manifest: b?.manifest ?? undefined,
          manifestDir: e.root,
        });
        // Without agents, the evaluation waits for a human to choose them on its page.
        if (created.agents.length) start(pid, e, created.id);
        return { id: created.id };
      },
    ],
    [
      "POST",
      /^\/projects\/(\w+)\/evals\/(\d+)\/start$/,
      (m, b) => {
        const e = evalsOf(m[1]!);
        const id = Number(m[2]);
        e.setAgents(id, (Array.isArray(b?.agents) ? b.agents : []) as NewAgent[]);
        start(m[1]!, e, id);
        notify(m[1]!);
        return { ok: true };
      },
    ],
    ["GET", /^\/projects\/(\w+)\/evals\/(\d+)$/, (m) => evalsOf(m[1]!).view(Number(m[2]))],
    [
      "DELETE",
      /^\/projects\/(\w+)\/evals\/(\d+)$/,
      (m) => {
        evalsOf(m[1]!).remove(Number(m[2]));
        notify(m[1]!);
        return { ok: true };
      },
    ],
    [
      "POST",
      /^\/projects\/(\w+)\/evals\/(\d+)\/agents\/(\w+)\/rerun$/,
      (m) => {
        const e = evalsOf(m[1]!);
        const id = Number(m[2]);
        const agent = e.get(id).agents.find((a) => a.id === m[3]);
        if (!agent) throw new LrError(`Agent ${m[3]} not found.`, 404);
        if (agent.status === "running" || agent.status === "queued") throw new LrError(`Agent ${agent.id} is already running.`, 409);
        start(m[1]!, e, id, [agent.id]);
        return { ok: true };
      },
    ],
    [
      "POST",
      /^\/projects\/(\w+)\/evals\/(\d+)\/agents\/(\w+)\/cancel$/,
      (m) => {
        evalsOf(m[1]!).cancel(Number(m[2]), m[3]!);
        return { ok: true };
      },
    ],
    ["GET", /^\/projects\/(\w+)\/evals\/(\d+)\/agents\/(\w+)\/log$/, (m) => ({ log: evalsOf(m[1]!).log(Number(m[2]), m[3]!) })],
  ];

  async function readBody(req: http.IncomingMessage): Promise<unknown> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 1024 * 1024) throw new LrError("Request too large.", 413);
      chunks.push(c as Buffer);
    }
    if (!chunks.length) return undefined;
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new LrError("Invalid JSON.");
    }
  }

  function serveStatic(path: string, res: http.ServerResponse) {
    if (!opts.webDir) {
      res.writeHead(404, { "content-type": "text/plain" }).end("The web UI is not built: run npm run build.");
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(path === "/" ? "/index.html" : path);
    } catch {
      res.writeHead(400, { "content-type": "text/plain" }).end("Bad URL");
      return;
    }
    const rel = normalize(decoded).replace(/^([/\\])+/, "");
    const file = join(opts.webDir, rel);
    if (!file.startsWith(opts.webDir + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "content-security-policy": CSP, "cache-control": "no-cache" });
    createReadStream(file).pipe(res);
  }

  const json = (res: http.ServerResponse, status: number, data: unknown) =>
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(data));

  // Nothing a request does may stop the server: it runs the agents too.
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: (e as Error).message });
      else res.end();
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // Only local pages: a page from another site that resolves its name to 127.0.0.1 gets nothing.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) return json(res, 403, { error: "Forbidden host." });
    if (!url.pathname.startsWith("/api/")) return serveStatic(url.pathname, res);
    const path = url.pathname.slice(4);
    if (req.method !== "GET" && req.headers["x-loopreview"] !== "1") return json(res, 403, { error: "Missing x-loopreview header." });
    if (req.method === "GET" && path === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": hello\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    const fm = req.method === "GET" ? FILE_ROUTE.exec(path) : null;
    if (fm) {
      try {
        const file = evalsOf(fm[1]!).file(Number(fm[2]), decodeURIComponent(fm[3]!));
        res.writeHead(200, {
          "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
          "content-security-policy": FILE_CSP,
          "x-content-type-options": "nosniff",
          "cache-control": "private, max-age=3600",
        });
        createReadStream(file).pipe(res);
      } catch (e) {
        json(res, e instanceof LrError ? e.status : 500, { error: (e as Error).message });
      }
      return;
    }
    const route = routes.find(([method, re]) => method === req.method && re.test(path));
    if (!route) return json(res, 404, { error: "Unknown route." });
    try {
      const body = req.method === "GET" ? undefined : await readBody(req);
      json(res, 200, await route[2](route[1].exec(path)!, body, url));
    } catch (e) {
      const status = e instanceof LrError ? e.status : e instanceof g.GitError ? 400 : e instanceof URIError ? 400 : 500;
      if (status === 500) console.error(e);
      json(res, status, { error: (e as Error).message });
    }
  }

  const keepAlive = setInterval(() => {
    for (const c of clients) c.write(": ping\n\n");
  }, 25_000);
  keepAlive.unref();

  return {
    server,
    idle: async () => {
      while (runs.size) await Promise.all([...runs]);
    },
    close: async () => {
      clearInterval(keepAlive);
      if (timer) clearTimeout(timer);
      for (const w of watchers.values()) w.close();
      for (const c of clients) c.end();
      cancelAll();
      while (runs.size) await Promise.all([...runs]);
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    });
  });
}
