import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, ACCEPTANCE_CRITERION, type Agent, type AgentResult, type Evaluation, type Extract, type FindingSnapshot, type OwnerResponse, type ResponseVerdict } from "../src/core/model.ts";
import { contestations, openPoints, roundPoints, rulingsOf, sortPoints } from "../src/core/rounds.ts";
import { extractHTML, FOLD_LINES, pointPageHTML } from "../src/core/point-page.ts";
import { statusTone } from "../src/core/html.ts";
import { pointsTable } from "../src/cli/main.ts";

const at = (line: number, note = "Here.", commit = "b".repeat(40)): Extract => ({ path: "src/a.ts", lineStart: line, lineEnd: line, side: "head", role: "problem", note, commit, lines: [{ t: "+", o: null, n: line, text: `line ${line}` }] });
const snapshot = (id: string, criterion = "bugs", score = 4): FindingSnapshot => ({ id, evaluation: 1, criterion, score, title: `Point ${id}`, detail: "", fix: "", locations: criterion === "acceptance" ? [] : [at(4)] });
const answer = (point: FindingSnapshot, status: OwnerResponse["status"]): OwnerResponse => ({ finding: point.id, status, text: "Answer.", point, reason: "finding", locations: [] });
const agent = (criteria: string[], result: Partial<AgentResult>): Agent => ({ id: `a${criteria[0]}`, runner: "claude", model: null, criteria, status: "done", submittedAt: null, result: { summary: [], findings: [], context: [], verdicts: [], ...result } });
/** Round 2 of a branch, which answers round 1. */
const round2 = (over: Partial<Evaluation>): Evaluation =>
  ({ id: 2, previous: 1, base: "main", head: "f", baseSha: "a".repeat(40), headSha: "b".repeat(40), intent: "", createdAt: "", createdBy: "", criteria: [ACCEPTANCE_CRITERION, ...DEFAULT_CRITERIA], agents: [], ...over }) as Evaluation;
const verdict = (finding: string, v: ResponseVerdict["verdict"], over: Partial<ResponseVerdict> = {}): ResponseVerdict => ({ finding, criterion: "bugs", verdict: v, note: `Verdict on ${finding}.`, ...over });
const rows = (e: Evaluation) => roundPoints(e)!.map((p) => [p.number, p.id, p.status, p.open]);

