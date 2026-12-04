import { ALL_CRITERIA } from "../src/core/scores.ts";
import { describe, expect, it } from "vitest";
import { fileHTML, type CodeOptions } from "../web/code.ts";
import type { Scored } from "../web/evaluation.ts";
import { verificationHTML, type ManifestView } from "../web/manifest.ts";
import { diagramSVG } from "../web/diagram.ts";
import { responsesHTML } from "../web/responses.ts";
import { validateManifest } from "../src/core/manifest.ts";
import type { DiffLine, Evaluation, Manifest, OwnerResponse, Part } from "../src/core/model.ts";
import type { FindingRef, Note } from "../src/core/scores.ts";

const add = (n: number, text = `zz${n}`): DiffLine => ({ t: "+", o: null, n, text });

describe("the Code page", () => {
  const part = (id: string, from: number): Part => ({ id, path: "a.ts", lines: [from, from + 1, from + 2].map((n) => add(n)) });
  const note = (score: number): Note => ({ agent: "a1", criterion: "bugs", score, note: score < 10 ? `note ${score}` : "" });
  const scored = (parts: [Part, number][]): Scored => ({
    file: { path: "a.ts", oldPath: "a.ts", status: "modified", additions: 9, deletions: 0, skipped: null, parts: parts.map(([p]) => p) },
    index: 0,
    parts: parts.map(([p, s]) => ({ part: p, score: s, notes: [note(s)] })),
    score: Math.min(...parts.map(([, s]) => s)),
  });
  const finding = (over: Partial<FindingRef>): FindingRef => ({ agent: "a1", id: "1.a1.1", part: "P1", criterion: "bugs", score: 3, lineStart: null, lineEnd: null, title: "T", detail: "", ...over });
  const o = (over: Partial<CodeOptions> = {}): CodeOptions => ({ lens: ALL_CRITERIA, fold: true, foldAt: 9, weakOnly: false, weakAt: 8, shown: new Map(), ...over });
  const f = scored([[part("P1", 1), 10], [part("P2", 10), 9], [part("P3", 20), 5]]);
  const folded = (html: string) => [...html.matchAll(/class="part folded" id="part-(P\d+)"/g)].map((m) => m[1]);

  it("folds the parts scored at or above the mark, unless opened or a finding there scores below it", () => {
    expect(folded(fileHTML(f, [], o(), ["bugs"], new Set()))).toEqual(["P1", "P2"]);
    expect(folded(fileHTML(f, [], o({ foldAt: 10 }), ["bugs"], new Set()))).toEqual(["P1"]);
    expect(folded(fileHTML(f, [], o(), ["bugs"], new Set(["P1"])))).toEqual(["P2"]);
    expect(folded(fileHTML(f, [finding({ part: "P2", score: 4 })], o(), ["bugs"], new Set()))).toEqual(["P1"]);
    expect(folded(fileHTML(f, [], o({ fold: false }), ["bugs"], new Set()))).toEqual([]);
  });

  it("shows a finding under the last line it points at, and one with no line under its part", () => {
    const html = fileHTML(f, [finding({ part: "P3", lineStart: 20, lineEnd: 21, title: "Ranged" }), finding({ part: "P3", title: "Whole part" })], o(), ["bugs"], new Set());
    const at = (s: string) => html.indexOf(s);
    expect(at("zz21")).toBeLessThan(at("Ranged"));
    expect(at("Ranged")).toBeLessThan(at("zz22"));
    expect(html).toMatch(/class="part-f">.*Whole part/s);
    // Under another criterion's lens, the finding is not shown.
    expect(fileHTML(f, [finding({ part: "P3", lineStart: 20, title: "Ranged" })], o({ lens: "security" }), ["security"], new Set())).not.toContain("Ranged");
  });
});

