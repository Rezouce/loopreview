import { describe, expect, it } from "vitest";
import { decide } from "../src/core/approval.ts";
import type { Actor, Participant, Review, Round, Verdict } from "../src/core/model.ts";

const at = (min: number) => new Date(Date.UTC(2026, 10, 20, 10, min)).toISOString();
const human: Actor = { name: "Human", agent: false };

function review(): Review {
  return {
    id: 1,
    uid: "rrrrrrrrrr",
    title: "Export CSV",
    description: "",
    base: "main",
    head: "feat",
    author: { name: "owner", agent: true, pid: "oooooooooo" },
    state: "open",
    maxRounds: 5,
    createdAt: at(0),
    updatedAt: at(0),
    revisions: [{ n: 1, head: "a".repeat(40), base: "b".repeat(40), at: at(0) }],
    threads: [],
    rounds: [],
    manifests: [],
    participants: [{ pid: "oooooooooo", role: "owner", name: "owner", agent: true, joinedAt: at(0) }],
    viewed: {},
    nextId: 1,
  };
}

let clock = 0;
function round(r: Review, author: Actor, o: Partial<Round>): Round {
  const x: Round = {
    id: r.nextId++,
    uid: `u${String(r.nextId).padStart(9, "0")}`,
    author,
    role: "reviewer",
    verdict: "comment",
    body: "",
    at: at(++clock),
    revision: r.revisions.at(-1)!.n,
    threadIds: [],
    commentRefs: [],
    ...o,
  };
  r.rounds.push(x);
  return x;
}

const owner = (r: Review) => r.participants[0]!;
const publish = (r: Review, o: Partial<Round> = {}) => round(r, { name: "owner", agent: true, pid: owner(r).pid }, { role: "author", ...o });

function join(r: Review, name: string, o: Partial<Participant> = {}): Participant {
  const p: Participant = { pid: `p${name.replace(/\W/g, "").padEnd(9, "x").slice(0, 9)}`, role: "reviewer", name, agent: true, joinedAt: at(++clock), ...o };
  r.participants.push(p);
  return p;
}

const verdict = (r: Review, p: Participant, v: Verdict, pub = r.rounds.filter((x) => x.role === "author").at(-1)!, o: Partial<Round> = {}) =>
  round(r, { name: p.name, agent: true, pid: p.pid }, { verdict: v, publication: pub.uid, ...o });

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
    expect(decide(r, { ...none, headLost: true }).notReady).toMatch(/^the branch no longer contains the published head \(aaaaaaaa, reset or rebase/);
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
    expect(decide(r, none).notReady).toContain("the last publication is an architecture review: publish the code");
    publish(r);
    expect(decide(r, none)).toMatchObject({ ready: false, approvedBy: [], notReady: "waiting for approval from reviewer 1" });
  });

  it("stops counting what came before a relaunch, without comparing join dates", () => {
    const r = review();
    publish(r);
    const before = join(r, "reviewer 1");
    verdict(r, before, "approve");
    r.relaunchedAt = at(++clock);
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
    b.stopped = { at: at(++clock), reason: "unreachable" };
    expect(decide(r, none)).toMatchObject({ needsHuman: "no consensus: reviewer 2 is unreachable without approving" });
    expect(decide(r, none).notReady).toContain("reviewer 2 stopped without approving");
    delete b.stopped;
    expect(decide(r, none).needsHuman).toBeNull();
    publish(r);
    verdict(r, a, "changes");
    expect(decide(r, none).needsHuman).toBe("limit of 2 publications reached");
    r.relaunchedAt = at(++clock);
    expect(decide(r, none).needsHuman).toBeNull();
  });
});
