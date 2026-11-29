import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browse, Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { occupant, stopServer } from "../src/server/claim.ts";
import { createServer, listen, type LocalServer } from "../src/server/server.ts";
import { lines, makeRepo, repoFixture, type Repo } from "./helpers.ts";

let repo: Repo;
let local: LocalServer;
let base: string;
let reviews: Reviews;
let projects: Projects;
let configDir: string;
let pid: string;
let P: string;

const featRepo = repoFixture((r) => {
  r.write("a.ts", lines(10));
  r.commit("init");
  r.git("checkout", "-q", "-b", "feat");
  r.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
  r.commit("feat");
});

beforeEach(async () => {
  repo = featRepo();
  reviews = new Reviews(repo.dir);
  configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
  projects = new Projects(configDir);
  pid = projects.add(repo.dir).project.id;
  P = `/api/p/${pid}`;
  local = createServer({ projects, webDir: null, pollMs: 0 });
  const port = await listen(local.server, 0);
  base = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await local.close();
  repo.cleanup();
  rmSync(configDir, { recursive: true, force: true });
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-loopreview": "1" }) =>
  fetch(base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });

describe("reviews API", () => {
  it("creates a review, comments, previews and submits", async () => {
    const created = await (await call("POST", `${P}/reviews`, { base: "main", head: "feat" })).json();
    expect(created).toEqual({ id: 1, existing: false });

    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.files[0]).toMatchObject({ path: "a.ts", additions: 1, deletions: 1, lineCount: 10 });
    expect(view.me.name).toBe("Human Test");

    const t = await (await call("POST", `${P}/reviews/1/threads`, { path: "a.ts", start: 3, kind: "question", body: "Why?" })).json();
    expect(t.id).toBe(1);
    const prev = await (await call("POST", `${P}/reviews/1/preview`, { verdict: "comment" })).json();
    expect(prev.markdown).toContain("Why?");

    const round = await (await call("POST", `${P}/reviews/1/submit`, { verdict: "comment" })).json();
    expect(round.threadIds).toEqual([1]);
    const fb = await (await call("GET", `${P}/reviews/1/rounds/${round.id}/feedback`)).json();
    expect(fb.markdown).toContain("Question");

    const file = await (await call("GET", `${P}/reviews/1/file?path=a.ts&side=old`)).json();
    expect(file.lines[2]).toBe("line 3");
  });

  it("rejects writes without the header and unknown hosts", async () => {
    const r = await call("POST", `${P}/reviews`, { base: "main", head: "feat" }, {});
    expect(r.status).toBe(403);
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(base);
      http
        .get({ hostname: u.hostname, port: u.port, path: "/api/projects", headers: { host: "evil.example" } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
        .on("error", reject);
    });
    expect(status).toBe(403);
  });

  it("returns readable errors", async () => {
    const r = await call("GET", `${P}/reviews/42`);
    expect(r.status).toBe(404);
    expect((await r.json()).error).toContain("#42");
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const bad = await call("POST", `${P}/reviews/1/threads`, { path: "a.ts", start: 50, body: "x" });
    expect(bad.status).toBe(400);
    expect((await call("GET", "/api/p/0123456789/reviews")).status).toBe(404);
  });

  it("notifies open pages when an agent writes", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const ctrl = new AbortController();
    const res = await fetch(base + "/api/events", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    reviews.addThread(1, { name: "claude", agent: true }, { path: "a.ts", start: 1, body: "via CLI" });
    let text = "";
    const deadline = Date.now() + 3000;
    while (!text.includes("event: change") && Date.now() < deadline) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(text).toContain(`"project":"${pid}"`);
    expect(text).toContain('"id":1');
  });
  it("reports a write from the UI only once, with the origin tab, and a write from elsewhere without one", async () => {
    const watched: ((file: string) => void)[] = [];
    const fake = createServer({ projects, webDir: null, pollMs: 0, watch: (_dir, onFile) => (watched.push(onFile), { close: () => {} }) });
    const at = `http://127.0.0.1:${await listen(fake.server, 0)}`;
    try {
      const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(at + path, { method: "POST", headers: { "content-type": "application/json", "x-loopreview": "1", ...headers }, body: JSON.stringify(body) });
      await post(`${P}/reviews`, { base: "main", head: "feat" });
      const ctrl = new AbortController();
      const reader = (await fetch(at + "/api/events", { signal: ctrl.signal })).body!.getReader();
      await reader.read();
      let n = 0;
      const until = async () => {
        const mark = `mark${n++}`;
        fake.flushChanges();
        fake.notify(mark, null);
        let text = "";
        while (!text.includes(`"project":"${mark}"`)) text += new TextDecoder().decode((await reader.read()).value);
        return text.split("event: change").slice(1, -1);
      };
      await post(`${P}/reviews/1/threads`, { path: "a.ts", start: 1, body: "from the page" }, { "x-loopreview-client": "tab1" });
      for (const w of watched) w("1.json");
      expect(await until()).toEqual([`
data: {"project":"${pid}","id":1,"origin":"tab1"}

`]);
      reviews.addThread(1, { name: "claude", agent: true }, { path: "a.ts", start: 2, body: "via CLI" });
      for (const w of watched) w("1.json");
      expect(await until()).toEqual([`
data: {"project":"${pid}","id":1,"origin":null}

`]);
      reviews.addThread(1, { name: "claude", agent: true }, { path: "a.ts", start: 3, body: "via CLI, just before the page" });
      for (const w of watched) w("1.json");
      await post(`${P}/reviews/1/threads`, { path: "a.ts", start: 4, body: "from the page" }, { "x-loopreview-client": "tab1" });
      for (const w of watched) w("1.json");
      expect(await until()).toEqual([
        `
data: {"project":"${pid}","id":1,"origin":"tab1"}

`,
        `
data: {"project":"${pid}","id":1,"origin":null}

`,
      ]);
      ctrl.abort();
    } finally {
      await fake.close();
    }
  });

  it("reports no change for a preview, which writes nothing", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const ctrl = new AbortController();
    const res = await fetch(base + "/api/events", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    await call("POST", `${P}/reviews/1/preview`, { verdict: "comment" });
    await call("POST", "/api/projects", { path: repo.dir });
    let text = "";
    const deadline = Date.now() + 3000;
    while (!text.includes("event: change") && Date.now() < deadline) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(text).toContain('data: {"project":null,"id":null,"origin":null}');
    expect(text).not.toContain('"id":1');
  });

  it("creates a thread on the whole review, without a manifest, filed under General", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const t = await call("POST", `${P}/reviews/1/threads`, { target: { type: "review" }, kind: "fix", body: "The page freezes when scrolling." });
    expect(t.status).toBe(200);
    expect(await t.json()).toMatchObject({ id: 1, path: "", start: 0, end: 0, target: { type: "review" }, kind: "fix", draft: true });
    expect((await call("POST", `${P}/reviews/1/threads`, { target: { type: "review" }, body: "x", suggestion: "y" })).status).toBe(400);
    const prev = await (await call("POST", `${P}/reviews/1/preview`, { verdict: "changes" })).json();
    expect(prev.markdown).toContain("## General\n\n### T1 · Whole review · To fix (blocking)\nThe page freezes when scrolling.");
    await call("POST", `${P}/reviews/1/submit`, { verdict: "changes" });
    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.threads[0]).toMatchObject({ target: { type: "review" }, status: "open", pos: { missing: false } });
    expect(view.summary.blocking).toBe(1);
  });

  it("opens a review on behalf of the agent that wrote the branch", async () => {
    const created = await (await call("POST", `${P}/reviews`, { base: "main", head: "feat", author: { name: "codex", agent: true } })).json();
    const view = await (await call("GET", `${P}/reviews/${created.id}`)).json();
    expect(view.review.author).toEqual({ name: "codex", agent: true });
    expect(view.me.name).toBe("Human Test");
    const bad = await call("POST", `${P}/reviews`, { base: "main", head: "feat", author: { name: " " } });
    expect(bad.status).toBe(400);
  });
});

