import { describe, expect, it } from "vitest";
import { alreadyApprovedText, approvalRefusal, decide } from "../src/core/approval.ts";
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