describe("the points of a round", () => {
  it("list once an Acceptance item the user accepted that Acceptance raises again, as a new point", () => {
    const accepted = { evaluation: 1, response: answer(snapshot("coverage:intent", "acceptance", 6), "disputed"), byUser: true };
    const low = agent(["acceptance"], { context: [{ item: "coverage:intent", criterion: "acceptance", score: 6, note: "Still missing." }] });
    expect(rows(round2({ agents: [low], settled: [accepted] }))).toEqual([[1, "coverage:intent", "new", true]]);
    // Acceptance scores it 10: it is the user's accepted contestation, closed.
    expect(rows(round2({ agents: [agent(["acceptance"], {})], settled: [accepted] }))).toEqual([[1, "coverage:intent", "accepted by the user", false]]);
    // The round after lists it no more: it was closed in the round before.
    expect(rows(round2({ id: 3, previous: 2, agents: [agent(["acceptance"], {})], settled: [accepted] }))).toEqual([]);
  });

  it("keep open a contestation no reviewer judged, and give another fix the statuses of a contestation", () => {
    const reviewer = (verdicts: ResponseVerdict[]) => agent(["bugs"], { verdicts });
    const disputed = answer(snapshot("1.a1.1"), "disputed");
    const other = answer(snapshot("1.a1.2"), "other_fix");
    expect(rows(round2({ agents: [reviewer([])], responses: [disputed, other] }))).toEqual([
      [1, "1.a1.1", "contested, not checked", true],
      [2, "1.a1.2", "contested, not checked", true],
    ]);
    expect(rows(round2({ agents: [reviewer([verdict("1.a1.1", "agree"), verdict("1.a1.2", "not_fixed")])], responses: [disputed, other] }))).toEqual([
      [1, "1.a1.2", "contested, reviewer disagrees", true],
      [2, "1.a1.1", "contestation accepted", false],
    ]);
    expect(rows(round2({ agents: [reviewer([verdict("1.a1.2", "fixed")])], responses: [other] }))).toEqual([[1, "1.a1.2", "contestation accepted", false]]);
  });

  it("let the user settle a contestation once: one they accepted is none to settle again", () => {
    const accepted = { evaluation: 1, response: answer(snapshot("1.a1.1"), "disputed"), byUser: true };
    const e = round2({ agents: [agent(["bugs"], {})], settled: [accepted], responses: [answer(snapshot("1.a1.2"), "disputed")] });
    const list = roundPoints(e)!;
    expect(list.map((p) => [p.number, p.status])).toEqual([[1, "contested, not checked"], [2, "accepted by the user"]]);
    expect(contestations(e, list).map((p) => p.number)).toEqual([1]);
    expect(() => rulingsOf(e, list, { declined: [2], accepted: [] })).toThrow(/Point 2 of evaluation #2 is no contestation the user may settle \(its contestations: 1\)/);
  });

  it("carry to the next round where the reviewers said a refused fix still fails, at their commit", () => {
    const still = at(9, "Still doubles.", "c".repeat(40));
    const e = round2({ agents: [agent(["bugs"], { verdicts: [verdict("1.a1.1", "not_fixed", { locations: [still] })] })], responses: [answer(snapshot("1.a1.1"), "fixed")] });
    expect(openPoints(e).map((o) => [o.point.id, o.reason, o.point.locations])).toEqual([["1.a1.1", "not_fixed", [still]]]);
    // Its page shows the code before the fix, and where the reviewer says it still fails.
    const page = pointPageHTML(roundPoints(e)![0]!, { project: "p", evaluation: e, count: 1, css: "", icon: "" });
    expect(page).toContain("Before: where the point was");
    expect(page).toMatch(/not fixed<\/span><span class="mut">abugs<\/span>.*Still doubles\..*line 9/s);
  });
});

describe("the sorting of a round's points", () => {
  it("numbers first the points of the agents that handed in first, and sets Acceptance's apart from the reviewers' to fix and minor", () => {
    const low = agent(["acceptance"], { context: [{ item: "coverage:intent", criterion: "acceptance", score: 6, note: "Missing." }] });
    const bugs = agent(["bugs"], { findings: [{ criterion: "bugs", score: 2, title: "Bad", detail: "", fix: "", locations: [at(4)] }, { criterion: "bugs", score: 9, title: "Name", detail: "", fix: "", locations: [at(5)] }] });
    const e = round2({ agents: [low, bugs], previous: undefined });
    const list = roundPoints(e)!;
    // Acceptance ran first: its point keeps number 1, though the reviewers' worst point scores lower.
    expect(list.map((p) => [p.number, p.criterion, p.score])).toEqual([[1, "acceptance", 6], [2, "bugs", 2], [3, "bugs", 9]]);
    // Acceptance ran after the reviewers, at the end of a series: the reviewers' points keep their numbers.
    expect(roundPoints(round2({ agents: [bugs, low], previous: undefined }))!.map((p) => [p.number, p.criterion])).toEqual([[1, "bugs"], [2, "bugs"], [3, "acceptance"]]);
    const sorted = sortPoints(e, list);
    expect(Object.fromEntries(Object.entries(sorted).map(([k, v]) => [k, v.map((p) => p.number)]))).toEqual({ acceptance: [1], toFix: [2], minor: [3], closed: [] });
  });

  it("numbers the reviewers' points to fix before their minor ones, whatever their scores", () => {
    const security = agent(["security"], { findings: [{ criterion: "security", score: 9, title: "Leak", detail: "", fix: "", locations: [at(4)] }] });
    const bugs = agent(["bugs"], { findings: [{ criterion: "bugs", score: 8, title: "Edge", detail: "", fix: "", locations: [at(5)] }] });
    // Security 9 is below its minimum of 10: to fix, before bugs 8, at its minimum.
    expect(roundPoints(round2({ agents: [bugs, security], previous: undefined }))!.map((p) => [p.number, p.criterion, p.score])).toEqual([[1, "security", 9], [2, "bugs", 8]]);
  });

  it("offers in a round of Acceptance alone only Acceptance's contestations to settle", () => {
    const responses = [answer(snapshot("1.a1.1"), "disputed"), answer(snapshot("coverage:intent", "acceptance", 6), "disputed")];
    const low = agent(["acceptance"], { context: [{ item: "coverage:intent", criterion: "acceptance", score: 6, note: "Still missing." }] });
    const alone = round2({ agents: [low], responses });
    expect(contestations(alone, roundPoints(alone)!).map((p) => p.id)).toEqual(["coverage:intent"]);
    const reviewed = round2({ agents: [low, agent(["bugs"], {})], responses });
    expect(contestations(reviewed, roundPoints(reviewed)!).map((p) => p.id)).toEqual(["coverage:intent", "1.a1.1"]);
  });
});

describe("a point's status colour", () => {
  it("is none while new, red while open, green once closed", () => {
    expect(statusTone({ open: true, status: "new" })).toBe("");
    expect(statusTone({ open: true, status: "not fixed" })).toBe("bad");
    expect(statusTone({ open: true, status: "contested, not checked" })).toBe("bad");
    expect(statusTone({ open: false, status: "fixed" })).toBe("ok");
    expect(statusTone({ open: false, status: "accepted by the user" })).toBe("ok");
  });
});

describe("a point's page", () => {
  it("sends to the Request tab for a point of Acceptance, which has no code", () => {
    const e = round2({ agents: [agent(["acceptance"], { context: [{ item: "coverage:intent", criterion: "acceptance", score: 6, note: "Missing." }] })] });
    const page = pointPageHTML(roundPoints(e)![0]!, { project: "p", evaluation: e, count: 1, css: "", icon: "" });
    expect(page).toContain("On the request: the Request tab of the");
    expect(page).not.toContain("Before: where the point was");
  });

  it("folds an extract longer than the limit, and shows a shorter one open", () => {
    const long = (n: number): Extract => ({ ...at(1), lineEnd: n, lines: Array.from({ length: n }, (_, i) => ({ t: " " as const, o: null, n: i + 1, text: `l${i + 1}` })) });
    expect(extractHTML(long(FOLD_LINES + 1))).toContain(`<details class="ext-f"><summary>Show the ${FOLD_LINES + 1} lines</summary>`);
    expect(extractHTML(long(FOLD_LINES))).not.toContain("<details");
  });
});

describe("the table of points", () => {
  it("keeps each point on one row, whatever its title holds", () => {
    const e = round2({ agents: [agent(["bugs"], { findings: [{ criterion: "bugs", score: 3, title: "A | B\nC", detail: "", fix: "", locations: [] }] })] });
    expect(pointsTable(e, roundPoints(e), (n) => `file:///p/${n}.html`)).toBe(
      "| Id | Score | Criterion | Title | Status |\n|---|---|---|---|---|\n| [1](file:///p/1.html) | 3 | No new bugs | A \\| B C | new |\n",
    );
    expect(pointsTable(e, null, String)).toBe("No points yet: the reviewers are still at work.\n");
  });
});
