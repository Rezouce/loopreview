import { describe, expect, it, vi } from "vitest";
import { diagramSVG } from "../web/diagram.ts";
import { agentsLine, reviewHTML } from "../web/review.ts";
import { followEvidenceLink, renderAnalysis, analysisHTML } from "../web/analysis.ts";
import { splitHTML } from "../web/split.ts";
import { pageHead } from "../web/shell.ts";
import { parseRoute, showRoute } from "../web/route.ts";
import type { Change, Split, SplitChunk } from "../src/core/chunks.ts";
import { VERIFY_CRITERION, DEFAULT_CRITERIA, HARMS, REACHES } from "../src/core/model.ts";
import { validateManifest } from "../src/core/manifest.ts";
import { remarkMarkdown } from "../src/core/finding-text.ts";
import type { Agent, AgentResult, Evaluation, Extract, Finding, Remark, RemarkEvent, RemarkState } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { passEvents } from "./helpers.ts";
import { deriveRemarks, readingOrder } from "../src/core/remarks.ts";
import { remarkBadge, statusTone } from "../src/core/html.ts";
import { remarkPageHTML } from "../src/core/remark-page.ts";

/** An evaluation whose agent a1 on bugs found these: what scores 8 or more is polish, the rest breaks for normal users. */
const evaluation = (found: Partial<Finding>[], over: Partial<Evaluation> = {}): Evaluation =>
  ({
    id: 2,
    agents: [
      {
        id: "a1",
        runner: "claude",
        model: "opus",
        effort: "low",
        criteria: ["bugs"],
        asked: [],
        status: "done",
        submittedAt: "2026-12-07T09:00:00.000Z",
        result: {
          summary: [{ criterion: "bugs", score: 5, summary: "" }],
          findings: found.map((x) => ({ criterion: "bugs", harm: (x.score ?? 5) >= 8 ? "polish" : "breaks", reach: "normal", score: 5, title: "T", label: "bug", when: "", result: "", observation: "", cost: "", proof: "", fix: "", locations: [at("a.ts", 1)], ...x })),
          context: [],
        },
      },
    ],
    criteria: DEFAULT_CRITERIA,
    ...over,
  }) as unknown as Evaluation;

/** Where a remark is: lines of the head of a file, with no code. */
const at = (path: string, start: number, end = start): Extract => ({ path, lineStart: start, lineEnd: end, side: "head", role: "problem", note: "Here.", commit: "h".repeat(40), lines: [] });

/** A step of a remark's history. */
const step = (by: string, action: RemarkEvent["action"], state: RemarkState, text = "", locations: Extract[] = []): RemarkEvent => ({ at: "", by, commit: "h".repeat(40), action, state, text, locations });

/** A remark on bugs, raised by a1, in a state. */
const remark = (over: Partial<Remark> = {}, history: RemarkEvent[] = []): Remark => {
  const r: Remark = { number: 1, criterion: "bugs", item: null, score: 3, harm: "breaks", reach: "normal", blocking: true, title: "A problem", label: "bug", when: "Two items are in the cart.", result: "Its detail.", observation: "", cost: "", problem: "", proof: "", fix: "", locations: [at("a.ts", 2)], agent: "a1", state: "new", ruling: null, history: [], ...over };
  return { ...r, history: [step("a1", "raised", "new", r.result), ...history] };
};

function sampleImpact() {
  const axis = (level: "low" | "medium" | "high", why: string) => ({
    level, why,
    code: [{ path: "a.ts", lineStart: 1, lineEnd: 2, side: "head" as const, commit: "c", note: "Where <it> runs.", role: "context" as const, lines: [{ n: 1, o: null, t: "+" as const, text: "<code>" }] }],
  });
  return { focus: "Check <input> in the report.", blast_radius: axis("high", "Every screen reads it."), complexity: axis("medium", "Two cases."), damage: axis("low", "Undone by a revert.") };
}

