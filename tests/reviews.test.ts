import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "../src/core/model.ts";
import { ManifestError, ReviewError, Reviews, summarize } from "../src/core/reviews.ts";
import { referencedMedia } from "../src/core/media.ts";
import { lines, repoFixture, type Repo } from "./helpers.ts";

const codex: Actor = { name: "codex", agent: true };
const claude: Actor = { name: "claude", agent: true };
const human: Actor = { name: "Human Test", agent: false };

let repo: Repo;
let reviews: Reviews;

const appRepo = repoFixture((r) => {
  r.write("src/app.ts", lines(30));
  r.commit("init");
  r.git("checkout", "-q", "-b", "feat");
  r.write("src/app.ts", lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
  r.write("src/new.ts", "export const x = 1\n");
  r.commit("feat: change");
});

beforeEach(() => {
  repo = appRepo();
  reviews = new Reviews(repo.dir);
});
afterEach(() => repo.cleanup());

describe("Reviews", () => {
  it("finds the repository root and keeps one storage for every worktree, or tells it is not a repository", () => {
    const wt = join(mkdtempSync(join(tmpdir(), "lr-wt-")), "wt");
    repo.git("worktree", "add", "-q", wt, "main");
    mkdirSync(join(wt, "sub"));
    const there = new Reviews(join(wt, "sub"));
    expect(realpathSync(there.root)).toBe(realpathSync(wt));
    expect(realpathSync(there.store.dir)).toBe(realpathSync(reviews.store.dir));
    expect(realpathSync(reviews.store.dir)).toBe(realpathSync(join(repo.dir, ".git", "loopreview")));
    const outside = mkdtempSync(join(tmpdir(), "lr-none-"));
    expect(() => new Reviews(outside)).toThrow("This folder is not in a git repository.");
  });

  it("opens a review, reuses the one already open and rejects a base equal to the head", () => {
    const { review, existing } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(existing).toBe(false);
    expect(review.title).toBe("feat: change");
    expect(review.revisions).toHaveLength(1);
    expect(review.manifests).toEqual([]);
    expect(reviews.open({ base: "main", head: "feat", author: codex }).existing).toBe(true);
    expect(() => reviews.open({ base: "feat", head: "feat", author: codex })).toThrow(ReviewError);
  });

  it("opens a review on a branch with no commit, with an empty diff", () => {
    repo.git("branch", "plan", "main");
    const { review } = reviews.open({ base: "main", head: "plan", author: codex });
    expect(review.title).toBe("plan");
    const v = reviews.view(review.id, codex);
    expect(v.files).toEqual([]);
    expect(v.commits).toEqual([]);
    expect(v.manifest).toBeNull();
    expect(v.summary.architecture).toEqual({ state: "none", by: [] });
  });

  it("reads reviews saved before the manifest existed", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const file = join(reviews.store.reviewsDir, `${review.id}.json`);
    const { manifests: _, ...old } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(old));
    expect(reviews.get(review.id).manifests).toEqual([]);
    expect(reviews.view(review.id, codex).manifest).toBeNull();
  });

  it("keeps drafts private until they are sent", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, end: 11, kind: "fix", body: "Why?" });
    expect(t.snippet.map((s) => s.text)).toEqual(["line 10 changed", "line 10b"]);
    expect(reviews.view(review.id, codex).threads).toHaveLength(0);
    expect(reviews.view(review.id, claude).drafts).toBe(1);
    const round = reviews.submit(review.id, claude);
    expect(round.verdict).toBe("changes");
    expect(round.role).toBe("reviewer");
    expect(reviews.view(review.id, codex).threads).toHaveLength(1);
    expect(() => reviews.submit(review.id, claude)).toThrow(/Nothing to send: no draft and no message/);
  });

  it("validates lines and paths", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 99, body: "x" })).toThrow(/Invalid lines 99-99: src\/app.ts has 31 lines/);
    expect(() => reviews.addThread(review.id, claude, { path: "nope.ts", start: 1, body: "x" })).toThrow(/nope.ts does not exist in feat/);
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, body: " " })).toThrow(/The comment is empty/);
  });

  it("creates a revision on each new commit and carries the threads over", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const a = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Stable line" });
    const b = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "Will change" });
    reviews.submit(review.id, claude);

    const content = "header\n" + lines(30).replace("line 10\n", "line 10 fixed\nline 10b\n");
    repo.write("src/app.ts", content);
    repo.commit("fix");

    const v = reviews.view(review.id, claude);
    expect(v.review.revisions).toHaveLength(2);
    const pa = v.threads.find((t) => t.id === a.id)!.pos;
    const pb = v.threads.find((t) => t.id === b.id)!.pos;
    expect(pa).toMatchObject({ start: 21, outdated: false, missing: false });
    expect(pb.outdated).toBe(true);
    expect(v.since).toEqual({ revision: 1, commits: 1 });
    const f = v.files.find((x) => x.path === "src/app.ts")!;
    expect(f.hasFresh).toBe(true);
    expect(f.fresh).toEqual([1, 11]);
    expect(v.files.find((x) => x.path === "src/new.ts")!.hasFresh).toBe(false);
  });

  it("goes through fixed, disputed and human decision", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 2 });
    const t1 = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, kind: "fix", body: "Bug" });
    const t2 = reviews.addThread(review.id, claude, { path: "src/new.ts", start: 1, kind: "fix", body: "Rename" });
    reviews.submit(review.id, claude, { verdict: "changes" });
    expect(summarize(reviews.get(review.id)).blocking).toBe(2);

    reviews.reply(review.id, t1.id, codex, { action: "fixed", body: "Fixed" });
    reviews.reply(review.id, t2.id, codex, { action: "dispute", body: "The name is imposed by the API" });
    expect(() => reviews.reply(review.id, t2.id, codex, { action: "dispute" })).toThrow(/Explain why you dispute it/);
    const answer = reviews.submit(review.id, codex);
    expect(answer.role).toBe("author");
    expect(answer.commentRefs).toHaveLength(2);

    let s = summarize(reviews.get(review.id));
    expect(s.counts).toMatchObject({ fixed: 1, disputed: 1 });
    expect(s.needsHuman).toBe("1 disputed thread to decide");

    reviews.reply(review.id, t1.id, claude, { action: "resolve" });
    reviews.submit(review.id, claude, { verdict: "approve" });
    s = summarize(reviews.get(review.id));
    expect(s).toMatchObject({ approvedBy: [], readyForPr: false });
    expect(s.notReady).toContain("no reviewer");
    reviews.reply(review.id, t2.id, human, { action: "resolve", body: "We keep the name." });
    reviews.submit(review.id, human, { verdict: "approve" });
    s = summarize(reviews.get(review.id));
    expect(s.approvedBy).toEqual(["Human Test"]);
    expect(s.readyForPr).toBe(true);
    expect(s.needsHuman).toBeNull();
    expect(() => reviews.submit(review.id, codex, { verdict: "approve", body: "x" })).toThrow(/You cannot approve your own review/);
  });

  it("sends a round with the real time, its replies in the order they were written", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, kind: "fix", body: "Bug" });
    reviews.submit(review.id, claude, { verdict: "changes" });
    reviews.reply(review.id, t.id, human, { action: "resolve", body: "Fine" });
    reviews.reply(review.id, t.id, human, { action: "reopen", body: "Not yet" });
    const before = new Date().toISOString();
    const round = reviews.submit(review.id, human);
    expect(round.at >= before && round.at <= new Date().toISOString()).toBe(true);
    const sent = reviews.get(review.id).threads[0]!;
    expect(sent.comments.slice(1).map((c) => [c.body, c.at])).toEqual([
      ["Fine", round.at],
      ["Not yet", round.at],
    ]);
    expect(sent.comments[1]!.uid < sent.comments[2]!.uid).toBe(true);
    expect(sent.status).toBe("open");
  });

  it("cancels the human approval after a new commit", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 1 });
    reviews.addThread(review.id, human, { path: "src/app.ts", start: 1, kind: "suggest", body: "ok" });
    reviews.submit(review.id, human, { verdict: "approve" });
    expect(summarize(reviews.get(review.id)).readyForPr).toBe(true);
    repo.write("src/new.ts", "export const y = 2\n");
    repo.commit("more");
    const s = summarize(reviews.get(review.id));
    expect(s.readyForPr).toBe(false);
    expect(s.approvedBy).toEqual([]);
  });

  it("forgets \"viewed\" when the file changes", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const f = reviews.view(review.id, human).files.find((x) => x.path === "src/new.ts")!;
    reviews.setViewed(review.id, human, f.path, f.newBlob);
    expect(reviews.view(review.id, human).files.find((x) => x.path === "src/new.ts")!.viewed).toBe(true);
    repo.write("src/new.ts", "export const x = 2\n");
    repo.commit("change new");
    expect(reviews.view(review.id, human).files.find((x) => x.path === "src/new.ts")!.viewed).toBe(false);
  });

  it("produces a Markdown message with snippet, suggestion and instructions", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    reviews.addThread(review.id, claude, { path: "src/new.ts", start: 1, kind: "suggest", body: "More explicit", suggestion: "export const answer = 1" });
    const md = reviews.preview(review.id, claude, "changes", "Two remarks.");
    expect(md).toContain("# Local review #1: feat: change");
    expect(md).toContain("## src/new.ts");
    expect(md).toContain("### T1 · L1 · Suggestion");
    expect(md).toContain("```ts\nexport const x = 1\n```");
    expect(md).toContain("export const answer = 1");
    expect(md).toContain("`lr publish --key <your key> --file reply.json` with `replies`");
  });

  it("handles concurrent writes without loss", async () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const other = new Reviews(repo.dir);
    for (let i = 1; i <= 10; i++) {
      (i % 2 ? reviews : other).addThread(review.id, claude, { path: "src/app.ts", start: i, body: `n${i}` });
    }
    expect(reviews.get(review.id).threads).toHaveLength(10);
    expect(new Set(reviews.get(review.id).threads.map((t) => t.id)).size).toBe(10);
  });

  it("anchors a comment on the displayed revision when a commit arrives while typing", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    repo.write("src/app.ts", lines(10, "head") + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
    repo.commit("more");
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "This line", revision: 1 });
    expect(t.revision).toBe(1);
    expect(t.snippet).toEqual([{ line: 20, text: "line 19" }]);
    const pos = reviews.view(review.id, claude).threads[0]!.pos;
    expect(pos).toMatchObject({ start: 30, outdated: false, missing: false });
    expect(reviews.fileLines(review.id, "src/app.ts", "new", 1)[19]).toBe("line 19");
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, body: "x", revision: 9 })).toThrow(/Unknown revision: 9 \(the review has 2\)/);
  });

  it("undoes the status change when the draft reply is deleted", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "To rework" });
    reviews.submit(review.id, claude);
    const { comment } = reviews.reply(review.id, t.id, codex, { action: "dispute", body: "No" });
    expect(reviews.get(review.id).threads[0]!.status).toBe("disputed");
    reviews.deleteComment(review.id, t.id, comment.id, codex);
    expect(reviews.get(review.id).threads[0]!.status).toBe("open");
    expect(summarize(reviews.get(review.id)).needsHuman).toBeNull();
  });

  it("restores the original status when two draft actions are deleted, the oldest first", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 10, body: "To rework" });
    reviews.submit(review.id, claude);
    const fixed = reviews.reply(review.id, t.id, codex, { action: "fixed" }).comment;
    const disputed = reviews.reply(review.id, t.id, codex, { action: "dispute", body: "Actually no" }).comment;
    reviews.deleteComment(review.id, t.id, fixed.id, codex);
    expect(reviews.get(review.id).threads[0]!.status).toBe("disputed");
    reviews.deleteComment(review.id, t.id, disputed.id, codex);
    expect(reviews.get(review.id).threads[0]!.status).toBe("open");
  });

  it("gives agents the lines and the path of the message's revision", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    repo.write("src/app.ts", lines(10, "head") + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
    repo.commit("more");
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Here", suggestion: "line 19!", revision: 1 });
    expect(reviews.preview(review.id, claude)).toContain("### T1 · L30 · Suggestion");
    const round = reviews.submit(review.id, claude);
    const md = reviews.roundFeedback(review.id, round.id);
    expect(md).toContain("### T1 · L30 · Suggestion");
    expect(md).toContain("Suggested change (replaces L30):");

    repo.git("mv", "src/app.ts", "src/main.ts");
    repo.commit("rename");
    reviews.reply(review.id, t.id, codex, { body: "Seen" });
    const answer = reviews.submit(review.id, codex);
    const md2 = reviews.roundFeedback(review.id, answer.id);
    expect(md2).toContain("## src/main.ts");
    expect(md2).not.toContain("## src/app.ts");
  });

  it("does not withdraw an approval when the reviewer then sends a plain comment", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const t = reviews.addThread(review.id, codex, { path: "src/app.ts", start: 1, kind: "question", body: "OK for you?" });
    reviews.submit(review.id, human, { verdict: "approve" });
    reviews.submit(review.id, codex);
    reviews.reply(review.id, t.id, human, { body: "Yes" });
    reviews.submit(review.id, human);
    const s = summarize(reviews.get(review.id));
    expect(s.approvedBy).toEqual(["Human Test"]);
    expect(s.readyForPr).toBe(true);
  });

  it("follows a thread when the file is renamed", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: "Here" });
    reviews.submit(review.id, claude);
    repo.git("mv", "src/app.ts", "src/main.ts");
    repo.commit("rename");
    const t = reviews.view(review.id, claude).threads[0]!;
    expect(t.pos).toMatchObject({ path: "src/main.ts", start: 20, outdated: false, missing: false });
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const manifestOf = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  review: "code",
  summary: "Changes one line of the application.",
  attention: [{ level: "unsure", text: "Not sure about the name." }],
  components: [
    { id: "app", name: "Application", status: "modified", files: ["src/app.ts"] },
    { id: "new", name: "New module", status: "added", files: ["src/new.ts"] },
  ],
  diagrams: [{ id: "flow", title: "Flow", nodes: [{ id: "App", status: "modified", component: "app" }] }],
  symbols: [{ path: "src/app.ts", name: "main", line: 20, endLine: 22, tests: [{ path: "src/new.ts", name: "x is 1", line: 1 }] }],
  ...extra,
});

