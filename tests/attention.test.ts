import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agents, PublishError, type CreateResult } from "../src/core/agents.ts";
import { answersOf, attentionPoints, pointKey, unanswered } from "../src/core/attention.ts";
import { buildContext } from "../src/core/context.ts";
import type { KeyRef } from "../src/core/keys.ts";
import type { Actor, ManifestAttention, Notify } from "../src/core/model.ts";
import { Reviews } from "../src/core/reviews.ts";
import { exportReview, parseSnapshot, snapshotFiles } from "../src/core/sync.ts";
import { lines, repoFixture, type Repo } from "./helpers.ts";

const notify: Notify = { kind: "url", url: "http://127.0.0.1:9/hook" };
const human: Actor = { name: "Human Test", agent: false };
const points: ManifestAttention[] = [
  { level: "unsure", text: "The suite ran under PHP 8.5 only." },
  { level: "risk", text: "The cache key changes.", refs: ["src/csv.ts"] },
];
const manifest = (attention: ManifestAttention[] = points) => ({ version: 1, review: "code", summary: "Exports the list as CSV.", attention });

let repo: Repo;
let scratch: string;
let reviews: Reviews;
let agents: Agents;

const csvRepo = repoFixture((r) => {
  r.write("src/csv.ts", lines(20));
  r.commit("init");
  r.git("checkout", "-q", "-b", "feat/csv");
  r.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  r.commit("feat: csv");
});

beforeEach(() => {
  repo = csvRepo();
  scratch = mkdtempSync(join(tmpdir(), "lr-attention-"));
  reviews = new Reviews(repo.dir);
  agents = new Agents(reviews);
});
afterEach(() => {
  repo.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

const create = (attention?: ManifestAttention[]): CreateResult =>
  agents.create({ payload: { title: "Export CSV", manifest: manifest(attention) }, baseDir: scratch, notify });
const join_ = (c: CreateResult, name?: string) => agents.startReviewing(c.review.uid, { kind: "owner" }, name);
const fresh = (ref: KeyRef) => agents.key(ref.key);
const publish = (ref: KeyRef, payload: unknown) => agents.publish(fresh(ref), payload, scratch);
const review = (c: CreateResult) => reviews.get(c.review.id);

function issues(fn: () => unknown): { path: string; message: string }[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof PublishError) return e.errors;
    throw e;
  }
  throw new Error("publication accepted");
}

describe("attention point identity", () => {
  it("identifies a point by its level and its text, whitespace collapsed, not by its refs or index", () => {
    expect(pointKey({ level: "risk", text: "  The cache\n key   changes. " })).toBe(pointKey(points[1]!));
    expect(pointKey({ level: "breaking", text: "The cache key changes." })).not.toBe(pointKey(points[1]!));
    expect(pointKey({ level: "risk", text: "The cache key changes!" })).not.toBe(pointKey(points[1]!));
  });
});