describe("the Review tab", () => {
  const review = (e: Evaluation) => reviewHTML(e, deriveRemarks(e, passEvents(e)));

  it("says no review has run before the agents are chosen, nor while only verify has", () => {
    expect(reviewHTML({ id: 1, agents: [], criteria: [] } as unknown as Evaluation, [])).toContain("No review yet");
    expect(reviewHTML({ id: 1, agents: [], criteria: [] } as unknown as Evaluation, [])).not.toContain("Nothing to fix.");
    const job = evaluation([], { agents: [{ id: "a1", runner: "claude", model: null, criteria: ["verify"], asked: [], status: "done", submittedAt: "2026-12-07T09:00:00.000Z", result: { summary: [{ criterion: "verify", score: 0, summary: "One evidence item fails." }], findings: [], context: [] } }] } as never);
    expect(review(job)).toContain("No review yet");
  });

  it("says the reviewers are at work until one hands in, and nothing to fix only once they found nothing", () => {
    const first = evaluation([]);
    const waiting = { ...first, agents: [{ ...first.agents[0]!, status: "waiting", result: null }] } as Evaluation;
    expect(review(waiting)).toContain("The reviewers are still at work.");
    expect(review(waiting)).not.toContain("Nothing to fix.");
    const clean = { ...first, agents: [{ ...first.agents[0]!, result: { ...first.agents[0]!.result!, findings: [] } }] } as Evaluation;
    expect(review(clean)).toContain("Nothing to fix.");
  });

  it("colours each state: none while new, amber while a reviewer judges an answer, red when refused or waiting for the user, green once closed", () => {
    const tone = (state: RemarkState) => statusTone({ state });
    expect(["new", "fixed", "disputed", "fix_refused", "dispute_refused", "verified", "dispute_accepted"].map((s) => tone(s as RemarkState))).toEqual(["", "warn", "warn", "bad", "bad", "ok", "ok"]);
  });

  it("colours a remark by whether its criterion's rule blocks it: a bugs nitpick at 8 is not green where every bugs finding blocks", () => {
    const strict = DEFAULT_CRITERIA.map((c) => (c.id === "bugs" ? { ...c, blocks: { harms: [...HARMS], reaches: [...REACHES] } } : c));
    const html = review(evaluation([{ score: 8, title: "Strict" }], { criteria: strict }));
    expect(html).toContain("blocking by their criterion&#39;s rule: bugs: every finding blocks");
    expect(html).toMatch(/<a class="row2" style="--h:40" href="findings\/1\.html"><span class="pn mono">1<\/span><span class="sc s" style="--h:40">8<\/span>/);
  });

  it("lists every remark by its number, the worst first in each card, each a link to its own page", () => {
    const e = evaluation([{ score: 4, title: "Bad" }, { score: 7, title: "Meh" }, { score: 8, title: "Nit" }, { score: 6, locations: [], title: "No test", result: "Untested.", fix: "Test it." }]);
    const html = review(e);
    expect(html).toContain('<span class="n r">3</span>to fix');
    // Each row shows its label before its title, so the criteria line up.
    expect(html).toContain('<span class="chip">bugs</span><span class="rt"><span class="tag lbl">bug</span>Bad</span>');
    expect(html).toContain('<span class="n m">1</span>minor');
    expect(html).toContain("<h2>To fix</h2><span class=\"mut\">blocking by their criterion&#39;s rule: bugs: breaks or misleads, any reach</span>");
    expect([...html.matchAll(/href="findings\/(\d+)\.html"><span class="pn mono">\1<\/span>.*?<span class="rt">(?:<span class="tag lbl">[^<]*<\/span>)?([^<]+)</g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["1 Bad", "4 No test", "2 Meh", "3 Nit"]);
    expect(html).not.toContain("#finding/");
    expect(html).not.toContain("#code");
  });

  it("lists every remark the branch ever had in the card of its state, and names the disputes the user may settle", () => {
    const e = evaluation([]);
    const remarks = [
      remark({ number: 1, title: "Remark 1", state: "fix_refused" }, [step("owner", "answered_fixed", "fixed", "Done."), step("a2", "not_fixed", "fix_refused", "Still doubles.")]),
      remark({ number: 2, title: "Remark 2", state: "dispute_refused" }, [step("owner", "answered_disputed", "disputed", "No."), step("a2", "disagree", "dispute_refused", "Yes.")]),
      remark({ number: 3, title: "Remark 3", state: "verified" }, [step("owner", "answered_fixed", "fixed", "Done."), step("a2", "fixed", "verified")]),
      remark({ number: 4, title: "Remark 4", state: "dispute_accepted" }, [step("owner", "answered_disputed", "disputed", "No."), step("a2", "agree", "dispute_accepted")]),
      remark({ number: 5, title: "Remark 5", state: "fixed" }, [step("owner", "answered_fixed", "fixed", "Done.")]),
    ];
    const html = reviewHTML(e, remarks);
    expect(html).toContain('<span class="n r">1</span>to fix');
    expect(html).toContain('<span class="n m">1</span>to verify');
    expect(html).toContain('<span class="n r">1</span>for you to settle');
    expect(html).toContain('<span class="n m">2</span>closed');
    expect(html).toMatch(/<h2>To settle<\/h2>.*Remark 2.*dispute refused/s);
    expect(html).toMatch(/<h2>To fix<\/h2>.*Remark 1.*fix refused/s);
    expect(html).toMatch(/<h2>To verify<\/h2>.*Remark 5.*fixed, to verify/s);
    expect(html).toMatch(/<h2>Closed<\/h2>.*Remark 3.*fixed and verified.*Remark 4.*dispute accepted/s);
    expect(html).not.toContain("round");
  });

  it("counts verify's open remarks apart from the remarks to fix, as lr show does", () => {
    const e = evaluation([{ score: 4, title: "Bad" }], {
      agents: [
        { id: "a0", runner: "claude", model: null, criteria: ["verify"], asked: [], status: "done", submittedAt: "2026-12-07T08:00:00.000Z", result: { summary: [{ criterion: "verify", score: 0, summary: "x" }], findings: [], context: [{ item: "coverage:intent", score: 0, note: "Missing." }] } },
        evaluation([{ score: 4, title: "Bad" }]).agents[0]!,
      ],
    } as never);
    const html = review(e);
    expect(html).toContain('<span class="n r">1</span>to fix');
    expect(html).toMatch(/<h2>Verify<\/h2>.*coverage:intent/s);
    // A closed verify remark is in no card: the Analysis tab shows where its item stands.
    const closed = remark({ criterion: "verify", item: "coverage:intent", score: 6, title: "Covered now", locations: [], harm: null, reach: null, state: "verified" });
    const shown = reviewHTML(e, [closed]);
    expect(shown).not.toContain("<h2>Verify</h2>");
    expect(shown).not.toContain("Covered now");
    expect(shown).not.toContain("closed");
  });

  it("puts no dot on the Review tab for verify's remarks alone", () => {
    const verify = remark({ criterion: "verify", item: "coverage:intent", score: 6, title: "Missing", locations: [], harm: null, reach: null });
    const e = evaluation([{ score: 9, title: "Fine" }]);
    const data = (remarks: Remark[]) => ({ project: "p", writtenAt: "", view: { evaluation: e, files: [], commits: [], remarks } }) as unknown as PageData;
    expect(pageHead(data([verify]), "review")).not.toContain('class="dot"');
    const bad = evaluation([{ score: 2, title: "Bad" }]);
    expect(pageHead(data(deriveRemarks(bad, passEvents(bad))), "review")).toContain('class="dot"');
  });

  it("groups identical reviewers in one line", () => {
    const one = evaluation([]).agents[0]!;
    const e = { agents: [one, { ...one, id: "a2" }, { ...one, id: "a3", runner: "codex", model: null, effort: "high", status: "waiting" } as Agent] } as Evaluation;
    expect(agentsLine(e)).toBe("3 passes · 2 × Claude Code · opus · reasoning low, 1 × Codex · reasoning high · 1 still at work");
    expect(agentsLine({ agents: [one] } as Evaluation)).toBe("1 pass · Claude Code · opus · reasoning low");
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
    assumptions: [
      { id: "known", what: "Readers know the article's title", source: "The title heads every page" },
      { id: "mail", what: "Readers read the reply emails" },
    ],
    decisions: [
      { id: "order", what: "Comments are listed oldest first", why: "Product agreed.", departs: true },
      { id: "db", what: "Comments go in the existing database", why: "Nothing new to deploy." },
    ],
    evidence: [
      { id: "page", proves: ["post", "anon"], how: "npm run dev\nopen /articles/1", expect: "The comment under the text", shows: "A screenshot of the comment" },
      { id: "empty", proves: ["empty"], how: "npm test", expect: "The test passes", shows: "The test report" },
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
        files: [], commits: [], remarks: [],
      },
    }) as unknown as PageData;
  const judged: AgentResult = {
    summary: [{ criterion: "verify", score: 0, summary: "An empty comment is saved." }],
    findings: [], verdicts: [],
    context: [
      { item: "decision:order", score: 10, note: "" },
      { item: "decision:db", score: 10, note: "" },
      { item: "coverage:intent", score: 0, note: "Nothing checks a too long comment. Add a criterion." },
      { item: "acceptance_criterion:post", score: 10, note: "" },
      { item: "acceptance_criterion:empty", score: 0, note: "An empty comment is saved." },
      { item: "invariant:anon", score: 10, note: "" },
      { item: "evidence:page", score: 10, note: "" },
      { item: "evidence:empty", score: 0, note: "The test fails: an empty comment is saved." },
    ],
    runs: [
      { evidence: "page", result: "pass", output: "", media: ["a1-run-1-page.png"], script: [] },
      { evidence: "empty", result: "fail", output: "Expected 400, received 201", media: [], script: [] },
    ],
  };

  it("shows the branch's impact under the intent, said when it was rated on an older head, and that it is not rated yet", () => {
    const rating = sampleImpact();
    const impact = { baseSha: "b".repeat(40), headSha: "h".repeat(40), ratedAt: "", rating };
    const now = analysisHTML(page(null, { headSha: "h".repeat(40), impact }), new Map());
    expect(now).toMatch(/<div class="sect">Intent<\/div>.*<div class="sect">Impact<\/div>.*<div class="sect">Acceptance criteria<\/div>/s);
    expect(now).toContain("Check first</b>Check &lt;input&gt; in the report.");
    expect(now.match(/<details class="impact-axis">/g)).toHaveLength(3);
    expect(now).toMatch(/<summary><b>Blast radius<\/b>.*?impact-level high.*?Every screen reads it\.<\/span><\/summary>/);
    expect(now).toContain('class="impact-level low"><span aria-hidden="true"><i class="filled"></i><i></i><i></i></span>low');
    expect(now).toContain('class="impact-why">Undone by a revert.</span>');
    expect(now).toContain('<span class="tx">&lt;code&gt;</span>');
    expect(now).not.toContain("an older head");
    expect(analysisHTML(page(null, { headSha: "n".repeat(40), impact }), new Map())).toContain(`rated at ${"h".repeat(10)}, an older head</span>`);
    // The branch moved past the evaluation's head: the page knows where it is now.
    expect(analysisHTML({ ...page(null, { headSha: "h".repeat(40), impact }), tip: "t".repeat(40) }, new Map())).toContain("an older head</span>");
    expect(analysisHTML(page(null), new Map())).toContain("Not rated yet: lr impact gets an agent to rate how much care the change needs.");
  });

  it("shows the intent, the assumptions, the acceptance criteria, the invariants, the decisions and the evidence in this order, not run before verify", () => {
    const html = analysisHTML(page(null), new Map());
    expect(html).toContain('<a href="#analysis" class="on" aria-current="page">Analysis</a>');
    const sections = ["Intent", "Assumptions", "Acceptance criteria", "Invariants", "Decisions", "Evidence"].map((s) => html.indexOf(`<div class="sect">${s}</div>`));
    expect(sections.every((at) => at > 0)).toBe(true);
    expect([...sections].sort((a, b) => a - b)).toEqual(sections);
    expect(html).toContain("Let readers &lt;comment&gt;.");
    expect(html).toContain('From <a href="https://tracker.example/ABC-1"');
    expect(html).toContain('<span class="lk">Why</span><div>Readers write to support instead.</div>');
    expect(html).toContain('<span class="lk">Context</span><div>About 300 comments a week.</div>');
    expect(html).toContain("Verify · not run yet");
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
    expect(analysisHTML(page(null, { manifest: { ...manifest, assumptions: [] } }), new Map())).toContain("The owner states no assumption about the users or the domain.");
    // An assumption shows what backs it; one nothing backs waits for the user, and says why it matters.
    expect(html).toMatch(/data-item="assumption:known">\s*<summary><b>Readers know the article&#39;s title<\/b><\/summary>\s*<div class="mbody"><div class="crow"><span class="lk">Source<\/span><div>The title heads every page<\/div>/);
    const unbacked = analysisHTML(page({ summary: [{ criterion: "verify", score: 10, summary: "" }], findings: [], verdicts: [], context: [], unconfirmed: ["assumption:mail"] }), new Map());
    expect(unbacked).toMatch(/data-item="assumption:mail" open data-open>\s*<summary><b>Readers read the reply emails<\/b><span class="tag warn">to confirm by you<\/span><\/summary>\s*<div class="mbody"><div class="vnote">Nothing in the branch or the request backs it: the change may miss its users if it is false\. Tell the agent that wrote the analysis whether it is true/);
    // One with a source that does not back it says so, above that source.
    const sourced = analysisHTML(page({ summary: [{ criterion: "verify", score: 10, summary: "" }], findings: [], verdicts: [], context: [], unconfirmed: ["assumption:known"] }), new Map());
    expect(sourced).toMatch(/<div class="vnote">Its source does not show it, and nothing else in the branch or the request backs it: .*?<\/div><div class="crow"><span class="lk">Source<\/span><div>The title heads every page/);
    // One the branch contradicts is ✗, with verify's note on what says otherwise.
    const wrong = analysisHTML(page({ summary: [{ criterion: "verify", score: 0, summary: "x" }], findings: [], verdicts: [], context: [{ item: "assumption:known", score: 0, note: "Comments show no title." }], unconfirmed: [] }), new Map());
    expect(wrong).toMatch(/data-item="assumption:known" open data-open>\s*<summary>.*✗.*<b>Readers know the article&#39;s title<\/b>.*<div class="vnote">Comments show no title\.<\/div>/s);
    // A departure with the requester's agreement shows it; one verify could not check waits for the user.
    const agreed = { ...manifest, decisions: [{ ...manifest.decisions[0]!, agreed: "Fine by me, on the ticket" }] };
    expect(analysisHTML(page(null, { manifest: agreed }), new Map())).toContain('<span class="lk">Agreed</span><div>Fine by me, on the ticket</div>');
    const left = analysisHTML(page({ summary: [{ criterion: "verify", score: 10, summary: "" }], findings: [], verdicts: [], context: [], unconfirmed: ["decision:order"] }), new Map());
    expect(left).toContain('<b>Comments are listed oldest first</b><span class="tag warn">departs from the intent</span><span class="tag warn">to confirm by you</span>');
    // It waits for the user: open, saying what to confirm and how, while the others stay folded.
    expect(left).toMatch(/data-item="decision:order" open data-open>.*?<div class="vnote">Its reason is the requester&#39;s agreement, and nothing shows they agreed\. Tell the agent/s);
    expect(left).toMatch(/data-item="decision:db">/);
    expect(left).not.toMatch(/Readers read the reply emails<\/b><span class="tag warn">to confirm by you/);
    expect(left).toContain('<span class="mut">Verify</span><span class="sc  tip" style="--h:135" title="Holds">✓</span>');
  });

  it("shows what verify saw running each evidence item once, its result under the criteria it proves, and says what to fix where it is ✗", () => {
    const html = analysisHTML(page(judged), new Map());
    expect(html).toMatch(/<span class="mut">Verify<\/span><span class="sc[^"]*" [^>]*title="An empty comment is saved\.">✗</);
    expect(html).toContain('<span class="tag good">✓ passed</span>');
    expect(html).toContain('<img src="files/a1-run-1-page.png" alt="The comment under the text"');
    expect(html).toContain('<span class="tag bad">✗ failed</span>');
    // Its output and screenshots once, in the evidence section; its result under the criterion it proves too.
    expect(html.match(/<pre class="out">Expected 400, received 201<\/pre>/g)).toHaveLength(1);
    expect(html.match(/<img src="files\/a1-run-1-page\.png"/g)).toHaveLength(1);
    expect(html).toMatch(/data-item="acceptance_criterion:empty".*?<span class="tag bad">✗ failed<\/span><span class="mut">Evidence expects<\/span><a href="#analysis" data-goto="evidence-empty"><b>The test passes<\/b><\/a><\/div><\/div><\/div>/s);
    // On a ✗ the note is read under the item, and in the intent for the coverage.
    expect(html).toContain('<div class="vnote">The test fails: an empty comment is saved.</div>');
    expect(html).toContain('<div class="vnote">An empty comment is saved.</div>');
    expect(html).toMatch(/Criteria cover it<\/span><span class="sc[^"]*"[^>]*>✗<\/span><\/span>/);
    expect(html).toContain('<div class="vnote">Nothing checks a too long comment. Add a criterion.</div>');
    expect(html.match(/class="vnote"/g)).toHaveLength(3);
    // An evidence item's head names both marks: verify's check of it, then the result of its run.
    expect(html).toMatch(/<span class="mut">Verify<\/span><span class="sc s tip"[^>]*>✗<\/span><span class="mut">Run<\/span><span class="tag bad">✗ failed<\/span>/);
    // And under a decision that does not hold.
    const weak = { ...judged, context: judged.context!.map((c) => (c.item === "decision:order" ? { ...c, score: 0, note: "Nothing shows product agreed. Link the ticket." } : c)) };
    expect(analysisHTML(page(weak), new Map())).toContain('<div class="mbody"><div class="vnote">Nothing shows product agreed. Link the ticket.</div>');
    // And under an invariant that does not hold, before why it must.
    const broken = { ...judged, context: judged.context!.map((c) => (c.item === "invariant:anon" ? { ...c, score: 0, note: "A signed-out reader gets a login page." } : c)) };
    expect(analysisHTML(page(broken), new Map())).toMatch(/data-item="invariant:anon".*?<div class="vnote">A signed-out reader gets a login page\.<\/div><div class="crow"><span class="lk">Why<\/span>/s);
  });

  it("marks each item's head ✓ when it holds and ✗ when it fails, never a number", () => {
    const html = analysisHTML(page(judged), new Map());
    expect(html).toMatch(/data-item="decision:order">\s*<summary><span class="sc s tip"[^>]*title="Holds">✓<\/span><b>Comments are listed oldest first<\/b>/);
    expect(html).toMatch(/data-item="acceptance_criterion:empty" open data-open>\s*<summary><span class="sc s tip"[^>]*title="An empty comment is saved\.">✗<\/span><b>An empty comment is refused<\/b>/);
    expect(html).not.toMatch(/class="sc[^"]*"[^>]*>(0|10)</);
  });

  it("tags a ✗ item the user accepted unproved, and only while it is ✗ and no later remark ends it", () => {
    const remark = { number: 1, criterion: "verify", item: "acceptance_criterion:empty", state: "dispute_accepted", ruling: "accepted", history: [] } as unknown as Remark;
    const withRemark = (result: AgentResult, remarks: Remark[]) => {
      const data = page(result);
      return analysisHTML({ ...data, view: { ...data.view, remarks } }, new Map());
    };
    const tag = '<span class="tag warn">accepted by the user, unproved</span>';
    expect(withRemark(judged, [remark])).toMatch(new RegExp(`data-item="acceptance_criterion:empty"[^]*?<b>An empty comment is refused</b>${tag}</summary>`));
    expect(withRemark(judged, [{ ...remark, ruling: "refused" }])).not.toContain(tag);
    const holds = { ...judged, context: judged.context!.map((c) => (c.item === "acceptance_criterion:empty" ? { ...c, score: 10, note: "" } : c)) };
    expect(withRemark(holds, [remark])).not.toContain(tag);
    // The item changed and failed again: its new remark ends the acceptance.
    expect(withRemark(judged, [remark, { ...remark, number: 2, state: "new", ruling: null }])).not.toContain(tag);
    // The coverage, a human proof and an evidence item say it too.
    const accepted = (item: string) => ({ ...remark, item });
    const proofs = { ...judged, context: [...judged.context!, { item: "proof:empty", score: 0, note: "No video." }] };
    const all = withRemark(proofs, ["coverage:intent", "proof:empty", "evidence:empty"].map(accepted));
    expect(all).toMatch(new RegExp(`Criteria cover it</span><span class="sc[^>]*>✗</span>${tag}`));
    expect(all).toContain(`<span class="mut">No human proof</span>${tag}`);
    expect(all).toMatch(new RegExp(`<span class="mut">Verify</span><span class="sc[^>]*>✗</span>${tag}<span class="mut">Run</span>`));
  });

  it("checks each criterion's human proof, ✓ shown or ✗ missing with what to make, and links the script that makes it", () => {
    const proofs = {
      ...judged,
      context: [
        ...judged.context!,
        { item: "proof:post", score: 10, note: "" },
        { item: "proof:empty", score: 0, note: "Record a video of sending an empty comment." },
      ],
      runs: judged.runs!.map((r) => (r.evidence === "page" ? { ...r, script: ["a1-page-script/.lr-runs/page.spec.ts"] } : r)),
    };
    const html = analysisHTML(page(proofs), new Map());
    expect(html).toMatch(/data-item="acceptance_criterion:post".*?<span class="tag good">✓ shown<\/span><span class="mut">Shown on the page<\/span>/s);
    // A missing proof is in sight on the criterion's line, and says what to make under it.
    expect(html).toMatch(/<b>An empty comment is refused<\/b><span class="tag bad">✗ missing<\/span><\/summary>/);
    expect(html).toContain('<span class="tag bad">✗ missing</span><span class="mut">No human proof</span></div><div class="vnote">Record a video of sending an empty comment.</div>');
    expect(html).toContain('<span class="lk">Shows</span><span>A screenshot of the comment</span>');
    expect(html).toContain('<span class="lk">Script</span><span><a href="files/a1-page-script/.lr-runs/page.spec.ts" download>page.spec.ts</a></span>');
    // Before verify checked it, nothing is said of it.
    expect(analysisHTML(page(null), new Map())).not.toContain("No human proof");
    // A verify remark shows a cross, not a score: a check has none. A reviewer's shows its score.
    expect(remarkBadge({ criterion: "verify", score: 0, blocking: true })).toContain(">✗</span>");
    expect(remarkBadge({ criterion: "bugs", score: 3, blocking: true })).toContain(">3</span>");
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

  it("shows the owner's open disputes of verify's remarks, each linking to its remark's page", () => {
    const over = { number: 4, criterion: "verify", item: "coverage:intent", score: 7, harm: null, reach: null, label: null, title: "The acceptance criteria cover the intent", problem: "Nothing checks a long comment.", locations: [] };
    const owner = step("owner", "answered_disputed", "disputed", "The limit is the column's.");
    const contested = remark({ ...over, state: "dispute_refused" }, [owner, step("a1", "disagree", "dispute_refused", "Nothing says so.")]);
    const data = page(judged);
    const html = analysisHTML({ ...data, view: { ...data.view, remarks: [contested] } }, new Map());
    expect(html).toMatch(/Disputed by the owner.*<a class="pill k-warn" href="findings\/4\.html">Remark 4<\/a>.*The limit is the column&#39;s\..*Verify disagrees.*Nothing says so\./s);
    expect(html).toMatch(/<span class="lk">Remark<\/span><div>Nothing checks a long comment\.<\/div>/);
    expect(analysisHTML(data, new Map())).not.toContain("Disputed by the owner");
    // A fix, and a dispute accepted, are no open disputes.
    const fixed = remark({ ...over, state: "fix_refused" }, [step("owner", "answered_fixed", "fixed", "Done."), step("a1", "not_fixed", "fix_refused", "No.")]);
    const closed = remark({ ...over, state: "dispute_accepted" }, [owner, step("a1", "agree", "dispute_accepted")]);
    expect(analysisHTML({ ...data, view: { ...data.view, remarks: [fixed, closed] } }, new Map())).not.toContain("Disputed by the owner");
    // Nor a dispute the user already refused, nor a code reviewer's dispute: the Review tab lists those.
    const ruled = remark({ ...over, state: "dispute_refused", ruling: "refused" }, [owner, step("a1", "disagree", "dispute_refused", "No."), step("user", "ruling_refused", "dispute_refused", "Fix it.")]);
    const code = remark({ ...over, number: 5, criterion: "bugs", item: null, state: "disputed" }, [owner]);
    expect(analysisHTML({ ...data, view: { ...data.view, remarks: [ruled, code] } }, new Map())).not.toContain("Disputed by the owner");
    // A dispute verify has not judged yet is shown too, with the owner's argument.
    const pending = remark({ ...over, state: "disputed" }, [owner]);
    expect(analysisHTML({ ...data, view: { ...data.view, remarks: [pending] } }, new Map())).toMatch(/Disputed by the owner.*href="findings\/4\.html">Remark 4<\/a>.*The limit is the column&#39;s\./s);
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
      assumptions: [],
      decisions: [],
      evidence: [{ proves: ["c1"], how: "npm test", expect: "Every test passes", shows: "The test report" }],
      diagrams: [
        {
          id: "flow",
          title: "Flow",
          kind: "flow",
          nodes: [
            { id: "ask", label: "User <asks>", type: "human", status: "unchanged" },
            { id: "gate", label: "Answered?", type: "decision", status: "added", note: "lr analyze" },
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
    branch, title: `Title of ${branch}`, after, pullRequestBase: after ?? "main", sha: "s", changes, sharedChangeIds, added: changes.length, removed: 0, pullRequestUrl, rating: null,
  });
  /** A remark on lines of a.ts, open or closed, numbered by its score. */
  const pointOn = (score: number, start: number, end: number, open = true): Remark => remark({ number: score, score, state: open ? "new" : "verified", locations: [at("a.ts", start, end)] });
  /** A chunk's card, from its title to its end. */
  const cardOf = (html: string, title: string) => html.slice(html.indexOf(title), html.indexOf("</section>", html.indexOf(title)));
  /** The numbers of the open remarks the first chunk's card links to. */
  const openOn = (html: string) => [...cardOf(html, "Title of split/one").matchAll(/href="findings\/(\d+)\.html"/g)].map((m) => Number(m[1]));
  /** Two remarks: one on lines 1-2, one on lines 20-21. */
  const scoredBy = (first: number, second: number) => [pointOn(first, 1, 2), pointOn(second, 20, 21)];
  const page = (split: Split | null, remarks: Remark[] = [], agents: Agent[] = []): PageData => {
    const evaluation: Evaluation = {
      id: 3, base: "main", head: "f", baseSha: "b".repeat(40), headSha: "h".repeat(40), intent: "", createdAt: new Date().toISOString(), createdBy: "me", updatedAt: "", analysis: 1,
      criteria: DEFAULT_CRITERIA, manifest: null, agents,
    };
    return {
      project: "p", writtenAt: "", split,
      view: { evaluation, files: [{ path: "a.ts", oldPath: "a.ts", status: "modified", additions: 4, deletions: 0, skipped: null }], commits: [], remarks },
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

  it("tells, on a page lr split made alone, how to add an analysis, and shows no verify verdict nor a pointer to it", () => {
    const data = page(split);
    const analysis = analysisHTML(data, new Map());
    expect(analysis).toContain("No analysis of this branch yet: the reviewers judge the changes against the base alone. Write a manifest");
    expect(analysis).not.toContain("Verify");
    const review = reviewHTML(data.view.evaluation, []);
    expect(review).toContain("No review yet. Once a reviewer runs");
    expect(review).not.toContain("The Analysis tab shows");
  });

  it("shows only once the head is split", () => {
    expect(analysisHTML(page(null), new Map())).not.toContain("#split");
    expect(analysisHTML(page(split), new Map())).toContain('<a href="#split">Split <span class="cnt">3</span></a>');
  });

  it("shows each chunk's three ratings at a glance, then why each holds and its code; a chunk not rated says so", () => {
    const rating = sampleImpact();
    const rated: Split = { ...split, chunks: [{ ...split.chunks[0]!, rating: { ...rating, damage: { ...rating.damage, code: [{ ...rating.damage.code[0]!, side: "base", lineEnd: 1 }] } } }, ...split.chunks.slice(1)] };
    const html = splitHTML(page(rated));
    const card = cardOf(html, "Title of split/one");
    expect(card).toMatch(/<details class="chunk-rating"><summary>.*?Blast radius .*?impact-level high.*?Behavioral complexity .*?impact-level medium.*?Potential damage .*?impact-level low.*?<\/summary>/);
    expect(card).toContain("Check first</b>Check &lt;input&gt; in the report.");
    expect(card).toContain("Every screen reads it.</span></summary>");
    expect(card).toContain('<span class="mono">a.ts:1-2</span>');
    expect(card).toContain("Where &lt;it&gt; runs.");
    expect(card).toContain('<span class="mono">a.ts:1 before the change</span>');
    expect(cardOf(html, "Title of split/two")).toContain("Not rated yet: lr impact gets an agent to rate it.");
    const alone: Split = { ...split, chunks: [split.chunks[0]!] };
    expect(splitHTML(page(alone))).toContain("Its one pull request holds the whole branch: the Analysis tab shows its impact.");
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
    const cardOf = (points: Remark[], changes: Change[]) => openOn(splitHTML(page({ ...split, chunks: [chunk("split/one", null, changes)] }, points)));
    // An earlier pass's lines are at an older commit: they cannot be mapped to this head, so the
    // remark counts for every change of its file, and for none of another file.
    const old = { ...pointOn(2, 1, 2), locations: [{ ...at("a.ts", 1, 2), commit: "o".repeat(40) }] };
    expect(cardOf([old], [change("C1", "a.ts", 40, 41)])).toEqual([2]);
    expect(cardOf([old], [change("C1", "b.ts", 1, 2)])).toEqual([]);
    const removed = { ...pointOn(3, 5, 5), locations: [{ ...at("a.ts", 5, 5), side: "base" as const, commit: "b".repeat(40) }] };
    const deleted: Change = { ...change("C1", "a.ts", 1, 1), headLines: null, wholeFileReason: "deleted" };
    expect(cardOf([removed], [deleted])).toEqual([3]);
    // A base line of a modified file counts for the change that replaces it, read from its hunk's
    // base lines, not for the change at the same numbers of the head.
    const baseSide = { ...pointOn(4, 1, 2), locations: [{ ...at("a.ts", 1, 2), side: "base" as const, commit: "b".repeat(40) }] };
    expect(cardOf([baseSide], [change("C1", "a.ts", 1, 2, { start: 7, end: 9 })])).toEqual([]);
    expect(cardOf([baseSide], [change("C1", "a.ts", 30, 31, { start: 2, end: 3 })])).toEqual([4]);
  });

  it("reads a base line of a renamed file by the name the head gives it", () => {
    const removed = { ...pointOn(5, 2, 2), locations: [{ ...at("a.ts", 2, 2), side: "base" as const, commit: "b".repeat(40) }] };
    const data = page({ ...split, chunks: [chunk("split/one", null, [change("C1", "b.ts", 1, 3, { start: 1, end: 3 })])] }, [removed]);
    const renamed = { ...data, view: { ...data.view, files: [{ path: "b.ts", oldPath: "a.ts", status: "renamed", additions: 1, deletions: 1, skipped: null }] } } as PageData;
    expect(openOn(splitHTML(renamed))).toEqual([5]);
    expect(openOn(splitHTML(data))).toEqual([]);
  });

  it("counts a point by where the owner answered it and where a reviewer says it still fails, at this head", () => {
    const cardOf = (points: Remark[]) => openOn(splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 30, 31)])] }, points)));
    // Its code at an older commit is in a file the head renamed: alone, it touches no change here.
    const earlier = { ...pointOn(4, 1, 2), locations: [{ ...at("old.ts", 1, 2), commit: "o".repeat(40) }] };
    expect(cardOf([earlier])).toEqual([]);
    const answered = { ...earlier, history: [...earlier.history, step("owner", "answered_fixed", "fixed", "Moved.", [{ ...at("a.ts", 30, 30), role: "change" as const }])] };
    expect(cardOf([answered])).toEqual([4]);
    const refused = { ...earlier, history: [...earlier.history, step("a1", "not_fixed", "fix_refused", "Still here.", [at("a.ts", 31, 31)])] };
    expect(cardOf([refused])).toEqual([4]);
  });

  it("shows the lines each change and each chunk removes", () => {
    const removing: Change = { ...change("C1", "a.ts", 1, 2), added: 2, removed: 3 };
    const html = splitHTML(page({ ...split, chunks: [{ ...chunk("split/one", null, [removing]), added: 2, removed: 5 }] }));
    expect(html).toContain('<span class="plus">+2</span> <span class="minus">−5</span></div>');
    expect(html).toContain('lines 1–2 · <span class="plus">+2</span> <span class="minus">−3</span>');
  });

  it("counts a point touching either end of a change", () => {
    const openFor = (start: number, end: number) => openOn(splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", start, end)])] }, scoredBy(9, 3))));
    expect(openFor(21, 30)).toEqual([3]);
    expect(openFor(3, 20)).toEqual([3]);
    expect(openFor(2, 19)).toEqual([9]);
    expect(openFor(3, 19)).toEqual([]);
  });

  it("shows each chunk's open remarks, counted and linked to their pages, instead of a score", () => {
    const html = splitHTML(page(split, scoredBy(9, 4)));
    const one = cardOf(html, "Title of split/one");
    expect(one).toContain('<span class="tag warn chunk-open">2 open remarks</span>');
    expect(one).toContain('<div><a href="findings/4.html">Remark 4</a> <span class="mut">A problem</span></div><div><a href="findings/9.html">Remark 9</a> <span class="mut">A problem</span></div>');
    expect(html).not.toMatch(/class="sc /);
    expect(cardOf(html, "Title of split/two")).toContain("not reviewed on this head");
    const single = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] }, [pointOn(7, 1, 2)]));
    expect(single).toContain('<span class="tag warn chunk-open">1 open remark</span>');
  });

  it("says nothing of remarks on a branch no reviewer looked at, and says a chunk is clean once one handed in", () => {
    const reviewer = { id: "a1", runner: "claude", model: null, criteria: ["bugs"], status: "done", result: null, headSha: "h".repeat(40) } as unknown as Agent;
    const one: Split = { ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 50, 51)])] };
    const card = (html: string) => cardOf(html, "Title of split/one");
    expect(card(splitHTML(page(one)))).not.toMatch(/remark|review/);
    // Verify's remarks are about the request: alone, they say nobody looked at the code, even on its lines.
    const verifyRemark = remark({ number: 1, criterion: "verify", locations: [at("a.ts", 50, 51)] });
    expect(card(splitHTML(page(one, [verifyRemark])))).not.toMatch(/remark|review/);
    expect(card(splitHTML(page(one, [], [reviewer])))).toContain("no open remark on its code");
    expect(card(splitHTML(page(one, scoredBy(9, 3), [reviewer])))).toContain("no open remark on its code");
    expect(card(splitHTML(page(one, [], [{ ...reviewer, status: "waiting" }])))).toContain('<span class="tag warn">reviewers at work</span>');
    expect(card(splitHTML(page(one, [], [{ ...reviewer, status: "waiting" }])))).not.toContain("no open remark");
  });

  it("never calls a chunk clean when no reviewer handed in on this head, nor while one is at work", () => {
    const reviewer = { id: "a1", runner: "claude", model: null, criteria: ["bugs"], status: "done", result: null, headSha: "h".repeat(40) } as unknown as Agent;
    const one: Split = { ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 50, 51)])] };
    const card = (html: string) => cardOf(html, "Title of split/one");
    // A pass on an earlier head says nothing of the code that came after it.
    const earlier = card(splitHTML(page(one, [], [{ ...reviewer, headSha: "o".repeat(40) }])));
    expect(earlier).toContain("not reviewed on this head");
    expect(earlier).not.toContain("no open remark");
    // Remarks of an earlier pass, none on this chunk, and no pass on this head.
    expect(card(splitHTML(page(one, scoredBy(9, 3), [{ ...reviewer, headSha: "o".repeat(40) }])))).toContain("not reviewed on this head");
    // One reviewer done on this head, another still at work: more remarks may come.
    const busy = card(splitHTML(page(one, [], [reviewer, { ...reviewer, id: "a2", status: "waiting" }])));
    expect(busy).toContain('<span class="tag warn">reviewers at work</span>');
    expect(busy).not.toContain("no open remark");
    // Open remarks show on a chunk whatever the head they were raised on.
    const open = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] }, scoredBy(9, 3), [{ ...reviewer, headSha: "o".repeat(40) }]));
    expect(openOn(open)).toEqual([9]);
  });

  it("leaves the closed remarks out of a chunk's open remarks", () => {
    const html = splitHTML(page({ ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] }, [pointOn(2, 1, 2, false), pointOn(9, 2, 2)]));
    expect(openOn(html)).toEqual([9]);
  });

  it("leaves out of a chunk the points on lines of the same file it does not hold, and gives a whole-file change all of them", () => {
    const hunkOnly: Split = { ...split, chunks: [chunk("split/one", null, [change("C1", "a.ts", 1, 2)])] };
    expect(openOn(splitHTML(page(hunkOnly, scoredBy(9, 3))))).toEqual([9]);
    const wholeFile: Change = { ...change("C1", "a.ts", 1, 1), headLines: null, wholeFileReason: "mode" };
    const whole: Split = { ...split, chunks: [chunk("split/one", null, [wholeFile])] };
    const html = splitHTML(page(whole, scoredBy(9, 3)));
    expect(openOn(html)).toEqual([3, 9]);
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
});