describe("Diff base", () => {
  /** Commits `file` on main, records it as origin/main and puts the local main back where it was. */
  function remoteMainAhead(file: string): string {
    const local = repo.git("rev-parse", "main").trim();
    repo.git("checkout", "-q", "main");
    repo.write(file, "upstream\n");
    const sha = repo.commit(`upstream: ${file}`);
    repo.git("update-ref", "refs/remotes/origin/main", sha);
    repo.git("reset", "-q", "--hard", local);
    repo.git("checkout", "-q", "feat");
    return sha;
  }
  function track() {
    repo.git("remote", "add", "origin", "https://example.invalid/repo.git");
    if (!repo.git("for-each-ref", "refs/remotes/origin/main").trim()) repo.git("update-ref", "refs/remotes/origin/main", "main");
    repo.git("branch", "-q", "--set-upstream-to=origin/main", "main");
  }
  const paths = (id: number) => reviews.view(id, codex).files.map((f) => f.path).sort();

  it("takes the remote base when the branch merged it while the local base is behind", () => {
    const upstream = remoteMainAhead("src/up.ts");
    track();
    repo.git("merge", "-q", "--no-edit", "origin/main");
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(review.revisions[0]!.base).toBe(upstream);
    expect(paths(review.id)).toEqual(["src/app.ts", "src/new.ts"]);
  });

  it("corrects the base of an open review on its next revision", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const upstream = remoteMainAhead("src/up.ts");
    track();
    repo.git("merge", "-q", "--no-edit", "origin/main");
    const r = reviews.get(review.id);
    expect(r.revisions.map((x) => x.base)).toEqual([review.revisions[0]!.base, upstream]);
    expect(paths(review.id)).toEqual(["src/app.ts", "src/new.ts"]);
  });

  it("keeps the local base when its upstream is behind it or the branch has no upstream", () => {
    const old = repo.git("rev-parse", "main").trim();
    track();
    repo.git("checkout", "-q", "main");
    repo.write("src/local.ts", "local\n");
    const local = repo.commit("local: ahead of origin");
    repo.git("checkout", "-q", "feat");
    repo.git("merge", "-q", "--no-edit", "main");
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(review.revisions[0]!.base).toBe(local);
    expect(repo.git("rev-parse", "origin/main").trim()).toBe(old);

    repo.git("branch", "-q", "--unset-upstream", "main");
    repo.git("remote", "remove", "origin");
    repo.write("src/more.ts", "more\n");
    repo.commit("more");
    expect(reviews.get(review.id).revisions[1]!.base).toBe(local);
  });

  it("takes the side the branch merged when the local and remote bases diverged", () => {
    const upstream = remoteMainAhead("src/up.ts");
    track();
    repo.git("checkout", "-q", "main");
    repo.write("src/local.ts", "local\n");
    repo.commit("local: not pushed");
    repo.git("checkout", "-q", "feat");
    repo.git("merge", "-q", "--no-edit", "origin/main");
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(review.revisions[0]!.base).toBe(upstream);
    expect(paths(review.id)).toEqual(["src/app.ts", "src/new.ts"]);
  });

  it("uses <remote>/<base> when the base branch has no upstream or does not exist locally", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const upstream = remoteMainAhead("src/up.ts");
    repo.git("remote", "add", "origin", "https://example.invalid/repo.git");
    repo.git("merge", "-q", "--no-edit", "origin/main");
    expect(reviews.get(review.id).revisions[1]!.base).toBe(upstream);
    expect(paths(review.id)).toEqual(["src/app.ts", "src/new.ts"]);

    repo.git("branch", "-q", "-D", "main");
    repo.write("src/more.ts", "more\n");
    repo.commit("more");
    expect(reviews.get(review.id).revisions[2]!.base).toBe(upstream);
    expect(paths(review.id)).toEqual(["src/app.ts", "src/more.ts", "src/new.ts"]);
  });

  it("does not follow a vanished branch already merged into the remote base", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    track();
    repo.git("update-ref", "refs/remotes/origin/main", "feat");
    repo.git("checkout", "-q", "-b", "next");
    repo.git("branch", "-q", "-D", "feat");
    expect(reviews.get(review.id).head).toBe("feat");
  });

  it("does not follow a vanished branch when only a stale remote-tracking branch is left of its base", () => {
    repo.git("checkout", "-q", "-b", "feat2");
    repo.write("src/two.ts", "two\n");
    repo.commit("feat2");
    const { review } = reviews.open({ base: "feat", head: "feat2", author: codex });
    repo.git("remote", "add", "origin", "https://example.invalid/repo.git");
    repo.git("update-ref", "refs/remotes/origin/feat", "feat");
    repo.git("checkout", "-q", "-b", "next");
    repo.git("branch", "-q", "-D", "feat", "feat2");
    expect(reviews.get(review.id).head).toBe("feat2");
  });
});

