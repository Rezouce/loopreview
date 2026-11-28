import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agents, prBody, PublishError, type CreateResult } from "../src/core/agents.ts";
import { answersOf, attentionPoints, pointKey, pointSince, unanswered } from "../src/core/attention.ts";
import { buildContext } from "../src/core/context.ts";
import type { KeyRef } from "../src/core/keys.ts";
import type { Actor, ManifestAttention, Notify, Review } from "../src/core/model.ts";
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
  agents.create({ payload: { title: "Export CSV", autoApprove: true, manifest: manifest(attention) }, baseDir: scratch, notify });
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
      "## Attention points (2)\n\nEach agent reviewer answers every decision and risk (verified, not verified or out of scope) before approving or requesting changes. " +
        "Decisions are the human's to make.\n\n" +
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
      {
        index: 0, kind: "risk", level: "unsure", text: points[0]!.text, options: [], choice: null, refs: [], since: expect.any(String), answers: [],
        missing: [{ pid: a.participant.pid, name: "alice" }, { pid: b.participant.pid, name: "bob" }],
        unasked: [],
      },
      {
        index: 1,
        kind: "risk",
        level: "risk",
        options: [],
        choice: null,
        text: points[1]!.text,
        refs: ["src/csv.ts"],
        since: expect.any(String),
        answers: [{ pid: a.participant.pid, name: "alice", answer: "verified", note: "Read the cache code.", at: expect.any(String), revision: 1 }],
        missing: [{ pid: b.participant.pid, name: "bob" }],
        unasked: [],
      },
    ]);
    expect(attentionPoints(review(c), null)).toEqual([]);
  });

  it("tells who approved a point with an lr that did not ask for answers, and nobody else", () => {
    const c = create();
    const owner = agents.key(c.key);
    const a = join_(c, "alice");
    const b = join_(c, "bob");
    const d = join_(c, "dave");
    publish(a, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "verified" }, { point: 1, answer: "verified" }] });
    publish(b, { publication: 1, verdict: "changes", attention: [{ point: 0, answer: "verified" }, { point: 1, answer: "verified" }], comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape commas." }] });
    publish(d, { publication: 1, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "question", body: "Why a comma?" }] });
    // A round sent with an lr from before ADR 0022 carries no answers: strip them, as such a round was stored.
    const old = structuredClone(review(c));
    for (const x of old.rounds) if (x.author.pid === a.participant.pid || x.author.pid === b.participant.pid) delete x.attention;
    const at = (r: Review) => attentionPoints(r, r.manifests.at(-1)!.data).map((p) => p.unasked.map((x) => x.name));
    expect(at(old)).toEqual([["alice", "bob"], ["alice", "bob"]]);
    // Once the owner publishes again, the old rounds no longer judge what is on screen: lr waits on those reviewers
    // and will ask them, so their missing answers are ordinary ones, on the old points as on a new one.
    publish(owner, { manifest: manifest([...points, { level: "breaking", text: "The CSV header changes." }]) });
    const later = structuredClone(review(c));
    for (const x of later.rounds) if (x.author.pid === a.participant.pid) delete x.attention;
    expect(at(later)).toEqual([[], [], []]);
    expect(attentionPoints(later, later.manifests.at(-1)!.data)[0]!.missing.map((x) => x.name)).toContain("alice");
    // A reviewer who approves the new publication with an old lr again is not asked, on every point it holds.
    publish(a, { publication: 2, verdict: "approve", attention: [{ point: 2, answer: "verified" }] });
    const again = structuredClone(review(c));
    for (const x of again.rounds) if (x.author.pid === a.participant.pid) delete x.attention;
    expect(at(again)).toEqual([["alice"], ["alice"], ["alice"]]);
    // Once the reviewer answers, the point is no longer unasked by them; answers stored with a round count as given.
    expect(at(review(c))).toEqual([[], [], []]);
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

