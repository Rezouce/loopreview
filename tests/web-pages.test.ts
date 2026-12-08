import { describe, expect, it, vi } from "vitest";
import { diagramSVG } from "../web/diagram.ts";
import { agentsLine, reviewHTML } from "../web/review.ts";
import { followEvidenceLink, renderAnalysis, analysisHTML } from "../web/analysis.ts";
import { splitHTML } from "../web/split.ts";
import { pageHead } from "../web/shell.ts";
import { parseRoute, showRoute } from "../web/route.ts";
import type { Change, Split, SplitChunk } from "../src/core/chunks.ts";
import { VERIFY_CRITERION, DEFAULT_CRITERIA } from "../src/core/model.ts";
import { validateManifest } from "../src/core/manifest.ts";
import type { Agent, AgentResult, Evaluation, Extract, Finding, FindingSnapshot, OwnerResponse, RoundPoint } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { roundPoints } from "../src/core/rounds.ts";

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
          findings: found.map((x) => ({ criterion: "bugs", score: 5, title: "T", detail: "", fix: "", locations: [at("a.ts", 1)], ...x })),
          context: [],
          verdicts: verdicts.map((v) => ({ criterion: "bugs", note: `Note on ${v.finding}`, ...v })),
        },
      },
    ],
    criteria: DEFAULT_CRITERIA,
    ...over,
  }) as unknown as Evaluation;

/** Where a point is: lines of the head of a file, with no code. */
const at = (path: string, start: number, end = start): Extract => ({ path, lineStart: start, lineEnd: end, side: "head", role: "problem", note: "Here.", commit: "h".repeat(40), lines: [] });

