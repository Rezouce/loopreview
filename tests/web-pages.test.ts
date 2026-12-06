import { ALL_CRITERIA } from "../src/core/scores.ts";
import { describe, expect, it, vi } from "vitest";
import { fileGood, fileHTML, findingBox, focusOf, type CodeOptions } from "../web/code.ts";
import type { Scored } from "../web/shell.ts";
import { diagramSVG } from "../web/diagram.ts";
import { agentsLine, reviewHTML, type ReviewState } from "../web/review.ts";
import { followEvidenceLink, renderRequest, requestHTML } from "../web/request.ts";
import { splitHTML } from "../web/split.ts";
import { parseRoute, showRoute } from "../web/route.ts";
import type { Change, Split, SplitChunk } from "../src/core/chunks.ts";
import { ACCEPTANCE_CRITERION, DEFAULT_CRITERIA } from "../src/core/model.ts";
import { validateManifest } from "../src/core/manifest.ts";
import type { Agent, AgentResult, DiffLine, EvalFile, Evaluation, Finding, FixedPoint, OwnerResponse, Part, VerdictRef } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import type { CriterionScore, ReviewPoint } from "../src/core/scores.ts";
import { placePoints } from "../src/core/places.ts";

const add = (n: number, text = `zz${n}`): DiffLine => ({ t: "+", o: null, n, text });