describe("reviewer answers to attention points", () => {
  it("refuses approve and changes while a point has no answer, and names each missing point", () => {
    const c = create();
    const r = join_(c);
    const errs = issues(() => publish(r, { publication: 1, verdict: "approve", attention: [{ point: 1, answer: "verified" }] }));
    expect(errs).toEqual([
      {
        path: "attention",
        message:
          'point 0 (unsure: "The suite ran under PHP 8.5 only.") has no answer from you: add {"point": 0, "answer": "verified", ' +
          '"note": "what you checked"} (answer: verified, not-verified or out-of-scope)',
      },
    ]);
    expect(issues(() => publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }] }))).toHaveLength(2);
    expect(review(c).rounds).toHaveLength(1);
  });

  it("lets a comment round go without answers, and keeps the answers it gives", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@summary", kind: "question", body: "Why?" }] });
    publish(r, { publication: 1, verdict: "comment", body: "Partial.", attention: [{ point: 0, answer: "not-verified", note: " No PHP 8.4 here. " }] });
    expect(review(c).rounds.at(-1)!.attention).toEqual([{ level: "unsure", text: points[0]!.text, answer: "not-verified", note: "No PHP 8.4 here." }]);
    expect(unanswered(review(c), r.participant.pid, review(c).manifests.at(-1)!.data)).toEqual([1]);
  });

  it("checks every answer and lists the errors with their JSON paths", () => {
    const c = create();
    const r = join_(c);
    const errs = issues(() =>
      publish(r, {
        publication: 1,
        verdict: "comment",
        body: "x",
        attention: [
          { point: 0, answer: "yes", extra: 1 },
          { point: 0, answer: "verified" },
          { point: 5, answer: "verified" },
          { point: "1", answer: "verified" },
          { point: 1, note: "x".repeat(1001) },
          "verified",
        ],
      }),
    );
    expect(errs.map((e) => e.path)).toEqual([
      "attention[5]",
      "attention[0].extra",
      "attention[0].answer",
      "attention[1].point",
      "attention[2].point",
      "attention[3].point",
      "attention[4].answer",
      "attention[4].note",
    ]);
    expect(errs[2]!.message).toBe('expected one of: verified, not-verified, out-of-scope (got: "yes")');
    expect(errs[3]!.message).toBe("point 0 is already answered in this round");
    expect(errs[4]!.message).toBe("no attention point 5 in the manifest you reviewed (points 0 to 1)");
    const none = create.bind(null, []);
    repo.git("checkout", "-q", "-b", "feat/other");
    repo.write("src/other.ts", "x\n");
    repo.commit("other");
    const c2 = none();
    const r2 = join_(c2);
    expect(issues(() => publish(r2, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "verified" }] }))[0]!.message).toBe(
      "the manifest you reviewed has no attention point",
    );
    expect(() => publish(r2, { publication: 1, verdict: "approve" })).not.toThrow();
  });

  it("carries answers over: only a new or changed point needs a new answer", () => {
    const c = create();
    const owner = agents.key(c.key);
    const r = join_(c);
    publish(r, {
      publication: 1,
      verdict: "changes",
      comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }],
      attention: [{ point: 0, answer: "not-verified", note: "No PHP 8.4." }, { point: 1, answer: "verified" }],
    });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    const next: ManifestAttention[] = [
      { level: "breaking", text: "The separator becomes a comma." },
      { level: "unsure", text: "The suite ran under   PHP 8.5 only." },
      { level: "breaking", text: "The cache key changes.", refs: ["src/other.ts"] },
    ];
    publish(owner, { manifest: manifest(next), replies: [{ thread: "T1", action: "fixed" }] });

    const ctx = buildContext(reviews, fresh(r));
    expect(ctx.data.toAnswer).toEqual([0, 2]);
    expect(ctx.markdown).toContain("Still to answer: point 0, point 2.");
    expect(ctx.markdown).toContain(
      "- **Point 1** (unsure): The suite ran under PHP 8.5 only.\n  - Your answer: **not verified** (given on revision 1). No PHP 8.4.",
    );
    expect(ctx.data.next.example).toMatchObject({
      attention: [
        { point: 0, answer: "verified" },
        { point: 2, answer: "not-verified" },
      ],
    });

    const errs = issues(() => publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] }));
    expect(errs.map((e) => e.message.slice(0, 8))).toEqual(["point 0 ", "point 2 "]);
    const example = ctx.data.next.example as { attention: unknown[] };
    publish(r, { publication: 2, verdict: "approve", attention: example.attention, replies: [{ thread: "T1", action: "resolve" }] });
    expect(reviews.summary(review(c))).toMatchObject({ readyForPr: true });
    const latest = answersOf(review(c), r.participant.pid);
    expect(latest.get(pointKey(next[1]!))!.reply.answer).toBe("not-verified");
    expect(buildContext(reviews, fresh(r)).data.toAnswer).toEqual([]);
  });

  it("shows the owner every reviewer's answer, and who has not answered yet", () => {
    const c = create();
    const a = join_(c, "alice");
    join_(c, "bob");
    const gone = join_(c, "carol");
    agents.stopReviewing(fresh(gone));
    publish(a, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "out-of-scope", note: "Not my mission." }, { point: 1, answer: "verified" }] });

    const owner = buildContext(reviews, agents.key(c.key));
    expect(owner.markdown).toContain(
      "## Attention points (2)\n\nEach agent reviewer answers every point (verified, not verified or out of scope) before approving or requesting changes.\n\n" +
        "- **Point 0** (unsure): The suite ran under PHP 8.5 only.\n  - alice: **out of scope**. Not my mission.\n  - No answer yet from: bob\n" +
        "- **Point 1** (risky): The cache key changes.\n  - alice: **verified**\n  - No answer yet from: bob",
    );
    expect(owner.markdown).toContain("## Attention points\n\n- Point 0 (unsure: The suite ran under PHP 8.5 only.): **out of scope**. Not my mission.");
  });
});

describe("attention points in the review view", () => {
  it("exposes each point of the current manifest with the answers and the reviewers still to answer", () => {
    const c = create();
    const a = join_(c, "alice");
    const b = join_(c, "bob");
    publish(a, { publication: 1, verdict: "comment", body: "x", attention: [{ point: 1, answer: "verified", note: "Read the cache code." }] });
    const view = reviews.view(c.review.id, human);
    expect(view.attention).toEqual([
      { index: 0, level: "unsure", text: points[0]!.text, refs: [], answers: [], missing: [{ pid: a.participant.pid, name: "alice" }, { pid: b.participant.pid, name: "bob" }] },
      {
        index: 1,
        level: "risk",
        text: points[1]!.text,
        refs: ["src/csv.ts"],
        answers: [{ pid: a.participant.pid, name: "alice", answer: "verified", note: "Read the cache code.", at: expect.any(String), revision: 1 }],
        missing: [{ pid: b.participant.pid, name: "bob" }],
      },
    ]);
    expect(attentionPoints(review(c), null)).toEqual([]);
  });

  it("keeps the answers when the review is shared with another machine", () => {
    const c = create();
    const a = join_(c);
    publish(a, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "verified" }, { point: 1, answer: "out-of-scope", note: "UI only." }] });
    const sent = review(c).rounds.at(-1)!;
    const files = snapshotFiles(exportReview(review(c)));
    const roundOf = (s: ReturnType<typeof parseSnapshot>) => s.rounds.find((x) => x.uid === sent.uid)!;
    expect(roundOf(parseSnapshot(files)).attention).toEqual(sent.attention);
    const path = `rounds/${sent.uid}.json`;
    const raw = JSON.parse(files.get(path)!);
    raw.attention.push({ level: "risk", text: "x", answer: "maybe" });
    files.set(path, JSON.stringify(raw));
    expect(roundOf(parseSnapshot(files)).attention).toEqual(sent.attention);
  });
});