describe("manifest API", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
  let shots: string;
  let mediaId: string;

  beforeEach(async () => {
    shots = mkdtempSync(join(tmpdir(), "lr-shots-"));
    writeFileSync(join(shots, "a.png"), PNG);
    await call("POST", `${P}/reviews`, { base: "main", head: "feat", author: { name: "codex", agent: true } });
    const { version } = reviews.describe(1, { name: "codex", agent: true }, {
      version: 1,
      review: "code",
      summary: "Changes line 3.",
      media: [{ id: "shot", title: "Screenshot", after: "a.png" }],
      components: [{ id: "core", name: "Core", status: "modified", files: ["*.ts"] }],
      symbols: [{ path: "a.ts", name: "three", line: 3 }],
    }, shots);
    mediaId = version.data.media![0]!.after!;
  });
  afterEach(() => rmSync(shots, { recursive: true, force: true }));

  it("returns the manifest in the view", async () => {
    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.manifest).toMatchObject({
      current: { n: 1, revision: 1, author: { name: "codex" }, data: { summary: "Changes line 3." } },
      versions: 1,
      behind: 0,
      newFiles: [],
      changedComponents: [],
      symbols: [{ path: "a.ts", start: 3, end: 3, outdated: false, tests: [] }],
    });
    expect(view.review.manifests).toBeUndefined();
    expect(view.summary.architecture).toEqual({ state: "none", by: [] });
  });

  it("serves media with their type, nosniff and range requests", async () => {
    const res = await call("GET", `${P}/reviews/1/media/${mediaId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);

    const part = await call("GET", `${P}/reviews/1/media/${mediaId}`, undefined, { range: "bytes=8-11" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 8-11/${PNG.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(PNG.subarray(8, 12));
  });

  it("deletes the day-old media nothing refers to when it opens a project", async () => {
    await local.close();
    const dir = reviews.store.mediaDir(1);
    const old = new Date(Date.now() - 2 * 24 * 3600_000);
    writeFileSync(join(dir, "0123456789ab.png"), PNG);
    utimesSync(join(dir, "0123456789ab.png"), old, old);
    utimesSync(join(dir, mediaId), old, old);
    local = createServer({ projects, webDir: null, pollMs: 0 });
    base = `http://127.0.0.1:${await listen(local.server, 0)}`;
    expect((await call("GET", `${P}/reviews/1`)).status).toBe(200);
    expect(existsSync(join(dir, "0123456789ab.png"))).toBe(false);
    expect(existsSync(join(dir, mediaId))).toBe(true);
  });

  it("uploads a pasted image and serves it back", async () => {
    const up = (body: Buffer, headers: Record<string, string> = { "x-loopreview": "1" }) =>
      fetch(`${base}${P}/reviews/1/images`, { method: "POST", headers: { "content-type": "application/octet-stream", ...headers }, body: new Uint8Array(body) });
    const res = await up(PNG);
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(id).toMatch(/^[0-9a-f]{12}\.png$/);
    const got = await call("GET", `${P}/reviews/1/media/${id}`);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(PNG);
    expect((await up(Buffer.from("not an image"))).status).toBe(400);
    expect((await up(PNG, {})).status).toBe(403);
    expect((await up(Buffer.alloc(10 * 1024 * 1024 + 2))).status).toBe(413);
  });

  it("rejects malformed or unknown media ids", async () => {
    for (const bad of ["..%2F..%2Freviews%2F1.json", "a.png", `${mediaId}.svg`, mediaId.replace(".png", ".svg"), "ABCDEF012345.png"]) {
      const r = await call("GET", `${P}/reviews/1/media/${bad}`);
      expect(r.status, bad).toBe(400);
      expect(r.headers.get("content-type")).toContain("application/json");
    }
    expect((await call("GET", `${P}/reviews/1/media/000000000000.png`)).status).toBe(404);
    expect((await call("GET", `${P}/reviews/9/media/${mediaId}`)).status).toBe(404);
    expect((await call("GET", `${P}/reviews/1/media/../../../a.ts`)).status).toBe(404);
  });

  it("creates a targeted thread and submits an architecture review", async () => {
    const t = await call("POST", `${P}/reviews/1/threads`, { target: { type: "component", id: "core" }, kind: "question", body: "Why here?" });
    expect(t.status).toBe(200);
    expect(await t.json()).toMatchObject({ id: 1, path: "", start: 0, target: { type: "component", id: "core" } });
    expect((await call("POST", `${P}/reviews/1/threads`, { target: { type: "component", id: "nope" }, body: "x" })).status).toBe(404);
    expect((await call("POST", `${P}/reviews/1/threads`, { target: { type: "file" }, body: "x" })).status).toBe(400);

    const prev = await (await call("POST", `${P}/reviews/1/preview`, { scope: "architecture" })).json();
    expect(prev.markdown).toContain("# Architecture review #1: feat\n");
    expect(prev.markdown).toContain('## Architecture\n\n### T1 · Component "Core" · Question');
    const round = await (await call("POST", `${P}/reviews/1/submit`, { verdict: "approve", scope: "architecture" })).json();
    expect(round).toMatchObject({ scope: "architecture", verdict: "approve" });
    const view = await (await call("GET", `${P}/reviews/1`)).json();
    expect(view.summary).toMatchObject({ architecture: { state: "approved", by: ["Human Test"] }, readyForPr: false });
    expect(view.threads[0].pos).toMatchObject({ missing: false });
    expect((await call("POST", `${P}/reviews/1/submit`, { scope: "x", body: "y" })).status).toBe(400);
  });
});