describe("a remark's page", () => {
  it("links to its neighbours in the Review tab's order, group by group and the most severe first, then the closed verify remarks", () => {
    const list = [
      remark({ number: 1, score: 3, blocking: false }),
      remark({ number: 2, score: 1 }),
      remark({ number: 3, score: 5, state: "verified" }),
      remark({ number: 4, score: 4 }),
      remark({ number: 5, criterion: "verify", item: "coverage:intent", score: 0, state: "verified" }),
      remark({ number: 6, score: 2, state: "verified" }),
      remark({ number: 7, score: 2, state: "fixed" }),
      remark({ number: 8, score: 6, state: "dispute_refused" }),
      remark({ number: 9, criterion: "verify", item: "coverage:intent", score: 0 }),
    ];
    const remarkNumbersInOrder = readingOrder(list);
    expect(remarkNumbersInOrder).toEqual([8, 2, 4, 9, 1, 7, 3, 6, 5]);
    const page = (n: number) => remarkPageHTML(list[n - 1]!, { project: "p", evaluation: evaluation([]), remarkNumbersInOrder, css: "", icon: "" });
    expect(page(4)).toMatch(/href="2\.html">← Previous.*href="9\.html">Next →/s);
    expect(page(8)).toContain('<span class="btn sm" aria-disabled="true">← Previous</span>');
    expect(page(5)).toContain('<span class="btn sm" aria-disabled="true">Next →</span>');
  });
  it("shows in its history the code of each step: where the owner fixed it, and where its reviewer says it still is", () => {
    const code = (text: string, n: number): Extract => ({ ...at("a.ts", n), lines: [{ t: " ", o: n, n, text }] });
    const r = remark({ state: "fix_refused" }, [
      step("owner", "answered_fixed", "fixed", "Fixed.", [{ ...code("return x * 3;", 4), role: "change" }]),
      step("a2", "not_fixed", "fix_refused", "Still wrong.", [code("return x * 2;", 9)]),
    ]);
    const html = remarkPageHTML(r, { project: "p", evaluation: evaluation([]), remarkNumbersInOrder: [1], css: "", icon: "" });
    expect(html).toMatch(/the owner says it is fixed.*The fix.*return x \* 3;.*fix refused.*return x \* 2;/s);
  });
  it("shows the parts of the remark's family, then its fix, with how its reviewer knows folded, and its Markdown for a forge comment", () => {
    const html = remarkPageHTML(remark({ proof: "Run on two items, the total doubles.", fix: "Add it once." }), { project: "p", evaluation: evaluation([]), remarkNumbersInOrder: [1], css: "", icon: "" });
    expect(html).toMatch(/<span class="tag lbl">bug<\/span>.*When.*Two items are in the cart\..*Result.*Its detail\..*Fix.*Add it once\..*<details class="how-known"><summary>How we know<\/summary>.*Run on two items, the total doubles\./s);
    expect(html).toContain('<textarea readonly aria-label="Markdown of remark 1"');
    expect(html).toContain("`bug` **A problem**\n\n- **When:** Two items are in the cart.\n- **Result:** Its detail.\n- **Fix:** Add it once.\n- **Where:** `a.ts:2`\n\n&lt;details&gt;&lt;summary&gt;How we know&lt;/summary&gt;\n\nRun on two items, the total doubles.\n&lt;/details&gt;\n");
  });
  it("shows a structure remark as what the code is and what it costs, and no Markdown for verify's", () => {
    const parts = { label: "duplication" as const, when: "", result: "", observation: "The rate is written twice.", cost: "One copy will be missed." };
    const html = remarkPageHTML(remark(parts), { project: "p", evaluation: evaluation([]), remarkNumbersInOrder: [1], css: "", icon: "" });
    expect(html).toMatch(/Observation.*The rate is written twice\..*Cost.*One copy will be missed\./s);
    const check = remarkPageHTML(remark({ criterion: "verify", item: "coverage:intent", label: null, when: "", result: "", problem: "Nothing checks a long comment.", locations: [] }), { project: "p", evaluation: evaluation([]), remarkNumbersInOrder: [1], css: "", icon: "" });
    expect(check).toMatch(/Problem.*Nothing checks a long comment\./s);
    expect(check).not.toContain("<textarea");
  });
});

