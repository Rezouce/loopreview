import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "../src/core/model.ts";
import { Projects } from "../src/core/projects.ts";
import { ReviewError, Reviews } from "../src/core/reviews.ts";
import { Share } from "../src/core/share.ts";
import { contentKey } from "../src/core/sync.ts";
import { createServer, listen } from "../src/server/server.ts";
import { lines, lr, makeRepo, type Repo } from "./helpers.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const NOTIFY = "url:http://127.0.0.1:9/secret-hook";
const humanB: Actor = { name: "Human B", agent: false };

let bare: string;
let a: Repo;
let b: Repo;
let scratch: string;

const gitIn = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });

/** A working clone of the bare repository, configured like makeRepo. */
function clone(): Repo {
  const dir = mkdtempSync(join(tmpdir(), "lr-clone-"));
  gitIn(dir, "clone", "-q", bare, ".");
  for (const [k, v] of [
    ["user.name", "Human B"],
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
  if (res.code !== 0) throw new Error(`lr ${argv.join(" ")}: ${res.err}`);
  return res;
};

let n = 0;
const file = (data: unknown) => {
  const path = join(scratch, `p${++n}.json`);
  writeFileSync(path, JSON.stringify(data));
  return path;
};

/** Creates the review of the current branch of `repo`: owner key, id and uid. */
async function create(repo: Repo, payload: Record<string, unknown> = {}) {
  const manifest = { version: 1, review: "code", summary: "Export CSV" };
  return (await ok(repo.dir, "publish", "--file", file({ title: "Export CSV", manifest, ...payload }), "--notify", NOTIFY, "--json")).json() as {
    key: string;
    id: number;
    uid: string;
  };
}

/** Review on A: manifest with media, a reviewer thread, the owner's reply. */
async function reviewOnA() {
  writeFileSync(join(scratch, "csv.png"), PNG);
  const manifest = { version: 1, review: "code", summary: "Export CSV", media: [{ id: "csv", title: "Screen", after: "csv.png" }] };
  const owner = await create(a, { manifest });
  const reviewer = (await ok(a.dir, "start-reviewing", owner.uid, "--notify", "owner", "--json")).json().you.key as string;
  await ok(a.dir, "publish", "--key", reviewer, "--file", file({ publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping" }] }));
  await ok(a.dir, "publish", "--key", owner.key, "--file", file({ replies: [{ thread: "T1", action: "fixed", body: "Escaped" }] }));
  return { ...owner, reviewer };
}

const reviewsOf = (repo: Repo) => new Reviews(repo.dir);
const share = (repo: Repo) => new Share(reviewsOf(repo));
const only = (repo: Repo) => {
  const list = reviewsOf(repo).list();
  expect(list).toHaveLength(1);
  return list[0]!;
};
const bareRef = (uid: string) => gitIn(bare, "rev-parse", "--verify", "--quiet", `refs/loopreview/${uid}`).trim();

describe("sharing between two clones", () => {
  it("shares threads, rounds, manifest, media and participants, never keys or contacts", async () => {
    const { id, key, reviewer } = await reviewOnA();
    // A human draft stays on A.
    reviewsOf(a).addThread(id, { name: "Human Test", agent: false }, { path: "src/csv.ts", start: 6, body: "Secret draft" });
    const headBefore = a.git("rev-parse", "HEAD");
    const pushed = share(a).push([id]);
    expect(pushed.remote).toBe("origin");
    expect(pushed.results[0]).toMatchObject({ written: true, pushed: true, merged: false });
    expect(a.git("status", "--porcelain")).toBe("");
    expect(a.git("rev-parse", "HEAD")).toBe(headBefore);

    const uid = only(a).uid;
    const tree = gitIn(bare, "ls-tree", "-r", "--name-only", `refs/loopreview/${uid}`).split("\n").filter(Boolean);
    expect(tree).toContain("review.json");
    expect(tree.filter((p) => p.startsWith("threads/"))).toHaveLength(1);
    expect(tree.filter((p) => p.startsWith("rounds/"))).toHaveLength(3);
    expect(tree.filter((p) => p.startsWith("manifests/"))).toHaveLength(1);
    expect(tree.filter((p) => p.startsWith("media/"))).toHaveLength(1);
    const json = tree.filter((p) => p.endsWith(".json")).map((p) => gitIn(bare, "show", `refs/loopreview/${uid}:${p}`)).join("\n");
    expect(json).toContain("No escaping");
    expect(json).not.toContain("Secret draft");
    const meta = JSON.parse(gitIn(bare, "show", `refs/loopreview/${uid}:review.json`));
    expect(meta.participants.map((p: { role: string; name: string }) => [p.role, p.name])).toEqual([["owner", "owner"], ["reviewer", "reviewer 1"]]);
    // Keys (and their secret) and contacts stay in local.json.
    for (const k of [key, reviewer]) expect(json).not.toContain(k.split(".")[2]);
    expect(json).not.toContain("secret-hook");
  }, 30_000);

  it("imports the review on the other clone, identical, without the keys", async () => {
    const { key } = await reviewOnA();
    share(a).push(reviewsOf(a).list().map((r) => r.id));
    const pulled = share(b).pull();
    expect(pulled).toMatchObject({ remote: "origin", updated: [], unchanged: 0, errors: [] });
    expect(pulled.imported).toHaveLength(1);
    const ra = only(a);
    const rb = only(b);
    expect(rb.uid).toBe(ra.uid);
    expect(contentKey(rb)).toBe(contentKey(ra));
    expect(rb.participants).toEqual(ra.participants);
    expect(rb.threads.map((t) => [t.id, t.status, t.comments.map((c) => c.body)])).toEqual([[1, "fixed", ["No escaping", "Escaped"]]]);
    expect(rb.threads[0]!.author.pid).toBe(ra.participants[1]!.pid);
    expect(rb.rounds).toHaveLength(3);
    expect(rb.manifests).toHaveLength(1);
    const media = readdirSync(reviewsOf(b).store.mediaDir(rb.id));
    expect(media).toHaveLength(1);
    expect(readFileSync(join(reviewsOf(b).store.mediaDir(rb.id), media[0]!))).toEqual(PNG);
    expect(reviewsOf(b).summary(rb)).toMatchObject({ round: 2, owner: { name: "owner" }, reviewers: [{ name: "reviewer 1" }] });
    // The owner's key is worthless on B.
    expect((await lr(b.dir, "resume", "--key", key)).err).toContain("Unknown key here: it was created on another machine or in another repository (run lr from inside the repository of the review).");
    // B joins the review by its uid (or a prefix).
    expect((await ok(b.dir, "start-reviewing", rb.uid.slice(0, 5), "--notify", "owner", "--json")).json().you.name).toBe("reviewer 2");
    expect(share(b).push([rb.id]).results[0]).toMatchObject({ written: true, pushed: true });
    // A second pull on A fetches B's reviewer.
    expect(share(a).pull().updated).toHaveLength(1);
    expect(only(a).participants.map((p) => p.name)).toEqual(["owner", "reviewer 1", "reviewer 2"]);
  }, 30_000);

  it("merges concurrent changes and converges", async () => {
    const { id, reviewer } = await reviewOnA();
    share(a).push([id]);
    share(b).pull();
    const bid = only(b).id;
    // A: the reviewer opens a thread and stops. B: the human resolves T1 and changes the title.
    await ok(a.dir, "publish", "--key", reviewer, "--file", file({
      publication: 2,
      verdict: "comment",
      comments: [{ path: "src/csv.ts", line: 7, kind: "suggest", body: "Variable name" }],
      replies: [{ thread: "T1", body: "Looking into it." }],
    }));
    await ok(a.dir, "stop-reviewing", "--key", reviewer);
    reviewsOf(b).reply(bid, 1, humanB, { action: "resolve", body: "OK" });
    reviewsOf(b).submit(bid, humanB);
    reviewsOf(b).update(bid, { title: "Escaped CSV export" });

    expect(share(a).push([id]).results[0]).toMatchObject({ pushed: true, merged: false });
    const second = share(b).push([bid]).results[0];
    expect(second).toMatchObject({ pushed: true, merged: true });
    const uid = only(b).uid;
    // Merge commit: two parents.
    expect(gitIn(bare, "rev-list", "--parents", "-n", "1", `refs/loopreview/${uid}`).trim().split(" ")).toHaveLength(3);

    expect(share(a).pull().updated).toHaveLength(1);
    const ra = only(a);
    const rb = only(b);
    expect(contentKey(ra)).toBe(contentKey(rb));
    expect(ra.title).toBe("Escaped CSV export");
    expect(ra.threads.find((t) => t.id === 1)!.status).toBe("resolved");
    expect(ra.rounds).toHaveLength(5);
    // The reviewer's stop reached B.
    expect(rb.participants[1]!.stopped).toMatchObject({ reason: "stopped" });
    // A is up to date: no empty commit, nothing to push.
    const ref = bareRef(uid);
    expect(share(a).push([id]).results[0]).toMatchObject({ written: false, pushed: false });
    expect(share(b).push([bid]).results[0]).toMatchObject({ written: false, pushed: false });
    expect(bareRef(uid)).toBe(ref);
  }, 60_000);

  it("lr sync pushes every review, stays local without a remote and rejects an unknown remote", async () => {
    await reviewOnA();
    a.git("checkout", "-q", "-b", "feat2", "main");
    a.write("b.ts", "x\n");
    a.commit("feat2");
    await create(a);
    const all = (await ok(a.dir, "sync", "--json")).json();
    expect(all.remote).toBe("origin");
    expect(all.pushed.results.map((x: { written: boolean; pushed: boolean }) => [x.written, x.pushed])).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(gitIn(bare, "for-each-ref", "refs/loopreview").trim().split("\n")).toHaveLength(2);
    expect((await ok(b.dir, "sync")).out).toContain("Fetched from origin: 2 reviews imported (#1, #2)");
    expect((await lr(a.dir, "sync", "--remote", "nope")).err).toContain("Unknown remote: nope");
    a.git("remote", "remove", "origin");
    const text = await ok(a.dir, "sync");
    expect(text.out).toContain("No origin remote");
    expect(text.out).toContain("snapshot unchanged");
  }, 30_000);

  it("pushes the other reviews when the remote snapshot of one is unreadable", async () => {
    await reviewOnA();
    a.git("checkout", "-q", "-b", "feat2", "main");
    a.write("b.ts", "x\n");
    a.commit("feat2");
    await create(a);
    const [first, second] = reviewsOf(a).list().sort((x, y) => x.id - y.id);
    // Remote snapshot of the first review, written by an unknown version: unreadable here.
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: bare, input: "{}", encoding: "utf8" }).trim();
    const tree = execFileSync("git", ["mktree"], { cwd: bare, input: `100644 blob ${blob}\treview.json\n`, encoding: "utf8" }).trim();
    const commit = execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.invalid", "commit-tree", tree, "-m", "future"], { cwd: bare, encoding: "utf8" }).trim();
    gitIn(bare, "update-ref", `refs/loopreview/${first!.uid}`, commit);
    const res = await lr(a.dir, "sync");
    expect(res.code).toBe(1);
    expect(res.err).toContain(`#${first!.id} not pushed`);
    expect(res.out).toContain(`#${second!.id} (${second!.uid}): pushed to origin`);
    expect(gitIn(bare, "for-each-ref", `refs/loopreview/${second!.uid}`).trim()).not.toBe("");
  }, 30_000);
});

describe("review-branch link", () => {
  const listed = (repo: Repo) => reviewsOf(repo).summaries();

  it("does not relink a review whose base is gone (merged stacked PRs)", async () => {
    await reviewOnA();
    a.git("checkout", "-q", "-b", "feat-b", "feat");
    a.write("c.ts", "y\n");
    a.commit("feat-b");
    const second = (await create(a, { base: "feat" })).id;
    a.git("checkout", "-q", "feat");
    a.git("merge", "-q", "--no-ff", "-m", "merge feat-b", "feat-b");
    a.git("checkout", "-q", "main");
    a.git("merge", "-q", "--no-ff", "-m", "merge feat", "feat");
    a.git("branch", "-D", "feat", "feat-b");
    expect(listed(a).find((x) => x.id === second)).toMatchObject({ head: "feat-b", branchMissing: true });
    expect(reviewsOf(a).get(second).revisions).toHaveLength(1);
  }, 30_000);

  it("does not link a review to a branch already tracked by another open review (stacked PRs)", async () => {
    const { id } = await reviewOnA();
    a.git("checkout", "-q", "-b", "feat-b", "feat");
    a.write("c.ts", "y\n");
    a.commit("feat-b");
    await create(a);
    a.git("branch", "-D", "feat");
    expect(listed(a).find((x) => x.id === id)).toMatchObject({ head: "feat", branchMissing: true });
  }, 30_000);

  it("does not link a merged review to the next branch created from the base", async () => {
    const { id } = await reviewOnA();
    a.git("checkout", "-q", "main");
    a.git("merge", "-q", "--no-ff", "-m", "merge feat", "feat");
    a.git("branch", "-D", "feat");
    a.git("checkout", "-q", "-b", "feat-b");
    a.write("c.ts", "y\n");
    a.commit("feat-b");
    expect(listed(a).find((x) => x.id === id)).toMatchObject({ head: "feat", branchMissing: true });
    expect(reviewsOf(a).get(id).revisions).toHaveLength(1);
    const created = await create(a);
    expect(created.id).not.toBe(id);
  }, 30_000);

  it("follows a renamed branch, reports a branch not found and relinks with publish --branch", async () => {
    const { id, key } = await reviewOnA();
    a.git("branch", "-m", "feat", "feat-csv");
    expect(listed(a)[0]).toMatchObject({ head: "feat-csv", branchMissing: false });
    expect(only(a).head).toBe("feat-csv");
    // Two branches contain the last head: ambiguous.
    a.git("checkout", "-q", "main");
    a.git("branch", "-m", "feat-csv", "feat-x");
    a.git("branch", "feat-y", "feat-x");
    expect(listed(a)[0]).toMatchObject({ head: "feat-csv", branchMissing: true });
    expect((await lr(a.dir, "publish", "--key", key, "--file", file({}))).err).toContain("The review tracks feat-csv, you are on main: run again with --branch main to link it.");
    expect((await lr(a.dir, "publish", "--key", key, "--file", file({}), "--branch", "feat-y")).err).toContain("--branch feat-y: you are on main");
    expect((await lr(a.dir, "publish", "--key", key, "--file", file({}), "--branch", "main")).err).toContain("--branch main is the review's base");
    a.git("checkout", "-q", "feat-y");
    const linked = await ok(a.dir, "publish", "--key", key, "--file", file({}), "--branch", "feat-y");
    expect(linked.out).toContain("review attached to feat-y");
    expect(listed(a)[0]).toMatchObject({ head: "feat-y", branchMissing: false, revision: 1 });
    // A commit on the linked branch creates a revision.
    a.write("src/csv.ts", lines(21));
    a.commit("more");
    expect(reviewsOf(a).get(id).revisions).toHaveLength(2);
    // The shared name stays the one from creation.
    expect(only(a).shared).toEqual({ head: "feat", base: "main" });
  }, 30_000);

  it("creates no revision when the local branch is behind an imported revision", async () => {
    const { id, key } = await reviewOnA();
    a.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    a.commit("fix");
    await ok(a.dir, "publish", "--key", key, "--file", file({}));
    expect(reviewsOf(a).get(id).revisions).toHaveLength(2);
    share(a).push([id]);
    a.git("push", "-q", "origin", "feat");
    // B has not updated its feat branch: its head is the old revision.
    share(b).pull();
    const rb = reviewsOf(b);
    expect(rb.get(only(b).id).revisions).toHaveLength(2);
    // Commits present (fetch done) but branch behind: still nothing new.
    b.git("fetch", "-q", "origin");
    expect(rb.get(only(b).id).revisions).toHaveLength(2);
    expect(rb.view(only(b).id, humanB).files).toHaveLength(1);
  }, 30_000);

  it("shows an imported review without its commits: 409 for the view, the list works", async () => {
    a.git("checkout", "-q", "-b", "secret", "main");
    a.write("src/secret.ts", "export const s = 1\n");
    a.commit("secret");
    const { id } = await create(a);
    share(a).push([id]);
    share(b).pull();
    const rb = only(b);
    expect(listed(b)[0]).toMatchObject({ uid: rb.uid, branchMissing: true });
    expect(reviewsOf(b).missingCommits(rb)).toBe("This review's commits are missing: git fetch origin secret");
    let err: unknown;
    try {
      reviewsOf(b).view(rb.id, humanB);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ReviewError);
    expect((err as ReviewError).status).toBe(409);
    expect((err as ReviewError).message).toBe("This review's commits are missing: git fetch origin secret");
    // A reviewer's context reports it too.
    expect((await ok(b.dir, "start-reviewing", rb.uid, "--notify", "owner")).out).toContain("This review's commits are missing");

    // Same through the API; the project list stays available.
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
      // Once the branch is pushed by A and fetched by B, the view opens.
      a.git("push", "-q", "origin", "secret");
      b.git("fetch", "-q", "origin", "secret:secret");
      expect((await fetch(`${base}/reviews/${rb.id}`)).status).toBe(200);
    } finally {
      await local.close();
      rmSync(config, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("ids", () => {
  it("gives old reviews a stable uid and accepts a uid or a prefix", async () => {
    const { id } = await reviewOnA();
    const reviews = reviewsOf(a);
    const f = join(reviews.store.reviewsDir, `${id}.json`);
    // Review saved before sharing and participants existed: no uid, no participants.
    const old = JSON.parse(readFileSync(f, "utf8"));
    delete old.uid;
    delete old.shared;
    delete old.participants;
    for (const t of old.threads) {
      delete t.uid;
      for (const c of t.comments) delete c.uid;
    }
    for (const x of old.rounds) delete x.uid;
    for (const m of old.manifests) delete m.uid;
    writeFileSync(f, JSON.stringify(old));
    const first = reviews.get(id);
    expect(first.uid).toMatch(/^[a-z2-7]{10}$/);
    expect(first.participants).toEqual([]);
    expect(reviews.get(id).uid).toBe(first.uid);
    expect(JSON.parse(readFileSync(f, "utf8")).threads[0].comments[0].uid).toBe(first.threads[0]!.comments[0]!.uid);
    expect(reviews.summary(first)).toMatchObject({ owner: null, reviewers: [] });

    expect(reviews.resolveId(first.uid.slice(0, 4))).toBe(id);
    expect(reviews.resolveId(`#${id}`)).toBe(id);
    expect((await lr(a.dir, "start-reviewing", "abc", "--notify", "owner")).code).toBe(2);
    expect((await lr(a.dir, "start-reviewing", "zzzzzz", "--notify", "owner")).err).toContain("Review not found: zzzzzz");

    // Prefix shared by two reviews: ambiguous.
    a.git("checkout", "-q", "-b", "feat2", "main");
    a.write("b.ts", "x\n");
    a.commit("feat2");
    const id2 = (await create(a)).id;
    const f2 = join(reviews.store.reviewsDir, `${id2}.json`);
    const r2 = JSON.parse(readFileSync(f2, "utf8"));
    r2.uid = first.uid.slice(0, 5) + "zzzzz";
    writeFileSync(f2, JSON.stringify(r2));
    expect((await lr(a.dir, "start-reviewing", first.uid.slice(0, 5), "--notify", "owner")).err).toContain("Ambiguous uid prefix");
  }, 30_000);
});

describe("Sync from the web UI", () => {
  it("pulls then pushes every review", async () => {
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
      // Git error: sent back as is for the toast.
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