describe("projects API", () => {
  it("lists the projects with their counters", async () => {
    await call("POST", `${P}/reviews`, { base: "main", head: "feat" });
    const list = await (await call("GET", "/api/projects")).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: pid, missing: false, branch: "feat", open: 1, needsHuman: 0, ready: 0 });
  });

  it("adds a repository from a subfolder, without duplicates, and rejects the rest", async () => {
    const other = makeRepo();
    try {
      other.write("x.txt", "x\n");
      other.commit("init");
      mkdirSync(join(other.dir, "sub"));
      const added = await (await call("POST", "/api/projects", { path: join(other.dir, "sub") })).json();
      expect(added.existing).toBe(false);
      expect(added.project.name).toBe(other.dir.split(/[\\/]/).pop());
      const again = await (await call("POST", "/api/projects", { path: other.dir })).json();
      expect(again).toMatchObject({ existing: true, project: { id: added.project.id } });

      const notRepo = await call("POST", "/api/projects", { path: tmpdir() });
      expect(notRepo.status).toBe(400);
      expect((await notRepo.json()).error).toContain("is not a git repository.");
      expect((await call("POST", "/api/projects", { path: join(tmpdir(), "nope-lr-404") })).status).toBe(404);

      expect((await call("DELETE", `/api/projects/${added.project.id}`)).status).toBe(200);
      expect(await (await call("GET", "/api/projects")).json()).toHaveLength(1);
    } finally {
      other.cleanup();
    }
  });

  it("names a project registered from a worktree after its repository, without rewriting the list", async () => {
    repo.git("remote", "add", "origin", "https://github.com/someone/loopreview.git");
    const wt = join(mkdtempSync(join(tmpdir(), "lr-wt-")), "t3-8ff4d699");
    repo.git("worktree", "add", "-q", "-b", "wt-branch", wt);
    const old = { id: "0123456789", name: "t3-8ff4d699", path: wt, addedAt: "2026-01-01T00:00:00.000Z" };
    writeFileSync(projects.file, JSON.stringify({ projects: [old] }));
    const list = await (await call("GET", "/api/projects")).json();
    expect(list[0]).toMatchObject({ id: old.id, name: "loopreview", worktree: "t3-8ff4d699", path: wt, branch: "wt-branch" });
    expect(projects.list()).toEqual([old]);
    const me = await (await call("GET", `/api/p/${old.id}/me`)).json();
    expect(me.project).toMatchObject({ name: "loopreview", worktree: "t3-8ff4d699" });
    rmSync(wt, { recursive: true, force: true });
    expect((await (await call("GET", "/api/projects")).json())[0]).toMatchObject({ name: "t3-8ff4d699", worktree: null, missing: true });
  });

  it("browses folders and spots repositories", async () => {
    const root = mkdtempSync(join(tmpdir(), "lr-browse-"));
    expect(basename(tmpdir())).toMatch(/^lr-tests-/);
    try {
      for (const d of ["b-plain", "a-plain", "z-repo/.git", ".cache", "node_modules"]) mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, "file.txt"), "x");
      const listing = await (await call("GET", `/api/fs?path=${encodeURIComponent(root)}`)).json();
      expect(listing.dirs.map((d: { name: string; repo: boolean }) => [d.name, d.repo])).toEqual([
        ["z-repo", true],
        ["a-plain", false],
        ["b-plain", false],
      ]);
      expect(listing.hidden).toBe(0);
      expect(listing.repo).toBe(false);
      expect(listing.parent).toBeTruthy();
      expect(listing.roots.length).toBeGreaterThan(0);
      const inside = await (await call("GET", `/api/fs?path=${encodeURIComponent(repo.dir)}`)).json();
      expect(inside.repo).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sorts before truncating a big folder, and says how many folders are missing", () => {
    const root = mkdtempSync(join(tmpdir(), "lr-browse-"));
    try {
      for (const d of ["a", "b", "c", "d", "zz-repo/.git"]) mkdirSync(join(root, d), { recursive: true });
      const listing = browse(root, 3);
      expect(listing.dirs.map((d) => d.name)).toEqual(["zz-repo", "a", "b"]);
      expect(listing.hidden).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("server identity and takeover", () => {
  const portOf = (b: string) => Number(new URL(b).port);

  it("tells who it is, and stops on request only when it can", async () => {
    const info = await (await call("GET", "/api/server")).json();
    expect(info).toEqual({ app: "loopreview", version: "unknown", build: "unknown", pid: process.pid });
    expect((await call("POST", "/api/server/stop")).status).toBe(409);
    expect(await occupant(portOf(base))).toEqual({ kind: "loopreview", info });
  });

  it("is stopped by a later lr serve, which then finds the port free", async () => {
    await local.close();
    let stopped = false;
    local = createServer({ projects, webDir: null, pollMs: 0, identity: { version: "1.2.3", build: "abc" }, onStop: () => ((stopped = true), void local.close()) });
    base = `http://127.0.0.1:${await listen(local.server, 0)}`;
    const found = await occupant(portOf(base));
    expect(found).toMatchObject({ kind: "loopreview", info: { version: "1.2.3", build: "abc" } });
    expect((await call("POST", "/api/server/stop", undefined, {})).status).toBe(403);
    expect(await stopServer(portOf(base))).toBe(true);
    expect(stopped).toBe(true);
    expect(await occupant(portOf(base))).toEqual({ kind: "free" });
  });

  it("recognises servers from before /api/server, and other programs", async () => {
    const fake = (handler: http.RequestListener) => {
      const s = http.createServer(handler);
      return listen(s, 0).then((port) => ({ port, close: () => new Promise((r) => s.close(r)) }));
    };
    const json = (rs: http.ServerResponse, status: number, body: unknown) => {
      rs.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      rs.end(JSON.stringify(body));
    };
    const legacy = await fake((_rq, rs) => json(rs, 404, { error: "Unknown route." }));
    const other = await fake((_rq, rs) => rs.end("hello"));
    const otherJson = await fake((_rq, rs) => json(rs, 404, { message: "nope" }));
    try {
      expect(await occupant(legacy.port)).toEqual({ kind: "legacy" });
      expect(await occupant(other.port)).toEqual({ kind: "foreign" });
      expect(await occupant(otherJson.port)).toEqual({ kind: "foreign" });
    } finally {
      await Promise.all([legacy.close(), other.close(), otherJson.close()]);
    }
  });
});