describe("kinds of attention point", () => {
  const kinds: ManifestAttention[] = [
    { kind: "decision", text: "Two readable columns from which width?", options: ["1000px", "1200px"], choice: "1000px", refs: ["src/csv.ts"] },
    { level: "risk", text: "The cache key changes.", refs: ["src/csv.ts"] },
  ];
  // The note kind is retired (ADR 0023): only a manifest stored before holds one.
  const note: ManifestAttention = { kind: "note", text: "Other agents edit src/csv.ts at the same time." };
  const createOld = (): CreateResult => {
    const c = create(kinds);
    reviews.store.modify(c.review.id, (r) => (r.manifests.at(-1)!.data.attention!.push(note), true));
    return c;
  };

  it("refuses a new note, and points the owner at the publication message", () => {
    const errs = issues(() => create([...kinds, note]));
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe("manifest.attention[2].kind");
    expect(errs[0]!.message).toContain('the "note" kind is retired');
    expect(errs[0]!.message).toContain('"message"');
  });

  it("keeps the key of a risk, and tells a decision apart by its kind and the owner's choice, not its options", () => {
    expect(pointKey({ level: "risk", text: "The cache key changes." })).toBe("risk\nThe cache key changes.");
    expect(pointKey({ kind: "risk", level: "risk", text: "The cache key changes." })).toBe("risk\nThe cache key changes.");
    const d = kinds[0]!;
    expect(pointKey({ ...d, options: ["1000px", "1200px", "1400px"] })).toBe(pointKey(d));
    expect(pointKey({ ...d, choice: "1200px" })).not.toBe(pointKey(d));
    expect(pointKey({ ...d, kind: "risk", level: "unsure" })).not.toBe(pointKey({ ...d, level: "unsure" }));
  });

  it("asks reviewers to answer decisions and risks, never an old note, leaves it out of the context, and refuses an answer to it", () => {
    const c = createOld();
    const r = join_(c);
    const ctx = buildContext(reviews, fresh(r));
    expect(ctx.data.toAnswer).toEqual([0, 1]);
    expect(ctx.markdown).toContain("- **Point 0** (decision): Two readable columns from which width?\n  - Options: **1000px** (the owner's choice) · 1200px");
    expect(ctx.markdown).toContain("## Attention points (2)");
    // The manifest JSON keeps the note as stored, so the other points keep their indexes; no section lists it.
    expect(ctx.markdown).not.toContain("**Point 2**");
    expect(ctx.markdown).not.toContain("Owner's notes");
    expect((ctx.data.next.example as { attention: { point: number }[] }).attention.map((a) => a.point)).toEqual([0, 1]);

    const errs = issues(() => publish(r, { publication: 1, verdict: "comment", attention: [{ point: 2, answer: "verified" }] }));
    expect(errs).toEqual([{ path: "attention[0].point", message: "point 2 is an owner's note: it takes no answer (answer only decisions and risks)" }]);

    publish(r, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "verified", note: "1000px fits a laptop." }, { point: 1, answer: "verified" }] });
    expect(review(c).rounds.at(-1)!.attention![0]).toEqual({ kind: "decision", text: kinds[0]!.text, choice: "1000px", answer: "verified", note: "1000px fits a laptop." });
    const view = reviews.view(c.review.id, human).attention;
    expect(view.map((p) => [p.kind, p.answers.length, p.missing.length])).toEqual([["decision", 1, 0], ["risk", 1, 0], ["note", 0, 0]]);
    expect(view[0]).toMatchObject({ options: ["1000px", "1200px"], choice: "1000px", level: null });
  });

  it("asks again when the owner changes a decision's choice, not when they add an option", () => {
    const c = create(kinds);
    const owner = agents.key(c.key);
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "verified" }, { point: 1, answer: "verified" }] });
    publish(owner, { manifest: manifest([{ ...kinds[0]!, options: ["1000px", "1200px", "1400px"] }, kinds[1]!]) });
    expect(buildContext(reviews, fresh(r)).data.toAnswer).toEqual([]);
    publish(owner, { manifest: manifest([{ ...kinds[0]!, choice: "1200px" }, kinds[1]!]) });
    expect(buildContext(reviews, fresh(r)).data.toAnswer).toEqual([0]);
  });

  it("keeps an answer to a decision when the review is shared with another machine, an old note included", () => {
    const c = createOld();
    const a = join_(c);
    publish(a, { publication: 1, verdict: "approve", attention: [{ point: 0, answer: "verified" }, { point: 1, answer: "verified" }] });
    const sent = review(c).rounds.at(-1)!;
    const files = snapshotFiles(exportReview(review(c)));
    const parsed = parseSnapshot(files);
    expect(parsed.rounds.find((x) => x.uid === sent.uid)!.attention).toEqual(sent.attention);
    expect(parsed.manifests.at(-1)!.data.attention!.at(-1)).toEqual(note);
    const path = `rounds/${sent.uid}.json`;
    const raw = JSON.parse(files.get(path)!);
    raw.attention.push({ kind: "note", text: "x", answer: "verified" }, { text: "no level", answer: "verified" });
    files.set(path, JSON.stringify(raw));
    expect(parseSnapshot(files).rounds.find((x) => x.uid === sent.uid)!.attention).toEqual(sent.attention);
  });

  it("lists a thread on an old note with the threads on missing blocks, and refuses a new one", () => {
    const c = create([...kinds, { level: "risk", text: note.text }]);
    reviews.addThread(c.review.id, human, { target: { type: "attention", index: 2 }, kind: "fix", body: "Rebase first." });
    reviews.store.modify(c.review.id, (r) => ((r.manifests.at(-1)!.data.attention![2] = note), true));
    expect(reviews.view(c.review.id, human).threads[0]!.pos).toMatchObject({ missing: true });
    expect(() => reviews.addThread(c.review.id, human, { target: { type: "attention", index: 2 }, body: "x" })).toThrow(/Target missing in the current manifest/);
  });

  it("puts decisions with their choice in the PR body, and leaves an old note out", () => {
    const c = createOld();
    const body = prBody(review(c), reviews.summary(review(c)));
    expect(body).toContain("### Decisions\n\n- Two readable columns from which width? **Chosen: 1000px.** (`src/csv.ts`)");
    expect(body).toContain("### Attention points\n\n- **Risky**: The cache key changes.");
    expect(body).not.toContain("Other agents");
  });
});