describe("the Code tab", () => {
  const part = (id: string, from: number): Part => ({ id, path: "a.ts", lines: [from, from + 1, from + 2].map((n) => add(n)) });
  const criterionScore = (score: number): CriterionScore => ({ criterion: "bugs", score });
  const scored = (parts: [Part, number][]): Scored => ({
    file: { path: "a.ts", oldPath: "a.ts", status: "modified", additions: 9, deletions: 0, skipped: null, parts: parts.map(([p]) => p) },
    index: 0,
    parts: parts.map(([p, s]) => ({ part: p, score: s, scores: [criterionScore(s)], loweredBy: [], showing: [] })),
    fileLevelPoints: [],
    score: Math.min(...parts.map(([, s]) => s)),
  });
  const finding = (over: Partial<ReviewPoint>): ReviewPoint => ({ minimum: 8, agent: "a1", id: "1.a1.1", path: "a.ts", criterion: "bugs", score: 3, lineStart: null, lineEnd: null, version: "head", title: "T", detail: "", fix: "", ...over });
  const o = (over: Partial<CodeOptions> = {}): CodeOptions => ({ lens: ALL_CRITERIA, fold: true, foldAt: 9, weakOnly: false, weakAt: 8, shown: new Map(), ...over });
  const base = scored([[part("P1", 1), 10], [part("P2", 10), 9], [part("P3", 20), 5]]);
  const fileScoredByItsWorstPoints = (points: ReviewPoint[] = []): Scored => {
    const placed = placePoints([base.file], points);
    return {
      ...base,
      parts: base.parts.map((x) => {
        const on = placed.lowering.get(x.part.id) ?? [];
        const score = Math.min(x.score!, ...on.map((p) => p.score));
        return { ...x, loweredBy: on, showing: placed.shownIn.get(x.part.id) ?? [], score, scores: [criterionScore(score)] };
      }),
    };
  };
  const folded = (html: string) => [...html.matchAll(/class="part folded" id="part-(P\d+)"/g)].map((m) => m[1]);

  it("folds the parts scored at or above the mark, unless opened or a finding there scores below it", () => {
    expect(folded(fileHTML(fileScoredByItsWorstPoints(), o(), ["bugs"], new Set()))).toEqual(["P1", "P2"]);
    expect(folded(fileHTML(fileScoredByItsWorstPoints(), o({ foldAt: 10 }), ["bugs"], new Set()))).toEqual(["P1"]);
    expect(folded(fileHTML(fileScoredByItsWorstPoints(), o(), ["bugs"], new Set(["P1"])))).toEqual(["P2"]);
    expect(folded(fileHTML(fileScoredByItsWorstPoints([finding({ lineStart: 10, score: 4 })]), o(), ["bugs"], new Set()))).toEqual(["P1"]);
    expect(folded(fileHTML(fileScoredByItsWorstPoints(), o({ fold: false }), ["bugs"], new Set()))).toEqual([]);
    // A point at 9 under a minimum of 10 blocks: its part stays open, coloured short of green.
    const blocking = fileHTML(fileScoredByItsWorstPoints([finding({ lineStart: 10, score: 9, minimum: 10 })]), o(), ["bugs"], new Set());
    expect(folded(blocking)).toEqual(["P1"]);
    expect(blocking).toContain('<div class="part" id="part-P2" style="--h:45">');
    // The file list colours the file's score as its heading does.
    const twoAt4 = { ...fileScoredByItsWorstPoints([finding({ lineStart: 20, score: 4, minimum: 8 }), finding({ id: "1.a1.2", criterion: "security", lineStart: 21, score: 4, minimum: 10 })]), score: 4 };
    expect(fileGood(twoAt4, ALL_CRITERIA)).toBe(10);
    // Under a lens, only its criterion's points count.
    expect(fileGood(twoAt4, "bugs")).toBe(8);
    expect(fileGood(fileScoredByItsWorstPoints(), ALL_CRITERIA)).toBeUndefined();
  });

  it("shows a finding under the last line it points at, and one with no line under its part", () => {
    const html = fileHTML(fileScoredByItsWorstPoints([finding({ lineStart: 20, lineEnd: 21, title: "Ranged" }), finding({ lineStart: 21, lineEnd: 25, title: "Whole part" })]), o(), ["bugs"], new Set());
    const at = (s: string) => html.indexOf(s);
    expect(at("zz21")).toBeLessThan(at("Ranged"));
    expect(at("Ranged")).toBeLessThan(at("zz22"));
    expect(html).toMatch(/class="part-f">.*Whole part/s);
    // Under another criterion's lens, the finding is not shown.
    expect(fileHTML(fileScoredByItsWorstPoints([finding({ lineStart: 20, title: "Ranged" })]), o({ lens: "security" }), ["security"], new Set())).not.toContain("Ranged");
  });

  it("folds a finding to its title, and opens the one the reader chose with its problem, fix and the next one", () => {
    const x = finding({ id: "1.a1.2", title: "Wrong <factor>", detail: "Doubles.", fix: "Triple it." });
    expect(findingBox(x)).toMatch(/^<details class="finding" id="f-1\.a1\.2"[^>]*>/);
    const open = findingBox(x, { id: "1.a1.2", place: "2 of 3 to fix", prev: "1.a1.1", next: null });
    expect(open).toMatch(/^<details class="finding focus" id="f-1\.a1\.2"[^>]*open>/);
    expect(open).toContain("Wrong &lt;factor&gt;");
    expect(open).toContain(">Problem</span><div>Doubles.</div>");
    expect(open).toContain(">Fix</span><div>Triple it.</div>");
    expect(open).toContain('href="#finding/1.a1.1">‹ Previous</a>');
    expect(open).toContain('href="#review">Back to the review</a>');
    // The lines it points at stand out.
    const html = fileHTML(fileScoredByItsWorstPoints([finding({ id: "1.a1.2", lineStart: 21, lineEnd: 21 })]), o(), ["bugs"], new Set(), { id: "1.a1.2", place: "", prev: null, next: null });
    expect(html.match(/class="ln add hit/g)).toHaveLength(1);
  });
});

/** An evaluation whose agent a1 on bugs found these, and answered these responses. */
const evaluation = (found: Partial<Finding>[], over: Partial<Evaluation> = {}, verdicts: { finding: string; verdict: string; note?: string }[] = []): Evaluation =>
  ({
    id: 2,
    agents: [
      {
        id: "a1",
        runner: "claude",
        model: "opus",
        effort: "low",
        criteria: ["bugs"],
        status: "done",
        result: {
          summary: [{ criterion: "bugs", score: 5, summary: "" }],
          findings: found.map((x) => ({ path: "a.ts", criterion: "bugs", score: 5, lineStart: 1, lineEnd: 1, version: "head", title: "T", detail: "", fix: "", ...x })),
          context: [],
          verdicts: verdicts.map((v) => ({ criterion: "bugs", note: `Note on ${v.finding}`, ...v })),
        },
      },
    ],
    criteria: DEFAULT_CRITERIA,
    ...over,
  }) as unknown as Evaluation;

const aFile: EvalFile = { path: "a.ts", oldPath: "a.ts", status: "modified", additions: 1, deletions: 0, skipped: null, parts: [] };

describe("the Review tab", () => {
  const st = (over: Partial<ReviewState> = {}): ReviewState => ({ minor: false, contested: false, fixed: false, ...over });
  const point = (n: number, title: string) => ({ id: `1.a1.${n}`, evaluation: 1, criterion: "bugs", score: 3, title, detail: "Its detail.", path: "a.ts", lineStart: 2, lineEnd: 2, version: "head" as const });
  const review = (e: Evaluation, s: ReviewState, fixed: FixedPoint[] = []) => reviewHTML(e, s, fixed, [aFile]);
  const response = (n: number, status: OwnerResponse["status"], contest: string | null): OwnerResponse => ({
    finding: `1.a1.${n}`, status, text: `Answer <${n}>`, point: point(n, `Point ${n}`), reason: "finding", contest,
  });

  it("says no review has run before the agents are chosen, nor while only Acceptance has", () => {
    expect(review({ id: 1, agents: [] } as unknown as Evaluation, st())).toContain("No review yet");
    const job = evaluation([], { agents: [{ id: "a1", runner: "claude", model: null, criteria: ["acceptance"], status: "done", result: { summary: [{ criterion: "acceptance", score: 7, summary: "One evidence item fails." }], findings: [], context: [] } }] } as never);
    expect(review(job, st())).toContain("Acceptance runs first");
  });

  it("colours a point against its criterion's minimum: a bugs point at 8 under a minimum of 10 is not green", () => {
    const strict = DEFAULT_CRITERIA.map((c) => (c.id === "bugs" ? { ...c, minimum: 10 } : c));
    const html = review(evaluation([{ score: 8, title: "Strict" }], { criteria: strict }), st());
    expect(html).toContain("below their criterion's minimum: bugs 10");
    expect(html).toMatch(/<a class="row2" style="--h:40"[^>]*><span class="sc s" style="--h:40">8<\/span>/);
  });

  it("lists every point to fix, the worst first, and folds the minor ones", () => {
    const e = evaluation([{ score: 4, title: "Bad" }, { score: 7, title: "Meh" }, { score: 8, title: "Nit" }, { score: 6, path: null, title: "No test", detail: "Untested.", fix: "Test it." }]);
    const html = review(e, st());
    expect(html).toContain('<span class="n r">3</span>to fix');
    expect(html).toContain('<span class="n m">1</span>minor');
    expect(html).toContain('href="#finding/2.a1.1"');
    expect(html.indexOf("Bad")).toBeLessThan(html.indexOf("No test"));
    expect(html.indexOf("No test")).toBeLessThan(html.indexOf("Meh"));
    // A point with no place in the code opens on the Review tab.
    expect(html).toMatch(/<details class="row2d"[^>]*><summary class="row2">.*No test.*whole change.*>Fix<\/span><div>Test it\.<\/div>/s);
    expect(html).toContain("<h2>To fix</h2><span class=\"mut\">below their criterion's minimum: bugs 8</span>");
    expect(html).toContain("minimum, optional to fix · 1");
    expect(html).not.toContain("Nit");
    expect(review(e, st({ minor: true }))).toContain("Nit");
  });

  it("shows nothing of the previous rounds but the fixes not accepted and this round's contestations", () => {
    const e = evaluation(
      [],
      {
        previous: 1,
        responses: [response(1, "fixed", null), response(2, "fixed", null), response(3, "disputed", "C1")],
        settled: [{ evaluation: 0, contest: "C4", point: point(9, "Old point"), text: "By design." }],
      },
      [{ finding: "1.a1.1", verdict: "fixed" }, { finding: "1.a1.2", verdict: "not_fixed", note: "Still doubles." }, { finding: "1.a1.3", verdict: "disagree" }],
    );
    const html = review(e, st({ contested: true }));
    expect(html).not.toContain("Point 1");
    expect(html).toMatch(/Point 2.*fix not accepted.*>Still<\/span><div>Still doubles\.<\/div>/s);
    expect(html).toContain("<span class=\"n r\">1</span>to fix");
    expect(html).toMatch(/id="contest-C1".*Point 3.*reviewer disagrees.*Answer &lt;3&gt;/s);
    expect(html).toContain("The reviewers did not agree: the owner answers again in the next round, unless you settle one when you ask for it (C1): refuse it (the owner fixes it) or accept it.");
    expect(html).not.toContain("Old point");
    expect(review(e, st())).not.toContain("Point 3");
  });

  it("lists the points fixed over the rounds, folded, newest first, with how and the reviewers' verdicts", () => {
    const fixedOne = (round: number, r: OwnerResponse, verdicts: VerdictRef[], acceptedByUser = false): FixedPoint => ({ round, evaluation: round, response: r as FixedPoint["response"], verdicts, acceptedByUser });
    const acceptance: OwnerResponse = { ...response(4, "fixed", null), finding: "coverage:intent", point: { ...point(4, "The acceptance criteria cover the intent"), id: "coverage:intent", criterion: "acceptance", score: 6 } };
    const fixed = [
      fixedOne(3, response(1, "other_fix", "C1"), []),
      fixedOne(2, response(2, "fixed", null), [{ agent: "a1", verdict: "fixed", note: "Checked f(2)." }]),
      fixedOne(2, acceptance, [{ agent: "a2", verdict: "fixed", note: "" }]),
    ];
    const e = evaluation([]);
    // A first round has fixed nothing.
    expect(review(e, st())).not.toContain(">Fixed<");
    const html = review(e, st(), fixed);
    expect(html).toContain('<span class="n m">3</span>fixed');
    expect(html).toMatch(/<h2 class="mut">Fixed<\/h2><span class="mut">over the rounds, newest first · 3<\/span>/);
    expect(html).not.toContain("Point 2");
    const open = review(e, st({ fixed: true }), fixed);
    expect(open.indexOf("Point 1")).toBeLessThan(open.indexOf("Point 2"));
    expect(open).toMatch(/round 3<\/span>.*Point 1.*not checked.*>Where<\/span><div>a\.ts:2<\/div>.*>Problem<\/span><div>Its detail\.<\/div>.*>Other fix<\/span><div>Answer &lt;1&gt;<\/div>/s);
    expect(open).toMatch(/round 2<\/span>.*Point 2.*fix confirmed.*>Fixed<\/span><div>Answer &lt;2&gt;<\/div>.*>fix confirmed<\/span><div>Checked f\(2\)\.<\/div>/s);
    expect(open).toMatch(/round 2<\/span>.*The acceptance criteria cover the intent.*fix confirmed/s);
    const accepted = review(e, st({ fixed: true }), [fixedOne(2, response(1, "other_fix", "C1"), [{ agent: "a1", verdict: "not_fixed", note: "" }], true)]);
    expect(accepted).toMatch(/Point 1.*accepted by the user<\/span><span class="tag bad">not fixed/s);
    // The fixes show before the review has run too.
    expect(review({ id: 1, agents: [], criteria: [] } as unknown as Evaluation, st(), fixed)).toContain(">Fixed<");
  });

  it("groups identical reviewers in one line", () => {
    const one = evaluation([]).agents[0]!;
    const e = { agents: [one, { ...one, id: "a2" }, { ...one, id: "a3", runner: "codex", model: null, effort: "high", status: "waiting" } as Agent] } as Evaluation;
    expect(agentsLine(e)).toBe("3 agents · 2 × Claude Code · opus · reasoning low, 1 × Codex · reasoning high · 1 still at work");
    expect(agentsLine({ agents: [one] } as Evaluation)).toBe("1 agent · Claude Code · opus · reasoning low");
  });

  it("moves from one point to the next in the order of the Review tab, counted as the Review tab counts them", () => {
    const e = evaluation([{ score: 4 }, { score: 2 }, { score: 3, path: null }, { score: 6 }, { score: 9 }]);
    expect(focusOf(e, "2.a1.2", [aFile])).toEqual({ id: "2.a1.2", place: "1 of 4 to fix", prev: null, next: "2.a1.1" });
    expect(focusOf(e, "2.a1.1", [aFile])).toMatchObject({ place: "3 of 4 to fix", prev: "2.a1.2", next: "2.a1.4" });
    expect(focusOf(e, "2.a1.4", [aFile])).toMatchObject({ place: "4 of 4 to fix", prev: "2.a1.1", next: null });
    expect(focusOf(e, "2.a1.5", [aFile])).toMatchObject({ place: "1 of 1 minor" });
  });
});

describe("the Request tab", () => {
  const manifest = validateManifest({
    intent: { request: "Let readers <comment>.", link: "https://tracker.example/ABC-1", why: "Readers write to support instead.", context: "About 300 comments a week." },
    acceptance_criteria: [
      { id: "post", what: "A reader comments under an article" },
      { id: "empty", what: "An empty comment is refused" },
    ],
    invariants: [{ id: "anon", what: "A reader who is not signed in still sees the article", why: "Most readers never sign in." }],
    decisions: [
      { id: "order", what: "Comments are listed oldest first", why: "Product agreed.", departs: true },
      { id: "db", what: "Comments go in the existing database", why: "Nothing new to deploy." },
    ],
    evidence: [
      { id: "page", proves: ["post", "anon"], how: "npm run dev\nopen /articles/1", expect: "The comment under the text" },
      { id: "empty", proves: ["empty"], how: "npm test", expect: "The test passes" },
    ],
  }).manifest!;
  const page = (result: AgentResult | null, over: object = {}): PageData =>
    ({
      project: "p",
      writtenAt: "",
      view: {
        evaluation: {
          id: 3, base: "main", head: "f", intent: "", createdAt: new Date().toISOString(), createdBy: "me",
          criteria: [ACCEPTANCE_CRITERION, ...DEFAULT_CRITERIA], manifest,
          agents: result ? [{ id: "a1", runner: "claude", model: null, criteria: ["acceptance"], status: "done", result }] : [],
          ...over,
        },
        files: [], commits: [], earlier: [],
      },
    }) as unknown as PageData;
  const judged: AgentResult = {
    summary: [{ criterion: "acceptance", score: 5, summary: "An empty comment is saved." }],
    findings: [], verdicts: [],
    context: [
      { item: "decision:order", criterion: "acceptance", score: 10, note: "" },
      { item: "decision:db", criterion: "acceptance", score: 10, note: "" },
      { item: "coverage:intent", criterion: "acceptance", score: 7, note: "Nothing checks a too long comment. Add a criterion." },
      { item: "acceptance_criterion:post", criterion: "acceptance", score: 10, note: "" },
      { item: "acceptance_criterion:empty", criterion: "acceptance", score: 3, note: "An empty comment is saved." },
      { item: "invariant:anon", criterion: "acceptance", score: 10, note: "" },
      { item: "evidence:page", criterion: "acceptance", score: 10, note: "" },
      { item: "evidence:empty", criterion: "acceptance", score: 3, note: "The test fails: an empty comment is saved." },
    ],
    runs: [
      { evidence: "page", result: "pass", output: "", media: ["a1-run-1-page.png"] },
      { evidence: "empty", result: "fail", output: "Expected 400, received 201", media: [] },
    ],
  };

  it("shows the intent, the acceptance criteria, the invariants, the decisions and the evidence in this order, not run before Acceptance", () => {
    const html = requestHTML(page(null), new Map());
    expect(html).toContain('<a href="#request" class="on" aria-current="page">Request</a>');
    const sections = ["Intent", "Acceptance criteria", "Invariants", "Decisions", "Evidence"].map((s) => html.indexOf(`<div class="sect">${s}</div>`));
    expect(sections.every((at) => at > 0)).toBe(true);
    expect([...sections].sort((a, b) => a - b)).toEqual(sections);
    expect(html).toContain("Let readers &lt;comment&gt;.");
    expect(html).toContain('From <a href="https://tracker.example/ABC-1"');
    expect(html).toContain('<span class="lk">Why</span><div>Readers write to support instead.</div>');
    expect(html).toContain('<span class="lk">Context</span><div>About 300 comments a week.</div>');
    expect(html).toContain("Acceptance · not run yet");
    // A decision that departs from the intent is marked; the others are not.
    expect(html).toMatch(/data-item="decision:order">\s*<summary><b>Comments are listed oldest first<\/b><span class="tag warn">departs from the intent<\/span><\/summary>\s*<div class="mbody"><div class="crow"><span class="lk">Why<\/span><div>Product agreed\.<\/div>/);
    expect(html).toMatch(/<b>Comments go in the existing database<\/b><\/summary>/);
    // Each criterion and invariant shows the evidence that proves it, with its run.
    expect(html).toMatch(/data-item="invariant:anon">.*?<span class="lk">Why<\/span><div>Most readers never sign in\.<\/div><\/div><div class="proofs"><div class="proof"><div class="proof-h"><span class="st claimed">not run yet<\/span><span class="mut">Evidence expects<\/span><a href="#request" data-goto="evidence-page"><b>The comment under the text<\/b><\/a>/s);
    // It leads to that evidence item, further down the tab.
    expect(html).toContain('<div class="proof" id="evidence-page"><div class="proof-h"><span class="st claimed">not run yet</span><span class="mut">Expects</span><b>The comment under the text</b>');
    expect(html).toContain('<pre class="how">npm run dev\nopen /articles/1</pre>');
    expect(html).toContain('<span class="lk">Proves</span><span>A reader comments under an article<br>A reader who is not signed in still sees the article</span>');
    expect(html.match(/<span class="st claimed">not run yet<\/span>/g)).toHaveLength(5);
    expect(html).not.toContain("Criteria cover it");
    // With no decision, the change does what was asked; with no invariant, nothing must keep working.
    expect(requestHTML(page(null, { manifest: { ...manifest, decisions: [] } }), new Map())).toContain("Done as requested: the owner reports no decision of their own.");
    expect(requestHTML(page(null, { manifest: { ...manifest, invariants: [] } }), new Map())).toContain("The owner names nothing the change must keep working.");
    // A departure with the requester's agreement shows it; one Acceptance could not check waits for the user.
    const agreed = { ...manifest, decisions: [{ ...manifest.decisions[0]!, agreed: "Fine by me, on the ticket" }] };
    expect(requestHTML(page(null, { manifest: agreed }), new Map())).toContain('<span class="lk">Agreed</span><div>Fine by me, on the ticket</div>');
    const left = requestHTML(page({ summary: [{ criterion: "acceptance", score: 10, summary: "" }], findings: [], verdicts: [], context: [], unconfirmed: ["order"] }), new Map());
    expect(left).toContain('<b>Comments are listed oldest first</b><span class="tag warn">departs from the intent</span><span class="tag warn">to confirm by you</span>');
  });

  it("shows what Acceptance saw running each evidence item once, its result under the criteria it proves, and says what to fix where it is not 10", () => {
    const html = requestHTML(page(judged), new Map());
    expect(html).toMatch(/<span class="mut">Acceptance<\/span><span class="sc[^"]*" [^>]*title="An empty comment is saved\.">5</);
    expect(html).toContain('<span class="tag good">✓ passed</span>');
    expect(html).toContain('<img src="files/a1-run-1-page.png" alt="The comment under the text"');
    expect(html).toContain('<span class="tag bad">✗ failed</span>');
    // Its output and screenshots once, in the evidence section; its result under the criterion it proves too.
    expect(html.match(/<pre class="out">Expected 400, received 201<\/pre>/g)).toHaveLength(1);
    expect(html.match(/<img src="files\/a1-run-1-page\.png"/g)).toHaveLength(1);
    expect(html).toMatch(/data-item="acceptance_criterion:empty".*?<span class="tag bad">✗ failed<\/span><span class="mut">Evidence expects<\/span><a href="#request" data-goto="evidence-empty"><b>The test passes<\/b><\/a><\/div><\/div><\/div>/s);
    // Below 10 the note is read under the item, and in the intent for the coverage.
    expect(html).toContain('<div class="vnote">The test fails: an empty comment is saved.</div>');
    expect(html).toContain('<div class="vnote">An empty comment is saved.</div>');
    expect(html).toMatch(/Criteria cover it<\/span><span class="sc[^"]*"[^>]*>7<\/span><\/span>/);
    expect(html).toContain('<div class="vnote">Nothing checks a too long comment. Add a criterion.</div>');
    expect(html.match(/class="vnote"/g)).toHaveLength(3);
    // And under a decision that does not hold.
    const weak = { ...judged, context: judged.context!.map((c) => (c.item === "decision:order" ? { ...c, score: 6, note: "Nothing shows product agreed. Link the ticket." } : c)) };
    expect(requestHTML(page(weak), new Map())).toContain('<div class="mbody"><div class="vnote">Nothing shows product agreed. Link the ticket.</div>');
    // Several criteria score a decision: each note says which one wrote it.
    const two = { ...weak, context: [...weak.context!, { item: "decision:order", criterion: "architecture", score: 7, note: "The order belongs to the query." }] };
    const architect = { id: "a2", runner: "claude", model: null, criteria: ["architecture"], status: "done", result: two };
    expect(requestHTML(page(weak, { agents: [{ id: "a1", runner: "claude", model: null, criteria: ["acceptance"], status: "done", result: weak }, architect] }), new Map())).toContain('<div class="vnote"><b>acceptance</b>: Nothing shows product agreed. Link the ticket.<br><b>architecture</b>: The order belongs to the query.</div>');
    // And under an invariant that does not hold, before why it must.
    const broken = { ...judged, context: judged.context!.map((c) => (c.item === "invariant:anon" ? { ...c, score: 4, note: "A signed-out reader gets a login page." } : c)) };
    expect(requestHTML(page(broken), new Map())).toMatch(/data-item="invariant:anon".*?<div class="vnote">A signed-out reader gets a login page\.<\/div><div class="crow"><span class="lk">Why<\/span>/s);
  });

  it("follows a criterion's link to its evidence on a click", () => {
    const app = { innerHTML: "", onclick: null as unknown };
    vi.stubGlobal("document", { title: "" });
    vi.stubGlobal("window", { scrollTo: () => {} });
    try {
      renderRequest(app as unknown as HTMLElement, page(null));
      expect(app.onclick).toBe(followEvidenceLink);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the link from a criterion to its evidence", () => {
  const click = (goto: string | null) => {
    const ev = { target: { closest: () => (goto === null ? null : { dataset: { goto } }) }, preventDefault: vi.fn() };
    followEvidenceLink(ev as unknown as MouseEvent);
    return ev;
  };

  it("scrolls to the evidence it names, gives it the focus without scrolling twice, and flashes it", () => {
    const target = { scrollIntoView: vi.fn(), focus: vi.fn(), tabIndex: 0, offsetWidth: 0, classList: { add: vi.fn(), remove: vi.fn() }, addEventListener: vi.fn() };
    vi.stubGlobal("document", { getElementById: (id: string) => (id === "evidence-page" ? target : null) });
    try {
      expect(click("evidence-page").preventDefault).toHaveBeenCalled();
      expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
      expect(target.tabIndex).toBe(-1);
      expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
      // Taken off then put back: a second jump before the flash ends starts it again, and its end takes it off.
      expect(target.classList.remove).toHaveBeenCalledWith("flash");
      expect(target.classList.add).toHaveBeenCalledWith("flash");
      expect(target.addEventListener).toHaveBeenCalledWith("animationend", expect.any(Function), { once: true });
      // A click elsewhere is left alone; a link to evidence the page lacks does nothing.
      expect(click(null).preventDefault).not.toHaveBeenCalled();
      expect(() => click("evidence-gone")).not.toThrow();
      expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a diagram", () => {
  it("draws every node and edge with its status, and escapes the owner's text", () => {
    const { manifest } = validateManifest({
      intent: { request: "Do it.", why: "It is needed." },
      acceptance_criteria: [{ id: "c1", what: "It works" }],
      invariants: [],
      decisions: [],
      evidence: [{ proves: ["c1"], how: "npm test", expect: "Every test passes" }],
      diagrams: [
        {
          id: "flow",
          title: "Flow",
          kind: "flow",
          nodes: [
            { id: "ask", label: "User <asks>", type: "human", status: "unchanged" },
            { id: "gate", label: "Answered?", type: "decision", status: "added", note: "lr prepare" },
            { id: "end", label: "End", status: "removed" },
          ],
          edges: [
            { from: "ask", to: "gate", status: "added" },
            { from: "gate", to: "end", type: "branch", label: "yes", status: "added" },
            { from: "gate", to: "ask", type: "back", label: "no", status: "modified" },
          ],
        },
      ],
    });
    const svg = diagramSVG(manifest!.diagrams[0]!, "d1");
    expect(svg.match(/<g class="dn /g)).toHaveLength(3);
    expect(svg.match(/<path class="de /g)).toHaveLength(3);
    expect(svg).toContain("User &lt;asks&gt;");
    expect(svg).not.toContain("<asks>");
    expect(svg).toContain('class="dn s-added"');
    expect(svg).toContain('class="dn s-removed dash"');
    expect(svg).toContain(" back");
    expect(svg).toContain(">yes</text>");
    expect(svg).toContain("Answered?: added, decision");
    expect(svg).toMatch(/viewBox="0 0 [\d.]+ [\d.]+"/);
  });
});

describe("the Split tab", () => {
  const change = (id: string, file: string, start: number, end: number): Change => ({
    id, file, headLines: { start, end }, added: 1, removed: 0, wholeFileReason: null, firstChangedLine: "",
  });
  const chunk = (branch: string, after: string | null, changes: Change[], pullRequestUrl: string | null = null, sharedChangeIds: string[] = []): SplitChunk => ({
    branch, title: `Title of ${branch}`, after, pullRequestBase: after ?? "main", sha: "s", changes, sharedChangeIds, added: changes.length, removed: 0, pullRequestUrl,
  });
  const twoParts: Part[] = [
    { id: "P1", path: "a.ts", lines: [add(1), add(2)] },
    { id: "P2", path: "a.ts", lines: [add(20), add(21)] },
  ];
  const firstLine: Record<string, number> = { P1: 1, P2: 20 };
  const scoredBy = (scores: Record<string, number>): AgentResult => ({
    summary: [{ criterion: "bugs", score: Math.min(...Object.values(scores)), summary: "" }],
    findings: Object.entries(scores)
      .filter(([, score]) => score < 10)
      .map(([part, score]) => ({ path: "a.ts", lineStart: firstLine[part]!, lineEnd: firstLine[part]!, version: "head" as const, criterion: "bugs", score, title: "A problem", detail: "", fix: "" })),
  });
  const page = (split: Split | null, result: AgentResult | null = null): PageData => {
    const evaluation: Evaluation = {
      id: 3, base: "main", head: "f", baseSha: "b", headSha: "h", intent: "", createdAt: new Date().toISOString(), createdBy: "me",
      criteria: DEFAULT_CRITERIA, manifest: null,
      agents: result ? [{ id: "a1", runner: "claude", model: null, criteria: ["bugs"], status: "done", submittedAt: null, result }] : [],
    };
    return {
      project: "p", writtenAt: "", split,
      view: { evaluation, files: [{ path: "a.ts", oldPath: "a.ts", status: "modified", additions: 4, deletions: 0, skipped: null, parts: twoParts }], commits: [], earlier: [], fixed: [] },
    };
  };
  const split: Split = {
    sourceBranch: "f", base: "main", mergeBaseSha: "b", headSha: "h", createdAt: "",
    chunks: [
      chunk("split/one", null, [change("C1", "a.ts", 1, 2), change("C2", "a.ts", 20, 21)], "https://github.com/o/r/pull/7", ["C1"]),
      chunk("split/two", "split/one", [change("C3", "b.ts", 5, 9)], "https://gitlab.example/o/r/-/merge_requests/8"),
      chunk("split/three", null, [change("C4", "c.ts", 1, 1)], "javascript:alert(1)"),
    ],
  };

  it("shows only once the head is split", () => {
    expect(requestHTML(page(null), new Map())).not.toContain("#split");
    expect(requestHTML(page(split), new Map())).toContain('<a href="#split">Split <span class="cnt">3</span></a>');
  });

  it("lists each chunk under the one it comes after, with its pull request, its target and its changes", () => {
    const html = splitHTML(page(split));
    expect(html).toContain('<span class="mono">split/one</span> → <span class="mono">main</span> · <span class="plus">+2</span> <span class="minus">−0</span>');
    expect(html).toContain("The branch is split into 3 pull requests, each reviewable on its own. One comes after another");
    expect(html).toContain('<a href="https://github.com/o/r/pull/7" target="_blank" rel="noopener">#7</a>');
    expect(html).toContain('<a href="https://gitlab.example/o/r/-/merge_requests/8" target="_blank" rel="noopener">#8</a>');
    expect(html).toContain('style="margin-left:1.5rem"');
    expect(html).toContain("comes after “Title of split/one”");
    expect(html).toContain('<a class="mono" href="#code/P1">a.ts</a>');
    expect(html).toContain(">shared</span>");
  });

  it("never shows a pull request address that is not http or https, or that holds a password", () => {
    const html = splitHTML(page(split));
    expect(html).not.toContain("javascript:");
    expect(html).toContain(">invalid address</span>");
    const kept = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)], "https://me:s3cret@github.com/o/r/pull/7")] }));
    expect(kept).not.toContain("s3cret");
    expect(kept).toContain(">invalid address</span>");
  });

  it("shows the lines each change and each chunk removes", () => {
    const removing: Change = { ...change("C1", "a.ts", 1, 2), added: 2, removed: 3 };
    const html = splitHTML(page({ ...split, chunks: [{ ...chunk("split/one", null, [removing]), added: 2, removed: 5 }] }));
    expect(html).toContain('<span class="plus">+2</span> <span class="minus">−5</span></div>');
    expect(html).toContain('lines 1–2 · <span class="plus">+2</span> <span class="minus">−3</span>');
  });

  it("counts a part touching either end of a change in the chunk's score", () => {
    const worstOf = (start: number, end: number) => {
      const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", start, end)])] }, scoredBy({ P1: 9, P2: 3 })));
      return /class="sc +tip"[^>]*>(\d+)</.exec(html.slice(0, html.indexOf("Title of split/one")))?.[1] ?? null;
    };
    expect(worstOf(21, 30)).toBe("3");
    expect(worstOf(3, 20)).toBe("3");
    expect(worstOf(2, 19)).toBe("9");
    expect(worstOf(3, 19)).toBeNull();
  });

  it("counts in a chunk's score a point on one of its files outside every part", () => {
    const result = scoredBy({ P1: 9 });
    result.findings.push({ path: "a.ts", lineStart: null, lineEnd: null, version: null, criterion: "bugs", score: 2, title: "No lines", detail: "", fix: "" });
    const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)]), chunk("split/two", null, [change("C3", "b.ts", 5, 9)])] }, result));
    const cardOf = (title: string) => html.slice(html.indexOf(title) - 300, html.indexOf(title));
    expect(cardOf("Title of split/one")).toMatch(/class="sc +tip"[^>]*>2</);
    expect(cardOf("Title of split/two")).not.toMatch(/class="sc +tip"[^>]*>2</);
  });

  it("scores a chunk with the worst score of the parts its changes cover", () => {
    const html = splitHTML(page(split, scoredBy({ P1: 9, P2: 4 })));
    const card = html.slice(html.indexOf("Title of split/one") - 300, html.indexOf("Title of split/one"));
    expect(card).toMatch(/class="sc +tip"[^>]*>4</);
  });

  it("leaves out of a chunk's score the parts of the same file it does not hold, and gives a whole-file change all of them", () => {
    const cardOf = (html: string, title: string) => html.slice(html.indexOf(title) - 300, html.indexOf(title));
    const hunkOnly: Split = { ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] };
    expect(cardOf(splitHTML(page(hunkOnly, scoredBy({ P1: 9, P2: 3 }))), "Title of split/one")).toMatch(/class="sc +tip"[^>]*>9</);
    const wholeFile: Change = { ...change("C1", "a.ts", 1, 1), headLines: null, wholeFileReason: "mode" };
    const whole: Split = { ...split, chunks: [chunk("split/one", null, [wholeFile])] };
    const html = splitHTML(page(whole, scoredBy({ P1: 9, P2: 3 })));
    expect(cardOf(html, "Title of split/one")).toMatch(/class="sc +tip"[^>]*>3</);
    expect(html).toContain("whole file, mode");
  });

  it("shows a title as text, never as HTML", () => {
    const html = splitHTML(page({ ...split, chunks: [{ ...chunk("split/one", null, [change("C1", "a.ts", 1, 2)]), title: '<img src=x onerror="alert(1)">' }] }));
    expect(html).toContain("<b>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</b>");
    expect(html).not.toContain("<img");

    const parent = { ...chunk("split/one", null, [change("C1", "a.ts", 1, 2)]), title: "<i>parent</i>" };
    const child = chunk("split/two", "split/one", [change("C2", "a.ts", 20, 21)], 'https://e.example/a"onmouseover="alert(1)');
    const chained = splitHTML(page({ ...split, chunks: [parent, child] }));
    expect(chained).toContain("comes after “&lt;i&gt;parent&lt;/i&gt;”");
    expect(chained).toContain('href="https://e.example/a&quot;onmouseover=&quot;alert(1)"');
    expect(chained).not.toContain("<i>");
  });

  it("says that each chained chunk follows its own parent when several do", () => {
    const one = chunk("split/one", null, [change("C1", "a.ts", 1, 2)]);
    const two = chunk("split/two", "split/one", [change("C2", "a.ts", 20, 21)]);
    const three = chunk("split/three", "split/two", [change("C3", "a.ts", 40, 41)]);
    const html = splitHTML(page({ ...split, chunks: [one, two, three] }));
    expect(html).toContain("2 come after another one: each targets the branch of the one it comes after, and is merged after it.");
  });

  it("says when a chunk has no pull request yet", () => {
    const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] }));
    expect(html).toContain('<span class="tag">no pull request yet</span>');
  });

  it("opens the Split tab when the page loads at #split, and when a click on the tab changes the address", async () => {
    const app = { innerHTML: "", onclick: null, onchange: null };
    const data = { type: "application/json", textContent: JSON.stringify(page(split)) };
    const listeners = new Map<string, () => void>();
    const location = { hash: "#split" };
    vi.stubGlobal("document", { title: "", getElementById: (id: string) => (id === "app" ? app : id === "lr-data" ? { getAttribute: () => data.type, textContent: data.textContent } : null) });
    vi.stubGlobal("window", { addEventListener: (type: string, listener: () => void) => listeners.set(type, listener), scrollTo: () => {} });
    vi.stubGlobal("location", location);
    try {
      vi.resetModules();
      await import("../web/main.ts");
      expect(app.innerHTML).toContain('<a href="#split" class="on" aria-current="page">Split');
      expect(app.innerHTML).toContain("Title of split/three");

      location.hash = "#request";
      listeners.get("hashchange")!();
      expect(app.innerHTML).not.toContain("Title of split/three");
      location.hash = "#split";
      listeners.get("hashchange")!();
      expect(app.innerHTML).toContain('<a href="#split" class="on" aria-current="page">Split');
      expect(app.innerHTML).toContain("Title of split/three");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens from its address, with its cards and the page's title", () => {
    const app = { innerHTML: "", onclick: null, onchange: null } as unknown as HTMLElement;
    const document = { title: "" };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { scrollTo: () => {} });
    try {
      expect(parseRoute("#split")).toEqual({ page: "split" });
      showRoute(app, page(split), "#split");
      expect(app.innerHTML).toContain('<a href="#split" class="on" aria-current="page">Split');
      expect(app.innerHTML).toContain("Title of split/two");
      expect(document.title).toBe("#3 f · split · p · LoopReview");
      showRoute(app, page(null), "#split");
      expect(app.innerHTML).toContain('<a href="#request" class="on"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
