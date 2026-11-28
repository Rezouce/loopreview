import { describe, expect, it } from "vitest";
import { alreadyApprovedText, approvalRefusal, decide, orphanFixes, toVerifyThreads } from "../src/core/approval.ts";
import type { Actor, Kind, Review, Thread, ThreadStatus } from "../src/core/model.ts";
import { at, human, join, publish, review, round, tick, verdict } from "./review-fixture.ts";

const none = { blocking: 0, disputed: 0, unpublished: 0 };

describe("approval rule (decide)", () => {
  it("waits for every counted reviewer, and a comment does not replace a verdict", () => {
    const r = review();
    publish(r);
    expect(decide(r, none)).toMatchObject({ ready: false, notReady: "no reviewer" });
    const a = join(r, "reviewer 1");
    const b = join(r, "checker");
    expect(decide(r, none).notReady).toBe("waiting for approval from reviewer 1, checker");
    verdict(r, a, "approve");
    verdict(r, b, "changes");
    verdict(r, b, "comment");
    expect(decide(r, none)).toMatchObject({ ready: false, approvedBy: ["reviewer 1"], notReady: "checker requests changes" });
    expect(decide(r, none).reviewers.map((x) => x.verdict)).toEqual(["approve", "changes"]);
    verdict(r, b, "approve");
    expect(decide(r, none)).toMatchObject({ ready: true, notReady: null, approvedBy: ["reviewer 1", "checker"], needsHuman: null });
    expect(decide(r, { ...none, blocking: 1, disputed: 1 }).notReady).toBe("1 blocking thread; 1 disputed thread");
  });

  it("only counts verdicts on the last publication", () => {
    const r = review();
    const first = publish(r);
    const a = join(r, "reviewer 1");
    verdict(r, a, "approve", first);
    publish(r);
    expect(decide(r, none)).toMatchObject({ ready: false, approvedBy: [], notReady: "waiting for approval from reviewer 1" });
    verdict(r, a, "approve");
    expect(decide(r, none).ready).toBe(true);
  });

  it("lets the last human verdict win, except over what blocks in every case", () => {
    const r = review();
    publish(r);
    const a = join(r, "reviewer 1");
    verdict(r, a, "changes");
    round(r, human, { verdict: "approve" });
    expect(decide(r, { ...none, blocking: 2 })).toMatchObject({ ready: true, approvedBy: ["Human"] });
    expect(decide(r, { ...none, unpublished: 1 }).notReady).toBe("1 commit not yet published by the owner");
    expect(decide(r, { ...none, headLost: true }).notReady).toMatch(/^the branch no longer contains the reviewed commit \(aaaaaaaa, reset or rebase/);
    verdict(r, a, "approve");
    round(r, human, { verdict: "changes" });
    expect(decide(r, none)).toMatchObject({ ready: false, notReady: "Human (human) requested changes", approvedBy: ["reviewer 1"] });
    r.state = "closed";
    expect(decide(r, none).notReady).toBe("the review is closed; Human (human) requested changes");
  });

  it("keeps fixes to verify blocking, even after the human's approve", () => {
    const r = review();
    publish(r);
    const a = join(r, "reviewer 1");
    verdict(r, a, "approve");
    round(r, human, { verdict: "approve" });
    expect(decide(r, { ...none, blocking: 2, toVerify: 2 })).toMatchObject({ ready: false, notReady: "2 fixes to verify", needsHuman: null });
    expect(decide(r, { ...none, blocking: 1, toVerify: 1 }).reasons).toEqual([{ code: "to-verify", text: "1 fix to verify" }]);
    expect(decide(r, none).ready).toBe(true);
  });

  it("tells open blocking threads from fixes to verify without a human verdict", () => {
    const r = review();
    publish(r);
    verdict(r, join(r, "reviewer 1"), "approve");
    expect(decide(r, { ...none, blocking: 3, toVerify: 1 }).notReady).toBe("2 blocking threads; 1 fix to verify");
  });

  it("reads the human's create-PR choice from their approval, false when missing", () => {
    const r = review();
    publish(r);
    round(r, human, { verdict: "approve" });
    expect(decide(r, none).createPrWhenReady).toBe(false);
    round(r, human, { verdict: "approve", body: "ok", createPrWhenReady: true });
    expect(decide(r, none).createPrWhenReady).toBe(true);
    round(r, human, { verdict: "changes", createPrWhenReady: true });
    expect(decide(r, none).createPrWhenReady).toBe(false);
  });

  it("never counts an architecture verdict for the code", () => {
    const r = review();
    const arch = publish(r, { scope: "architecture" });
    const a = join(r, "reviewer 1");
    verdict(r, a, "approve", arch, { scope: "architecture" });
    round(r, human, { verdict: "approve", scope: "architecture" });
    expect(decide(r, none)).toMatchObject({ ready: false, approvedBy: ["reviewer 1"] });
    expect(decide(r, none).notReady).toContain("the published version is up for an architecture review only: publish the code");
    publish(r);
    expect(decide(r, none)).toMatchObject({ ready: false, approvedBy: [], notReady: "waiting for approval from reviewer 1" });
  });

  it("stops counting what came before a relaunch, without comparing join dates", () => {
    const r = review();
    publish(r);
    const before = join(r, "reviewer 1");
    verdict(r, before, "approve");
    r.relaunchedAt = tick();
    before.stopped = { at: r.relaunchedAt, reason: "relaunched" };
    const late = join(r, "reviewer 2", { joinedAt: at(0), knownRelaunch: r.relaunchedAt });
    const unaware = join(r, "reviewer 3");
    expect(decide(r, none).reviewers.map((x) => [x.name, x.counted])).toEqual([["reviewer 1", false], ["reviewer 2", true], ["reviewer 3", false]]);
    expect(decide(r, none)).toMatchObject({ approvedBy: [], notReady: "waiting for approval from reviewer 2" });
    publish(r);
    verdict(r, late, "approve");
    verdict(r, unaware, "changes");
    expect(decide(r, none)).toMatchObject({ ready: true, approvedBy: ["reviewer 2"] });
  });

  it("asks the human to decide on a disputed thread, a reviewer who gave up, or the round limit", () => {
    const r = review();
    r.maxRounds = 2;
    publish(r);
    const a = join(r, "reviewer 1");
    const b = join(r, "reviewer 2");
    verdict(r, a, "changes");
    expect(decide(r, { ...none, disputed: 1 }).needsHuman).toBe("1 disputed thread to decide");
    b.stopped = { at: tick(), reason: "unreachable" };
    expect(decide(r, none)).toMatchObject({ needsHuman: "no consensus: reviewer 2 is unreachable without approving" });
    expect(decide(r, none).notReady).toContain("reviewer 2 stopped without approving");
    delete b.stopped;
    expect(decide(r, none).needsHuman).toBeNull();
    publish(r);
    verdict(r, a, "changes");
    expect(decide(r, none).reviewers.map((x) => x.rounds)).toEqual([2, 0]);
    expect(decide(r, none).needsHuman).toBeNull();
    verdict(r, b, "changes");
    verdict(r, b, "changes");
    expect(decide(r, none).needsHuman).toBe("round limit reached: reviewer 1, reviewer 2 used their 2 rounds without approving");
    verdict(r, b, "approve");
    expect(decide(r, none).needsHuman).toBe("round limit reached: reviewer 1 used its 2 rounds without approving");
    r.maxRounds = 3;
    expect(decide(r, none).needsHuman).toBeNull();
    r.maxRounds = 2;
    r.relaunchedAt = tick();
    expect(decide(r, none).needsHuman).toBeNull();
  });

  it("gives every reviewer its rounds back when the human requests changes, not when the human comments or approves", () => {
    const r = review();
    r.maxRounds = 2;
    publish(r);
    const a = join(r, "reviewer 1");
    verdict(r, a, "changes");
    verdict(r, a, "changes");
    expect(decide(r, none).needsHuman).toBe("round limit reached: reviewer 1 used its 2 rounds without approving");
    round(r, human, { verdict: "comment", revision: 1 });
    expect(decide(r, none).reviewers.map((x) => x.rounds)).toEqual([2]);
    round(r, human, { verdict: "changes", revision: 1 });
    expect(decide(r, none).reviewers.map((x) => x.rounds)).toEqual([0]);
    expect(decide(r, none).needsHuman).toBeNull();
    publish(r);
    verdict(r, a, "changes");
    expect(decide(r, none).reviewers.map((x) => x.rounds)).toEqual([1]);
  });

  it("counts the rounds of each reviewer on their own, whatever the number of publications", () => {
    const r = review();
    r.maxRounds = 2;
    for (let i = 0; i < 4; i++) publish(r);
    const a = join(r, "reviewer 1");
    verdict(r, a, "changes");
    expect(decide(r, none)).toMatchObject({ needsHuman: null });
    expect(decide(r, none).reviewers[0]!.rounds).toBe(1);
    publish(r);
    const b = join(r, "reviewer 2");
    verdict(r, a, "changes");
    verdict(r, b, "changes");
    expect(decide(r, none).reviewers.map((x) => x.rounds)).toEqual([2, 1]);
    expect(decide(r, none).needsHuman).toBeNull();
  });
});

describe("readiness reasons", () => {
  it("gives each reason a code, and joins their texts into notReady", () => {
    const r = review();
    publish(r);
    const a = join(r, "reviewer 1");
    const b = join(r, "reviewer 2");
    const c = join(r, "reviewer 3");
    verdict(r, a, "changes");
    c.stopped = { at: tick(), reason: "stopped" };
    const d = decide(r, { blocking: 1, disputed: 1, unpublished: 2, headLost: true });
    expect(d.reasons.map((x) => x.code)).toEqual(["stopped", "changes", "waiting", "blocking", "disputed", "head-lost", "unpublished"]);
    expect(d.notReady).toBe(d.reasons.map((x) => x.text).join("; "));
    expect(d.reasons.find((x) => x.code === "waiting")?.text).toBe(`waiting for approval from ${b.name}`);
    r.state = "closed";
    publish(r, { scope: "architecture" });
    expect(decide(r, none).reasons.map((x) => x.code)).toEqual(["closed", "stopped", "waiting", "architecture"]);
    publish(r);
    round(r, human, { verdict: "changes" });
    expect(decide(r, none).reasons.map((x) => x.code)).toEqual(["closed", "human-changes"]);
    expect(decide(review(), none).reasons).toEqual([{ code: "no-reviewer", text: "no reviewer" }]);
  });
});

describe("approval preconditions (approvalRefusal)", () => {
  const ok: Parameters<typeof approvalRefusal>[0] = { id: 3, publications: 2, seen: 2, architecture: false, approver: null, me: "Human Test", drafts: 0 };
  const code = (o: Partial<typeof ok>) => approvalRefusal({ ...ok, ...o })?.code ?? null;

  it("accepts the last code publication without drafts", () => {
    expect(approvalRefusal(ok)).toBeNull();
  });

  it("refuses without a publication, on an unknown or stale one, on an architecture one, once approved, and with drafts, in that order", () => {
    expect(code({ publications: 0, seen: null, architecture: true, drafts: 1 })).toBe("no-publication");
    expect(code({ seen: null, drafts: 1 })).toBe("unknown-publication");
    expect(approvalRefusal({ ...ok, seen: 1, architecture: true })).toEqual({
      code: "stale-publication",
      text: "The owner has published a new version since you loaded the page: reload it and review the new version before approving.",
    });
    expect(code({ architecture: true, drafts: 1 })).toBe("architecture");
    expect(approvalRefusal({ ...ok, approver: "Human Test", drafts: 1 })).toEqual({ code: "already-approved", text: "You have already approved the published version." });
    expect(approvalRefusal({ ...ok, approver: "Alice" })?.text).toBe("Alice (human) has already approved the published version.");
    expect(alreadyApprovedText("Human Test", "Human Test", 0)).toBe("You have already approved this review.");
    expect(approvalRefusal({ ...ok, drafts: 1 })?.text).toContain("You have 1 draft: send it");
    expect(approvalRefusal({ ...ok, drafts: 2 })?.text).toContain("You have 2 drafts: send them");
  });
});

describe("fixes to verify", () => {
  const thread = (id: number, author: Actor, o: { kind?: Kind; status?: ThreadStatus; draft?: boolean } = {}): Thread => ({
    id,
    uid: "",
    path: "a.ts",
    side: "new",
    start: 1,
    end: 1,
    revision: 1,
    sha: "a".repeat(40),
    snippet: [],
    kind: o.kind ?? "suggest",
    status: o.status ?? "fixed",
    draft: o.draft ?? false,
    author,
    comments: [],
    createdAt: at(0),
  });
  const actor = (r: Review, name: string): Actor => {
    const p = r.participants.find((x) => x.name === name)!;
    return { name: p.name, agent: true, pid: p.pid };
  };

  it("counts fixed threads of any kind, except drafts and those of a removed reviewer", () => {
    const r = review();
    join(r, "works");
    join(r, "gone", { stopped: { at: at(1), reason: "removed" } });
    r.threads = [
      thread(1, actor(r, "works")),
      thread(2, actor(r, "works"), { kind: "fix" }),
      thread(3, actor(r, "works"), { status: "open", kind: "fix" }),
      thread(4, actor(r, "works"), { draft: true }),
      thread(5, actor(r, "gone")),
    ];
    expect(toVerifyThreads(r).map((t) => t.id)).toEqual([1, 2]);
  });

  it("names the fixes no agent will verify: author stopped, relaunched, at its round limit, or the human", () => {
    const r = review();
    r.maxRounds = 1;
    publish(r);
    join(r, "active");
    const limited = join(r, "limited");
    verdict(r, limited, "changes");
    join(r, "works", { stopped: { at: at(1), reason: "stopped" } });
    join(r, "old", { stopped: { at: at(1), reason: "relaunched" } });
    join(r, "gone", { stopped: { at: at(1), reason: "removed" } });
    r.threads = [
      thread(1, actor(r, "active")),
      thread(2, actor(r, "works")),
      thread(3, actor(r, "old")),
      thread(4, actor(r, "gone")),
      thread(5, human),
      thread(6, actor(r, "limited")),
    ];
    expect(orphanFixes(r).map((x) => [x.thread.id, x.author, x.reason])).toEqual([
      [2, "works", "stopped"],
      [3, "old", "relaunched"],
      [5, "Human", "human"],
      [6, "limited", "round-limit"],
    ]);
    // Raising the limit gives the reviewer its rounds back: it verifies the fix itself.
    r.maxRounds = 2;
    expect(orphanFixes(r).map((x) => x.thread.id)).toEqual([2, 3, 5]);
  });
});