describe("the verification on the Summary page", () => {
  const m = { proofs: [{ id: "p", title: "f(2) is 4", kind: "command", command: "node f.js 2", output: "4" }], checks: [], media: [] } as unknown as Manifest;
  const view = (notes: [string, Note[]][] = []): ManifestView => ({ notes: new Map(notes), lens: ALL_CRITERIA, open: new Map(), fileUrl: (n) => `files/${n}` });

  it("says when nothing shows that the change works", () => {
    expect(verificationHTML(null, view(), true)).toContain("No verification");
    expect(verificationHTML({ ...m, proofs: [] }, view(), true)).toContain("No verification");
  });

  it("shows each proof, with what the agents judging the proofs made of it", () => {
    const waiting = verificationHTML(m, view(), true);
    expect(waiting).toContain("$ node f.js 2");
    expect(waiting).toContain("Not checked yet.");
    const unjudged = verificationHTML(m, view(), false);
    expect(unjudged).toContain("nobody checks them");
    expect(unjudged).not.toContain("Not checked yet.");
    const checked = verificationHTML(m, view([["proof:p", [{ agent: "a1", criterion: "intent", score: 4, note: "It prints 5." }]]]), true);
    expect(checked).toContain("It prints 5.");
    expect(checked).not.toContain("Not checked yet.");
    expect(checked).toMatch(/class="sc[^"]*"[^>]*>4</);
  });
});

describe("the responses on the Summary page", () => {
  const point = (n: number, title: string) => ({ id: `1.a1.${n}`, evaluation: 1, criterion: "bugs", score: 3, title, detail: "", where: "a.ts:2" });
  const response = (n: number, status: OwnerResponse["status"], contest: string | null): OwnerResponse => ({
    finding: `1.a1.${n}`, status, text: `Answer <${n}>`, point: point(n, `Point ${n}`), reason: "finding", contest,
  });
  const evaluation = (verdicts: { finding: string; verdict: string }[]) =>
    ({
      id: 2,
      previous: 1,
      responses: [response(1, "fixed", null), response(2, "disputed", "C1"), response(3, "disputed", "C2")],
      settled: [{ evaluation: 0, contest: "C4", point: point(9, "Old point"), text: "By design." }],
      agents: [{ id: "a1", criteria: ["bugs"], status: "done", result: { summary: [], parts: [], findings: [], context: [], verdicts: verdicts.map((v) => ({ ...v, criterion: "bugs", note: `Note on ${v.finding}` })) } }],
    }) as unknown as Evaluation;

  it("shows each response with the reviewers' verdict, and numbers the contestations for the user", () => {
    const html = responsesHTML(evaluation([{ finding: "1.a1.1", verdict: "not_fixed" }, { finding: "1.a1.2", verdict: "agree" }, { finding: "1.a1.3", verdict: "disagree" }]), false);
    expect(html).toContain("Responses to evaluation #1");
    expect(html).toContain('2 contestations: <a href="#resp-1.a1.2">C1</a>, <a href="#resp-1.a1.3">C2</a>.');
    expect(html).toContain('<span class="pill k-ok">fixed</span>');
    expect(html).toContain('<span class="pill k-warn">C2 · disputed</span>');
    expect(html).toContain("not fixed</span>");
    expect(html).toContain("reviewer agrees</span>");
    expect(html).toContain("reviewer disagrees</span>");
    expect(html).toContain("Answer &lt;1&gt;");
    // A response whose fix was not accepted opens by itself.
    expect(html).toMatch(/<details class="resp" id="resp-1\.a1\.1" open>/);
    expect(html).toContain("1 point closed earlier");
    expect(html).toContain("#0 C4");
  });

  it("says when no reviewer judged a response yet, and shows nothing on a first round", () => {
    expect(responsesHTML(evaluation([]), true)).toContain("Reviewers at work.");
    expect(responsesHTML(evaluation([]), false)).toContain("No reviewer of this round judges this criterion: not checked.");
    expect(responsesHTML({ id: 1, agents: [] } as unknown as Evaluation, false)).toBe("");
    // A fresh analysis answers nothing, but shows the points closed before it.
    const fresh = responsesHTML({ ...evaluation([]), previous: null, responses: [] } as Evaluation, false);
    expect(fresh).toContain("<h2>Points closed earlier</h2>");
    expect(fresh).not.toContain("#null");
    expect(fresh).toContain("#0 C4");
  });
});

describe("a diagram", () => {
  it("draws every node and edge with its status, and escapes the owner's text", () => {
    const { manifest } = validateManifest({
      proofs: [{ title: "a", command: "b" }],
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