describe("the Review tab", () => {
  const point = (n: number, title: string): FindingSnapshot => ({ id: `1.a1.${n}`, evaluation: 1, criterion: "bugs", score: 3, title, detail: "Its detail.", fix: "", locations: [at("a.ts", 2)] });
  const review = (e: Evaluation) => reviewHTML(e, roundPoints(e));
  const response = (n: number, status: OwnerResponse["status"]): OwnerResponse => ({
    finding: `1.a1.${n}`, status, text: `Answer <${n}>`, point: point(n, `Point ${n}`), reason: "finding", locations: [],
  });

  it("says no review has run before the agents are chosen, nor while only verify has", () => {
    expect(reviewHTML({ id: 1, agents: [], criteria: [] } as unknown as Evaluation, null)).toContain("No review yet");
    const job = evaluation([], { agents: [{ id: "a1", runner: "claude", model: null, criteria: ["verify"], status: "done", result: { summary: [{ criterion: "verify", score: 7, summary: "One evidence item fails." }], findings: [], context: [] } }] } as never);
    expect(review(job)).toContain("Verify runs first");
  });

  it("colours a point against its criterion's minimum: a bugs point at 8 under a minimum of 10 is not green", () => {
    const strict = DEFAULT_CRITERIA.map((c) => (c.id === "bugs" ? { ...c, minimum: 10 } : c));
    const html = review(evaluation([{ score: 8, title: "Strict" }], { criteria: strict }));
    expect(html).toContain("below their criterion&#39;s minimum: bugs 10");
    expect(html).toMatch(/<a class="row2" style="--h:40" href="findings\/1\.html"><span class="pn mono">1<\/span><span class="sc s" style="--h:40">8<\/span>/);
  });

  it("lists every point by its number, the worst first, each a link to its own page", () => {
    const e = evaluation([{ score: 4, title: "Bad" }, { score: 7, title: "Meh" }, { score: 8, title: "Nit" }, { score: 6, locations: [], title: "No test", detail: "Untested.", fix: "Test it." }]);
    const html = review(e);
    expect(html).toContain('<span class="n r">3</span>to fix');
    expect(html).toContain('<span class="n m">1</span>minor');
    expect(html).toContain("<h2>To fix</h2><span class=\"mut\">below their criterion&#39;s minimum: bugs 8</span>");
    expect([...html.matchAll(/href="findings\/(\d+)\.html"><span class="pn mono">\1<\/span>.*?<span class="rt">([^<]+)</g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["1 Bad", "2 No test", "3 Meh", "4 Nit"]);
    expect(html).not.toContain("#finding/");
    expect(html).not.toContain("#code");
  });

  it("lists the earlier points this round answered with their status, and names the contestations the user may settle by number", () => {
    const e = evaluation(
      [],
      {
        previous: 1,
        responses: [response(1, "fixed"), response(2, "fixed"), response(3, "disputed"), response(4, "other_fix")],
        settled: [{ evaluation: 0, response: response(9, "disputed"), byUser: false }],
      },
      [{ finding: "1.a1.1", verdict: "fixed" }, { finding: "1.a1.2", verdict: "not_fixed", note: "Still doubles." }, { finding: "1.a1.3", verdict: "disagree" }, { finding: "1.a1.4", verdict: "fixed" }],
    );
    const html = review(e);
    expect(html).toContain('<span class="n r">2</span>to fix');
    expect(html).toContain('<span class="n m">2</span>closed');
    expect(html).toMatch(/<span class="pn mono">1<\/span>.*Point 2.*not fixed/s);
    expect(html).toMatch(/<span class="pn mono">2<\/span>.*Point 3.*contested, reviewer disagrees/s);
    expect(html).toMatch(/Closed in this round.*Point 1.*fixed.*Point 4.*contestation accepted/s);
    expect(html).toContain("You may settle a contestation when you ask for the next round, by its number (2, 4)");
    // A point closed in an earlier round is not shown again.
    expect(html).not.toContain("Point 9");
  });

  it("counts verify's open points apart from the points to fix, as lr show does", () => {
    const e = evaluation([{ score: 4, title: "Bad" }], {
      agents: [
        { id: "a0", runner: "claude", model: null, criteria: ["verify"], status: "done", result: { summary: [{ criterion: "verify", score: 6, summary: "x" }], findings: [], context: [{ item: "coverage:intent", criterion: "verify", score: 6, note: "Missing." }] } },
        evaluation([{ score: 4, title: "Bad" }]).agents[0]!,
      ],
    } as never);
    const html = review(e);
    expect(html).toContain('<span class="n r">1</span>to fix');
    expect(html).toMatch(/<h2>Verify<\/h2>.*coverage:intent/s);
    // A closed verify point is listed among the closed ones, not in verify's card.
    const closed: RoundPoint = { id: "coverage:intent", criterion: "verify", score: 6, title: "Covered now", detail: "", fix: "", locations: [], number: 1, previous: 1, minimum: 10, status: "fixed", open: false };
    const shown = reviewHTML(e, [closed]);
    expect(shown).not.toContain("<h2>Verify</h2>");
    expect(shown).toMatch(/<h2>Closed in this round<\/h2>.*Covered now/s);
  });

  it("puts no dot on the Review tab for verify's points alone", () => {
    const verify: RoundPoint = { id: "coverage:intent", criterion: "verify", score: 6, title: "Missing", detail: "", fix: "", locations: [], number: 1, previous: null, minimum: 10, status: "new", open: true };
    const e = evaluation([{ score: 9, title: "Fine" }]);
    const data = (points: RoundPoint[]) => ({ project: "p", writtenAt: "", view: { evaluation: e, files: [], commits: [], earlier: [], points } }) as unknown as PageData;
    expect(pageHead(data([verify]), "review")).not.toContain('class="dot"');
    expect(pageHead(data(roundPoints(evaluation([{ score: 2, title: "Bad" }]))!), "review")).toContain('class="dot"');
  });

  it("groups identical reviewers in one line", () => {
    const one = evaluation([]).agents[0]!;
    const e = { agents: [one, { ...one, id: "a2" }, { ...one, id: "a3", runner: "codex", model: null, effort: "high", status: "waiting" } as Agent] } as Evaluation;
    expect(agentsLine(e)).toBe("3 agents · 2 × Claude Code · opus · reasoning low, 1 × Codex · reasoning high · 1 still at work");
    expect(agentsLine({ agents: [one] } as Evaluation)).toBe("1 agent · Claude Code · opus · reasoning low");
  });
});

describe("the Analysis tab", () => {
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
          criteria: [VERIFY_CRITERION, ...DEFAULT_CRITERIA], manifest,
          agents: result ? [{ id: "a1", runner: "claude", model: null, criteria: ["verify"], status: "done", result }] : [],
          ...over,
        },
        files: [], commits: [], earlier: [],
      },
    }) as unknown as PageData;
  const judged: AgentResult = {
    summary: [{ criterion: "verify", score: 5, summary: "An empty comment is saved." }],
    findings: [], verdicts: [],
    context: [
      { item: "decision:order", criterion: "verify", score: 10, note: "" },
      { item: "decision:db", criterion: "verify", score: 10, note: "" },
      { item: "coverage:intent", criterion: "verify", score: 7, note: "Nothing checks a too long comment. Add a criterion." },
      { item: "acceptance_criterion:post", criterion: "verify", score: 10, note: "" },
      { item: "acceptance_criterion:empty", criterion: "verify", score: 3, note: "An empty comment is saved." },
      { item: "invariant:anon", criterion: "verify", score: 10, note: "" },
      { item: "evidence:page", criterion: "verify", score: 10, note: "" },
      { item: "evidence:empty", criterion: "verify", score: 3, note: "The test fails: an empty comment is saved." },
    ],
    runs: [
      { evidence: "page", result: "pass", output: "", media: ["a1-run-1-page.png"] },
      { evidence: "empty", result: "fail", output: "Expected 400, received 201", media: [] },
    ],
  };

  it("shows the intent, the acceptance criteria, the invariants, the decisions and the evidence in this order, not run before verify", () => {
    const html = analysisHTML(page(null), new Map());
    expect(html).toContain('<a href="#analysis" class="on" aria-current="page">Analysis</a>');
    const sections = ["Intent", "Acceptance criteria", "Invariants", "Decisions", "Evidence"].map((s) => html.indexOf(`<div class="sect">${s}</div>`));
    expect(sections.every((at) => at > 0)).toBe(true);
    expect([...sections].sort((a, b) => a - b)).toEqual(sections);
    expect(html).toContain("Let readers &lt;comment&gt;.");
    expect(html).toContain('From <a href="https://tracker.example/ABC-1"');
    expect(html).toContain('<span class="lk">Why</span><div>Readers write to support instead.</div>');
    expect(html).toContain('<span class="lk">Context</span><div>About 300 comments a week.</div>');
    expect(html).toContain("Verify · not run yet");
    const working = page(null, { agents: [{ id: "a1", runner: "claude", model: null, criteria: ["verify"], status: "running" }] });
    expect(analysisHTML(working, new Map())).toContain("Verify · at work");
    expect(analysisHTML(working, new Map())).not.toContain("Verify · not run yet");
    // A decision that departs from the intent is marked; the others are not.
    expect(html).toMatch(/data-item="decision:order">\s*<summary><b>Comments are listed oldest first<\/b><span class="tag warn">departs from the intent<\/span><\/summary>\s*<div class="mbody"><div class="crow"><span class="lk">Why<\/span><div>Product agreed\.<\/div>/);
    expect(html).toMatch(/<b>Comments go in the existing database<\/b><\/summary>/);
    // Each criterion and invariant shows the evidence that proves it, with its run.
    expect(html).toMatch(/data-item="invariant:anon">.*?<span class="lk">Why<\/span><div>Most readers never sign in\.<\/div><\/div><div class="proofs"><div class="proof"><div class="proof-h"><span class="st claimed">not run yet<\/span><span class="mut">Evidence expects<\/span><a href="#analysis" data-goto="evidence-page"><b>The comment under the text<\/b><\/a>/s);
    // It leads to that evidence item, further down the tab.
    expect(html).toContain('<div class="proof" id="evidence-page"><div class="proof-h"><span class="st claimed">not run yet</span><span class="mut">Expects</span><b>The comment under the text</b>');
    expect(html).toContain('<pre class="how">npm run dev\nopen /articles/1</pre>');
    expect(html).toContain('<span class="lk">Proves</span><span>A reader comments under an article<br>A reader who is not signed in still sees the article</span>');
    expect(html.match(/<span class="st claimed">not run yet<\/span>/g)).toHaveLength(5);
    expect(html).not.toContain("Criteria cover it");
    // With no decision, the change does what was asked; with no invariant, nothing must keep working.
    expect(analysisHTML(page(null, { manifest: { ...manifest, decisions: [] } }), new Map())).toContain("Done as requested: the owner reports no decision of their own.");
    expect(analysisHTML(page(null, { manifest: { ...manifest, invariants: [] } }), new Map())).toContain("The owner names nothing the change must keep working.");
    // A departure with the requester's agreement shows it; one verify could not check waits for the user.
    const agreed = { ...manifest, decisions: [{ ...manifest.decisions[0]!, agreed: "Fine by me, on the ticket" }] };
    expect(analysisHTML(page(null, { manifest: agreed }), new Map())).toContain('<span class="lk">Agreed</span><div>Fine by me, on the ticket</div>');
    const left = analysisHTML(page({ summary: [{ criterion: "verify", score: 10, summary: "" }], findings: [], verdicts: [], context: [], unconfirmed: ["order"] }), new Map());
    expect(left).toContain('<b>Comments are listed oldest first</b><span class="tag warn">departs from the intent</span><span class="tag warn">to confirm by you</span>');
  });

  it("shows what verify saw running each evidence item once, its result under the criteria it proves, and says what to fix where it is not 10", () => {
    const html = analysisHTML(page(judged), new Map());
    expect(html).toMatch(/<span class="mut">Verify<\/span><span class="sc[^"]*" [^>]*title="An empty comment is saved\.">5</);
    expect(html).toContain('<span class="tag good">✓ passed</span>');
    expect(html).toContain('<img src="files/a1-run-1-page.png" alt="The comment under the text"');
    expect(html).toContain('<span class="tag bad">✗ failed</span>');
    // Its output and screenshots once, in the evidence section; its result under the criterion it proves too.
    expect(html.match(/<pre class="out">Expected 400, received 201<\/pre>/g)).toHaveLength(1);
    expect(html.match(/<img src="files\/a1-run-1-page\.png"/g)).toHaveLength(1);
    expect(html).toMatch(/data-item="acceptance_criterion:empty".*?<span class="tag bad">✗ failed<\/span><span class="mut">Evidence expects<\/span><a href="#analysis" data-goto="evidence-empty"><b>The test passes<\/b><\/a><\/div><\/div><\/div>/s);
    // Below 10 the note is read under the item, and in the intent for the coverage.
    expect(html).toContain('<div class="vnote">The test fails: an empty comment is saved.</div>');
    expect(html).toContain('<div class="vnote">An empty comment is saved.</div>');
    expect(html).toMatch(/Criteria cover it<\/span><span class="sc[^"]*"[^>]*>7<\/span><\/span>/);
    expect(html).toContain('<div class="vnote">Nothing checks a too long comment. Add a criterion.</div>');
    expect(html.match(/class="vnote"/g)).toHaveLength(3);
    // And under a decision that does not hold.
    const weak = { ...judged, context: judged.context!.map((c) => (c.item === "decision:order" ? { ...c, score: 6, note: "Nothing shows product agreed. Link the ticket." } : c)) };
    expect(analysisHTML(page(weak), new Map())).toContain('<div class="mbody"><div class="vnote">Nothing shows product agreed. Link the ticket.</div>');
    // Several criteria score a decision: each note says which one wrote it.
    const two = { ...weak, context: [...weak.context!, { item: "decision:order", criterion: "architecture", score: 7, note: "The order belongs to the query." }] };
    const architect = { id: "a2", runner: "claude", model: null, criteria: ["architecture"], status: "done", result: two };
    expect(analysisHTML(page(weak, { agents: [{ id: "a1", runner: "claude", model: null, criteria: ["verify"], status: "done", result: weak }, architect] }), new Map())).toContain('<div class="vnote"><b>verify</b>: Nothing shows product agreed. Link the ticket.<br><b>architecture</b>: The order belongs to the query.</div>');
    // And under an invariant that does not hold, before why it must.
    const broken = { ...judged, context: judged.context!.map((c) => (c.item === "invariant:anon" ? { ...c, score: 4, note: "A signed-out reader gets a login page." } : c)) };
    expect(analysisHTML(page(broken), new Map())).toMatch(/data-item="invariant:anon".*?<div class="vnote">A signed-out reader gets a login page\.<\/div><div class="crow"><span class="lk">Why<\/span>/s);
  });

  it("follows a criterion's link to its evidence on a click", () => {
    const app = { innerHTML: "", onclick: null as unknown };
    vi.stubGlobal("document", { title: "" });
    vi.stubGlobal("window", { scrollTo: () => {} });
    try {
      renderAnalysis(app as unknown as HTMLElement, page(null));
      expect(app.onclick).toBe(followEvidenceLink);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the owner's open contestations of verify's points, each linking to its point's page", () => {
    const point = { id: "coverage:intent", evaluation: 2, criterion: "verify", score: 7, title: "The acceptance criteria cover the intent", detail: "Nothing checks a long comment.", fix: "", locations: [] };
    const contested: RoundPoint = {
      ...point, number: 4, previous: 2, minimum: 10, status: "contested, reviewer disagrees", open: true,
      response: { finding: point.id, status: "disputed", text: "The limit is the column's.", point, reason: "finding", locations: [] },
      verdicts: [{ agent: "a1", verdict: "disagree", note: "Nothing says so." }],
    };
    const data = page(judged);
    const html = analysisHTML({ ...data, view: { ...data.view, points: [contested] } }, new Map());
    expect(html).toMatch(/Contested by the owner.*<a class="pill k-warn" href="findings\/4\.html">Point 4<\/a>.*The limit is the column&#39;s\..*Verify disagrees.*Nothing says so\./s);
    expect(analysisHTML(data, new Map())).not.toContain("Contested by the owner");
    // A plain fix, and a contestation closed in the round, are no open contestations.
    const fixed: RoundPoint = { ...contested, status: "not fixed", response: { ...contested.response!, status: "fixed" } };
    const closed: RoundPoint = { ...contested, status: "contestation accepted", open: false };
    expect(analysisHTML({ ...data, view: { ...data.view, points: [fixed, closed] } }, new Map())).not.toContain("Contested by the owner");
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
  const change = (id: string, file: string, start: number, end: number, baseLines: Change["baseLines"] = null): Change => ({
    id, file, headLines: { start, end }, baseLines, added: 1, removed: 0, wholeFileReason: null, firstChangedLine: "",
  });
  const chunk = (branch: string, after: string | null, changes: Change[], pullRequestUrl: string | null = null, sharedChangeIds: string[] = []): SplitChunk => ({
    branch, title: `Title of ${branch}`, after, pullRequestBase: after ?? "main", sha: "s", changes, sharedChangeIds, added: changes.length, removed: 0, pullRequestUrl,
  });
  /** A point of the round on lines of a.ts. */
  const pointOn = (score: number, start: number, end: number, open = true): RoundPoint => ({
    number: 1, id: `p${start}`, previous: null, criterion: "bugs", score, minimum: 8, title: "A problem", detail: "", fix: "", status: open ? "new" : "fixed", open, locations: [at("a.ts", start, end)],
  });
  /** Two points: one on lines 1-2, one on lines 20-21. */
  const scoredBy = (first: number, second: number) => [pointOn(first, 1, 2), pointOn(second, 20, 21)];
  const page = (split: Split | null, points: RoundPoint[] | null = null, agents: Agent[] = []): PageData => {
    const evaluation: Evaluation = {
      id: 3, base: "main", head: "f", baseSha: "b".repeat(40), headSha: "h".repeat(40), intent: "", createdAt: new Date().toISOString(), createdBy: "me",
      criteria: DEFAULT_CRITERIA, manifest: null, agents,
    };
    return {
      project: "p", writtenAt: "", split,
      view: { evaluation, files: [{ path: "a.ts", oldPath: "a.ts", status: "modified", additions: 4, deletions: 0, skipped: null }], commits: [], earlier: [], points },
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
    expect(analysisHTML(page(null), new Map())).not.toContain("#split");
    expect(analysisHTML(page(split), new Map())).toContain('<a href="#split">Split <span class="cnt">3</span></a>');
  });

  it("lists each chunk under the one it comes after, with its pull request, its target and its changes", () => {
    const html = splitHTML(page(split));
    expect(html).toContain('<span class="mono">split/one</span> → <span class="mono">main</span> · <span class="plus">+2</span> <span class="minus">−0</span>');
    expect(html).toContain("The branch is split into 3 pull requests, each reviewable on its own. One comes after another");
    expect(html).toContain('<a href="https://github.com/o/r/pull/7" target="_blank" rel="noopener">#7</a>');
    expect(html).toContain('<a href="https://gitlab.example/o/r/-/merge_requests/8" target="_blank" rel="noopener">#8</a>');
    expect(html).toContain('style="margin-left:1.5rem"');
    expect(html).toContain("comes after “Title of split/one”");
    expect(html).toContain('<span class="mono">a.ts</span> <span class="mut">lines 1–2');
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

  it("reads a point's lines at this evaluation's commits, and a deleted file's points at the base", () => {
    const cardOf = (points: RoundPoint[], changes: Change[]) => {
      const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, changes)] }, points));
      return /class="sc +tip"[^>]*>(\d+)</.exec(html.slice(0, html.indexOf("Title of split/one")))?.[1] ?? null;
    };
    // An earlier round's lines are at an older commit: they cannot be mapped to this head, so the
    // point counts for every change of its file, and for none of another file.
    const old = { ...pointOn(2, 1, 2), locations: [{ ...at("a.ts", 1, 2), commit: "o".repeat(40) }] };
    expect(cardOf([old], [change("C1", "a.ts", 40, 41)])).toBe("2");
    expect(cardOf([old], [change("C1", "b.ts", 1, 2)])).toBeNull();
    const removed = { ...pointOn(3, 5, 5), locations: [{ ...at("a.ts", 5, 5), side: "base" as const, commit: "b".repeat(40) }] };
    const deleted: Change = { ...change("C1", "a.ts", 1, 1), headLines: null, wholeFileReason: "deleted" };
    expect(cardOf([removed], [deleted])).toBe("3");
    // A base line of a modified file counts for the change that replaces it, read from its hunk's
    // base lines, not for the change at the same numbers of the head.
    const baseSide = { ...pointOn(4, 1, 2), locations: [{ ...at("a.ts", 1, 2), side: "base" as const, commit: "b".repeat(40) }] };
    expect(cardOf([baseSide], [change("C1", "a.ts", 1, 2, { start: 7, end: 9 })])).toBeNull();
    expect(cardOf([baseSide], [change("C1", "a.ts", 30, 31, { start: 2, end: 3 })])).toBe("4");
  });

  it("reads a base line of a renamed file by the name the head gives it", () => {
    const removed = { ...pointOn(5, 2, 2), locations: [{ ...at("a.ts", 2, 2), side: "base" as const, commit: "b".repeat(40) }] };
    const data = page({ ...split, chunks: [chunk("split/one", null, [change("C1", "b.ts", 1, 3, { start: 1, end: 3 })])] }, [removed]);
    const renamed = { ...data, view: { ...data.view, files: [{ path: "b.ts", oldPath: "a.ts", status: "renamed", additions: 1, deletions: 1, skipped: null }] } } as PageData;
    expect(/class="sc +tip"[^>]*>(\d+)</.exec(splitHTML(renamed))?.[1]).toBe("5");
    expect(/class="sc +tip"[^>]*>(\d+)</.exec(splitHTML(data))?.[1]).toBeUndefined();
  });

  it("counts a point by where the owner answered it and where a reviewer says it still fails, at this head", () => {
    const cardOf = (points: RoundPoint[]) => {
      const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 30, 31)])] }, points));
      return /class="sc +tip"[^>]*>(\d+)</.exec(html.slice(0, html.indexOf("Title of split/one")))?.[1] ?? null;
    };
    // Its code at an older commit is in a file the head renamed: alone, it touches no change here.
    const earlier = { ...pointOn(4, 1, 2), locations: [{ ...at("old.ts", 1, 2), commit: "o".repeat(40) }] };
    expect(cardOf([earlier])).toBeNull();
    const answered = { ...earlier, response: { finding: earlier.id, status: "other_fix" as const, text: "Moved.", point: { ...earlier, evaluation: 1 }, reason: "finding" as const, locations: [{ ...at("a.ts", 30, 30), role: "change" as const }] } };
    expect(cardOf([answered])).toBe("4");
    const refused = { ...earlier, verdicts: [{ agent: "a1", verdict: "not_fixed" as const, note: "Still here.", locations: [at("a.ts", 31, 31)] }] };
    expect(cardOf([refused])).toBe("4");
  });

  it("shows the lines each change and each chunk removes", () => {
    const removing: Change = { ...change("C1", "a.ts", 1, 2), added: 2, removed: 3 };
    const html = splitHTML(page({ ...split, chunks: [{ ...chunk("split/one", null, [removing]), added: 2, removed: 5 }] }));
    expect(html).toContain('<span class="plus">+2</span> <span class="minus">−5</span></div>');
    expect(html).toContain('lines 1–2 · <span class="plus">+2</span> <span class="minus">−3</span>');
  });

  it("counts a point touching either end of a change in the chunk's score", () => {
    const worstOf = (start: number, end: number) => {
      const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", start, end)])] }, scoredBy(9, 3)));
      return /class="sc +tip"[^>]*>(\d+)</.exec(html.slice(0, html.indexOf("Title of split/one")))?.[1] ?? null;
    };
    expect(worstOf(21, 30)).toBe("3");
    expect(worstOf(3, 20)).toBe("3");
    expect(worstOf(2, 19)).toBe("9");
    expect(worstOf(3, 19)).toBeNull();
  });

  it("scores 10 a chunk no open point touches once the reviewers have handed in, and nothing before", () => {
    const reviewer = { id: "a1", runner: "claude", model: null, criteria: ["bugs"], status: "done", result: null } as unknown as Agent;
    const head = (html: string) => html.slice(0, html.indexOf("Title of split/one"));
    const one: Split = { ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 50, 51)])] };
    expect(head(splitHTML(page(one, scoredBy(9, 3), [reviewer])))).toMatch(/title="No open point shows its code">10</);
    expect(head(splitHTML(page(one, null, [reviewer])))).toMatch(/title="Not reviewed yet">–</);
  });

  it("leaves out of a chunk's score the points closed in the round", () => {
    const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] }, [pointOn(2, 1, 2, false), pointOn(9, 2, 2)]));
    expect(html.slice(0, html.indexOf("Title of split/one"))).toMatch(/class="sc +tip"[^>]*>9</);
  });

  it("scores a chunk with the worst score of the points on its changes", () => {
    const html = splitHTML(page(split, scoredBy(9, 4)));
    const card = html.slice(html.indexOf("Title of split/one") - 300, html.indexOf("Title of split/one"));
    expect(card).toMatch(/class="sc +tip"[^>]*>4</);
  });

  it("leaves out of a chunk's score the points on lines of the same file it does not hold, and gives a whole-file change all of them", () => {
    const cardOf = (html: string, title: string) => html.slice(html.indexOf(title) - 300, html.indexOf(title));
    const hunkOnly: Split = { ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] };
    expect(cardOf(splitHTML(page(hunkOnly, scoredBy(9, 3))), "Title of split/one")).toMatch(/class="sc +tip"[^>]*>9</);
    const wholeFile: Change = { ...change("C1", "a.ts", 1, 1), headLines: null, wholeFileReason: "mode" };
    const whole: Split = { ...split, chunks: [chunk("split/one", null, [wholeFile])] };
    const html = splitHTML(page(whole, scoredBy(9, 3)));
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

      location.hash = "#analysis";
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
      expect(app.innerHTML).toContain('<a href="#analysis" class="on"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens Analysis from its address once a review has run and the page opens on Review", () => {
    const app = { innerHTML: "", onclick: null, onchange: null } as unknown as HTMLElement;
    vi.stubGlobal("document", { title: "" });
    vi.stubGlobal("window", { scrollTo: () => {} });
    try {
      const reviewer: Agent = { id: "a1", runner: "claude", model: null, criteria: ["bugs"], status: "done", submittedAt: "", result: { summary: [{ criterion: "bugs", score: 10, summary: "" }], findings: [], context: [] } } as unknown as Agent;
      const reviewed = page(null, [], [reviewer]);
      expect(parseRoute("#analysis")).toEqual({ page: "analysis" });
      showRoute(app, reviewed, "");
      expect(app.innerHTML).toContain('<a href="#review" class="on"');
      showRoute(app, reviewed, "#analysis");
      expect(app.innerHTML).toContain('<a href="#analysis" class="on" aria-current="page">Analysis</a>');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