describe("Manifest", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lr-describe-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("records one version per lr describe, with the media copied into storage", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    mkdirSync(join(dir, "shots"));
    writeFileSync(join(dir, "shots", "after.png"), PNG);
    const media = [{ id: "home", title: "Home", after: "shots/after.png" }];
    const { version, warnings } = reviews.describe(review.id, codex, manifestOf({ media }), dir);
    expect(warnings).toEqual([]);
    expect(version).toMatchObject({ n: 1, revision: 1, author: codex });
    const id = version.data.media![0]!.after!;
    expect(id).toMatch(/^[0-9a-f]{12}\.png$/);
    expect(readFileSync(reviews.mediaFile(review.id, id))).toEqual(PNG);
    expect(existsSync(join(reviews.store.dir, "media", String(review.id), id))).toBe(true);

    const again = reviews.describe(review.id, codex, reviews.manifest(review.id)!.data, tmpdir());
    expect(again.version.n).toBe(2);
    expect(again.version.data.media![0]!.after).toBe(id);
    expect(reviews.get(review.id).manifests).toHaveLength(2);
    expect(() => reviews.mediaFile(review.id, "../1.json")).toThrow(/Invalid media id/);
    expect(() => reviews.mediaFile(review.id, "000000000000.png")).toThrow(/Media 000000000000.png not found/);
  });

  it("rejects an invalid manifest without saving anything and lists every error", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const bad = manifestOf({
      version: 2,
      media: [{ id: "m", title: "M", before: "absent.png" }],
      symbols: [{ path: "src/app.ts", name: "main", line: 31, endLine: 40 }],
    });
    let err: ManifestError | undefined;
    try {
      reviews.describe(review.id, codex, bad, dir);
    } catch (e) {
      err = e as ManifestError;
    }
    expect(err).toBeInstanceOf(ManifestError);
    expect(err!.errors.map((x) => x.path)).toEqual(["version", "media[0].before", "symbols[0].endLine"]);
    expect(err!.message).toContain("symbols[0].endLine: past the end of src/app.ts (31 lines)");
    expect(reviews.manifest(review.id)).toBeNull();
  });

  it("carries symbol lines over and reports the components changed since the description", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const attention = [{ level: "unsure", text: "Lines.", refs: ["src/app.ts:21", "src/new.ts:1", "src/app.ts:20"] }];
    reviews.describe(review.id, codex, manifestOf({ attention }), dir);
    let m = reviews.view(review.id, claude).manifest!;
    expect(m).toMatchObject({ behind: 0, versions: 1, changedComponents: [], newFiles: [] });
    expect(m.lines!["src/app.ts:21"]).toEqual({ path: "src/app.ts", start: 21, end: 21, outdated: false });
    expect(m.symbols).toEqual([
      { path: "src/app.ts", start: 20, end: 22, outdated: false, tests: [{ path: "src/new.ts", start: 1, end: 1, outdated: false }] },
    ]);

    repo.write("src/app.ts", "header\n" + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n"));
    repo.commit("header");
    m = reviews.view(review.id, claude).manifest!;
    expect(m).toMatchObject({ behind: 1, changedComponents: ["app"], newFiles: [] });
    expect(m.symbols[0]).toMatchObject({ start: 21, end: 23, outdated: false });
    // A "path:42" ref follows the code like a symbol (ADR 0031).
    expect(m.lines!["src/app.ts:21"]).toMatchObject({ path: "src/app.ts", start: 22, outdated: false });

    repo.write("src/app.ts", "header\n" + lines(30).replace("line 10\n", "line 10 changed\nline 10b\n").replace("line 20\n", "line 20 bis\n"));
    repo.git("mv", "src/new.ts", "src/renamed.ts");
    repo.commit("touch symbol");
    m = reviews.view(review.id, claude).manifest!;
    expect(m.behind).toBe(2);
    expect(m.changedComponents).toEqual(["app", "new"]);
    expect(m.newFiles).toEqual(["src/renamed.ts"]);
    expect(m.symbols[0]).toMatchObject({ start: 21, end: 23, outdated: true });
    expect(m.symbols[0]!.tests[0]).toMatchObject({ path: "src/renamed.ts", start: 1, outdated: false });
    expect(m.lines!["src/new.ts:1"]).toMatchObject({ path: "src/renamed.ts", start: 1, outdated: false });
    expect(m.lines!["src/app.ts:21"]).toMatchObject({ outdated: true });
    expect(m.lines!["src/app.ts:20"]).toMatchObject({ path: "src/app.ts", start: 21, outdated: false });
  });

  it("groups the view's files by component and hides the tests covered by declared tests", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(reviews.view(review.id, claude)).toMatchObject({ codeGroups: null, hiddenTests: [] });
    const symbols = [{ path: "src/app.ts", name: "main", line: 10, endLine: 12, tests: [{ path: "src/new.ts", name: "x is 1", line: 1 }] }];
    reviews.describe(review.id, codex, manifestOf({ symbols }), dir);
    let v = reviews.view(review.id, claude);
    expect(v.codeGroups).toEqual([{ id: "app", files: ["src/app.ts"] }]);
    expect(v.hiddenTests).toEqual(["src/new.ts"]);

    repo.write("src/new.ts", "export const x = 1\nexport const y = 2\n");
    repo.write("config.json", "{}\n");
    repo.commit("more");
    v = reviews.view(review.id, claude);
    expect(v.codeGroups).toEqual([
      { id: "app", files: ["src/app.ts"] },
      { id: null, files: ["config.json", "src/new.ts"] },
    ]);
    expect(v.hiddenTests).toEqual([]);

    reviews.describe(review.id, codex, manifestOf({ components: undefined, diagrams: undefined }), dir);
    expect(reviews.view(review.id, claude)).toMatchObject({ codeGroups: null, hiddenTests: [] });
  });

  it("creates targeted threads, flags those whose target vanished and files them apart in the message", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(() => reviews.addThread(review.id, claude, { target: { type: "summary" }, body: "x" })).toThrow(/Review #1 has no manifest/);
    reviews.describe(review.id, codex, manifestOf(), dir);
    const comp = reviews.addThread(review.id, claude, { target: { type: "component", id: "new" }, kind: "question", body: "Useful?" });
    expect(comp).toMatchObject({ path: "", start: 0, end: 0, sha: "", snippet: [], target: { type: "component", id: "new" }, kind: "question" });
    reviews.addThread(review.id, claude, { target: { type: "node", diagram: "flow", id: "App" }, body: "The flow is wrong" });
    reviews.addThread(review.id, claude, { target: { type: "attention", index: 0 }, kind: "suggest", body: "Name OK" });
    reviews.addThread(review.id, claude, { target: { type: "summary" }, kind: "question", body: "Clear" });
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, kind: "suggest", body: "Line" });
    expect(() => reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, kind: "nit", body: "x" })).toThrow(/Unknown kind: nit/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "summary" }, kind: "praise", body: "x" })).toThrow(/Unknown kind: praise/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "component", id: "nope" }, body: "x" })).toThrow(/Target missing in the current manifest/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "attention", index: 3 }, body: "x" })).toThrow(/Target missing in the current manifest/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "bogus" } as never, body: "x" })).toThrow(/Invalid target/);
    expect(() => reviews.addThread(review.id, claude, { target: { type: "summary" }, body: "x", suggestion: "y" })).toThrow(/cannot suggest code/);

    const md = reviews.preview(review.id, claude, "changes");
    const order = ["## Overview", "### T4 · Summary · Question", "### T3 · Attention point 0 (unsure): Not sure about the name. · Suggestion",
      "## Architecture", '### T1 · Component "New module" · Question', '### T2 · Diagram "Flow", node "App" · To fix (blocking)',
      "## src/app.ts", "### T5 · L1 · Suggestion"];
    const at = order.map((s) => md.indexOf(s));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const round = reviews.submit(review.id, claude);
    expect(summarize(reviews.get(review.id)).blocking).toBe(1);

    reviews.describe(review.id, codex, manifestOf({ components: [{ id: "app", name: "Application", status: "modified" }] }), dir);
    const pos = (tid: number) => reviews.view(review.id, codex).threads.find((t) => t.id === tid)!.pos;
    expect(pos(comp.id)).toMatchObject({ path: "", start: 0, missing: true, outdated: false });
    expect(pos(2).missing).toBe(false);
    reviews.reply(review.id, comp.id, codex, { body: "Removed" });
    const answer = reviews.submit(review.id, codex);
    expect(reviews.roundFeedback(review.id, answer.id)).toContain("### T1 · Component new (missing from the current manifest) · Reply (thread by claude)");
    expect(reviews.roundFeedback(review.id, round.id)).toContain("# Local review #1: feat: change");
  });

  it("creates general threads on the whole review, manifest or not, filed first in the message", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const g = reviews.addThread(review.id, claude, { target: { type: "review" }, kind: "fix", body: "The page freezes when scrolling." });
    expect(g).toMatchObject({ path: "", start: 0, end: 0, sha: "", snippet: [], target: { type: "review" }, kind: "fix" });
    expect(reviews.view(review.id, claude).threads[0]!.pos).toMatchObject({ missing: false, outdated: false });
    expect(() => reviews.addThread(review.id, claude, { target: { type: "review" }, body: "x", suggestion: "y" })).toThrow("A thread on the whole review cannot suggest code.");
    expect(() => reviews.addThread(review.id, claude, { target: { type: "review" }, body: "x", quote: "y" })).toThrow("A thread on the whole review does not quote code.");
    reviews.describe(review.id, codex, manifestOf(), dir);
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 1, kind: "suggest", body: "Line" });
    reviews.addThread(review.id, claude, { target: { type: "summary" }, kind: "question", body: "Clear" });
    reviews.addThread(review.id, claude, { target: { type: "review" }, kind: "question", body: "Measured on a slow phone?" });

    const md = reviews.preview(review.id, claude, "changes");
    const order = ["## General", "### T1 · Whole review · To fix (blocking)", "The page freezes", "### T4 · Whole review · Question",
      "## Overview", "### T3 · Summary · Question", "## src/app.ts", "### T2 · L1 · Suggestion"];
    const at = order.map((s) => md.indexOf(s));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    reviews.submit(review.id, claude);
    expect(summarize(reviews.get(review.id))).toMatchObject({ blocking: 1, counts: { open: 4 } });
    reviews.describe(review.id, codex, manifestOf({ summary: "Another summary." }), dir);
    expect(reviews.view(review.id, codex).threads.find((t) => t.id === 1)!.pos.missing).toBe(false);
  });

  it("computes the architecture review state without touching the code loop", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex, maxRounds: 1 });
    expect(() => reviews.submit(review.id, codex, { scope: "architecture" })).toThrow(/Nothing to review: send a manifest first/);
    expect(() => reviews.submit(review.id, codex, { scope: "nope" as never })).toThrow(/Unknown scope: nope/);
    reviews.describe(review.id, codex, manifestOf(), dir);
    const arch = () => summarize(reviews.get(review.id)).architecture;

    const request = reviews.submit(review.id, codex, { scope: "architecture", body: "Before coding the rest" });
    expect(request).toMatchObject({ role: "author", scope: "architecture", verdict: "comment" });
    expect(arch()).toEqual({ state: "requested", by: [] });
    expect(summarize(reviews.get(review.id)).lastActivity).toBe("codex: architecture review request");

    const md = reviews.roundFeedback(review.id, request.id);
    expect(md).toContain("# Architecture review #1: feat: change");
    expect(md).toContain("architecture review request");
    expect(md).toContain("To review (reviewer): read the manifest");

    reviews.addThread(review.id, claude, { target: { type: "component", id: "app" }, body: "To split" });
    const changes = reviews.submit(review.id, claude, { scope: "architecture" });
    expect(changes.verdict).toBe("changes");
    expect(arch()).toEqual({ state: "changes", by: ["claude"] });
    expect(reviews.roundFeedback(review.id, changes.id)).toContain(" and the fixed `manifest`");
    reviews.submit(review.id, human, { scope: "architecture", verdict: "approve" });
    expect(arch()).toEqual({ state: "changes", by: ["claude"] });

    reviews.submit(review.id, codex, { scope: "architecture" });
    expect(arch().state).toBe("requested");
    reviews.submit(review.id, claude, { scope: "architecture", verdict: "approve" });
    reviews.submit(review.id, human, { scope: "architecture", verdict: "comment", body: "Nothing to report" });
    expect(arch()).toEqual({ state: "approved", by: ["claude"] });

    const s = summarize(reviews.get(review.id));
    expect(s).toMatchObject({ round: 0, needsHuman: null, readyForPr: false, approvedBy: [] });
  });
});