describe("when a point took its current form", () => {
  const decision: ManifestAttention = { kind: "decision", text: "Which threshold?", options: ["1000px", "1200px"], choice: "1000px" };
  const risk: ManifestAttention = { level: "risk", text: "Lockfile." };
  const version = (at: string, attention: ManifestAttention[]) => ({ at, data: { version: 1 as const, attention } }) as unknown as Review["manifests"][number];

  it("keeps the date of the first version of the latest run that holds the point, whatever else changes", () => {
    const r = {
      manifests: [
        version("2026-11-20T10:00:00Z", [decision, risk]),
        version("2026-11-21T10:00:00Z", [{ ...risk, text: "Lockfile, reworded." }, decision]),
        version("2026-11-22T10:00:00Z", [{ ...decision, options: ["1000px", "1200px", "1400px"] }]),
      ],
    };
    expect(pointSince(r, pointKey(decision))).toBe("2026-11-20T10:00:00Z");
    expect(pointSince(r, pointKey(risk))).toBe("2026-11-20T10:00:00Z");
    expect(pointSince(r, pointKey({ ...risk, text: "Lockfile, reworded." }))).toBe("2026-11-21T10:00:00Z");
  });

  it("starts again when the choice changes or the point comes back after a version without it", () => {
    const changed = { ...decision, choice: "1200px" };
    const r = { manifests: [version("2026-11-20T10:00:00Z", [decision]), version("2026-11-21T10:00:00Z", [changed]), version("2026-11-22T10:00:00Z", [decision])] };
    expect(pointSince(r, pointKey(changed))).toBe("2026-11-21T10:00:00Z");
    expect(pointSince(r, pointKey(decision))).toBe("2026-11-22T10:00:00Z");
    expect(pointSince({ manifests: [] }, pointKey(decision))).toBeNull();
  });
});