describe("remarkMarkdown", () => {
  it("keeps each part on its own line of the list, its line breaks turned to spaces", () => {
    const md = remarkMarkdown({ label: "bug", title: "T", when: "One.\nTwo.", result: "Three.\n\nFour.", observation: "", cost: "", problem: "", fix: "Fix.", proof: "", locations: [] });
    expect(md).toBe("`bug` **T**\n\n- **When:** One. Two.\n- **Result:** Three. Four.\n- **Fix:** Fix.\n");
  });
  it("says where its code is, with only the path and lines as code", () => {
    const at = (side: "head" | "base", lineEnd: number) => ({ path: "src/a.ts", lineStart: 3, lineEnd, side, role: "problem" as const, note: "", commit: "c", lines: [] });
    const md = remarkMarkdown({ label: "bug", title: "T", when: "W.", result: "R.", observation: "", cost: "", problem: "", fix: "", proof: "", locations: [at("head", 5), at("base", 3)] });
    expect(md).toContain("- **Where:** `src/a.ts:3-5`, `src/a.ts:3` before the change\n");
  });
  it("shows a reviewer's markup as typed outside its code spans, and mentions no one", () => {
    const md = remarkMarkdown({ label: "bug", title: "A *star* in `a*b`", when: "A `<details>` tag and <details> for @nestjs/core in #12.", result: "R.", observation: "", cost: "", problem: "", fix: "", proof: "Line one <b>\nline_two", locations: [] });
    expect(md).toContain("**A \\*star\\* in `a*b`**");
    expect(md).toContain("- **When:** A `<details>` tag and \\<details\\> for @\u2060nestjs/core in #\u206012.");
    expect(md).toContain("<details><summary>How we know</summary>\n\nLine one \\<b\\>\nline\\_two\n</details>");
  });
});