describe("Pasted images", () => {
  it("stores an image once, by content, and gives agents its path", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const id = reviews.addImage(review.id, PNG);
    expect(id).toMatch(/^[0-9a-f]{12}\.png$/);
    expect(reviews.addImage(review.id, PNG)).toBe(id);
    expect(readFileSync(reviews.mediaFile(review.id, id))).toEqual(PNG);
    reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: `Broken layout:\n![image](media:${id})` });
    const md = reviews.preview(review.id, claude, "changes");
    expect(md).toContain(`![image](${join(reviews.store.dir, "media", String(review.id), id)})`);
    expect(md).not.toContain("media:");
  });

  it("gives the path in the quoted root comment of a reply", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    const id = reviews.addImage(review.id, PNG);
    const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: `![image](media:${id}) is broken` });
    reviews.submit(review.id, claude);
    reviews.reply(review.id, t.id, codex, { body: "Fixed the layout." });
    const md = reviews.preview(review.id, codex);
    expect(md).toContain(`> ![image](${join(reviews.store.dir, "media", String(review.id), id)}) is broken`);
    expect(md).not.toContain("media:");
  });

  it("refuses what is not an image, and closed reviews", () => {
    const { review } = reviews.open({ base: "main", head: "feat", author: codex });
    expect(() => reviews.addImage(review.id, Buffer.from("<svg/>"))).toThrow(/Not a PNG, JPEG, GIF or WebP/);
    expect(() => reviews.addImage(review.id, Buffer.alloc(0))).toThrow(/empty/);
    const mp4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0]);
    expect(() => reviews.addImage(review.id, mp4)).toThrow(/Not a PNG/);
    reviews.setState(review.id, "closed");
    expect(() => reviews.addImage(review.id, PNG)).toThrow();
  });

  describe("cleanup", () => {
    const png = (n: number) => Buffer.concat([PNG, Buffer.from([n])]);
    const ago = (rid: number, mid: string, minutes: number) => {
      const t = new Date(Date.now() - minutes * 60_000);
      utimesSync(join(reviews.store.mediaDir(rid), mid), t, t);
    };
    const stored = (rid: number, mid: string) => existsSync(join(reviews.store.mediaDir(rid), mid));

    it("deletes an image once no comment refers to it, keeping recent files", () => {
      const { review } = reviews.open({ base: "main", head: "feat", author: codex });
      const [a, b, shared] = [1, 2, 3].map((n) => reviews.addImage(review.id, png(n)));
      const ref = (mid: string) => `![image](media:${mid})`;
      const t1 = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: `${ref(a)} ${ref(shared)}` });
      const t2 = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 21, body: `${ref(b)} ${ref(shared)}` });

      reviews.editThread(review.id, t1.id, claude, { body: "No image any more" });
      expect(stored(review.id, a)).toBe(true);
      for (const mid of [a, b, shared]) ago(review.id, mid, 11);
      reviews.editThread(review.id, t1.id, claude, { body: "Still none" });
      expect(stored(review.id, a)).toBe(true);
      reviews.editThread(review.id, t1.id, claude, { body: ref(a) });
      reviews.editThread(review.id, t1.id, claude, { body: "Removed" });
      expect(stored(review.id, a)).toBe(false);

      reviews.deleteThread(review.id, t2.id, claude);
      expect(stored(review.id, b)).toBe(false);
      expect(stored(review.id, shared)).toBe(false);
    });

    it("counts the manifest's media, comment and round images as referenced", () => {
      const r = {
        manifests: [{ data: { version: 1, media: [{ id: "x", title: "X", before: "aaaaaaaaaaaa.png", after: "bbbbbbbbbbbb.mp4" }] } }],
        threads: [{ comments: [{ body: "![image](media:cccccccccccc.gif)" }] }],
        rounds: [{ body: "![s](media:dddddddddddd.webp) media:eeeeeeeeeeee.png" }],
      } as unknown as Parameters<typeof referencedMedia>[0];
      expect([...referencedMedia(r)].sort()).toEqual(["aaaaaaaaaaaa.png", "bbbbbbbbbbbb.mp4", "cccccccccccc.gif", "dddddddddddd.webp"]);
    });

    it("keeps images of other comments, rounds and the manifest; drops abandoned uploads after a day", () => {
      const { review } = reviews.open({ base: "main", head: "feat", author: codex });
      const [kept, reply, abandoned, fresh] = [1, 2, 3, 4].map((n) => reviews.addImage(review.id, png(n)));
      const t = reviews.addThread(review.id, claude, { path: "src/app.ts", start: 20, body: `![image](media:${kept})` });
      reviews.submit(review.id, claude);
      const r = reviews.reply(review.id, t.id, codex, { body: `![image](media:${reply})` });
      for (const mid of [kept, reply, abandoned, fresh]) ago(review.id, mid, 25 * 60);
      ago(review.id, fresh, 60);

      reviews.deleteComment(review.id, t.id, r.comment.id, codex);
      expect(stored(review.id, reply)).toBe(false);
      expect(stored(review.id, kept)).toBe(true);
      expect(stored(review.id, abandoned)).toBe(false);
      expect(stored(review.id, fresh)).toBe(true);
    });
  });
});
