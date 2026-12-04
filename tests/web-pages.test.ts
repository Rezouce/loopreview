import { ALL_CRITERIA } from "../src/core/scores.ts";
import { describe, expect, it } from "vitest";
import { fileHTML, type CodeOptions } from "../web/code.ts";
import type { Scored } from "../web/evaluation.ts";
import { verificationHTML, type ManifestView } from "../web/manifest.ts";
import type { DiffLine, Manifest, Part } from "../src/core/model.ts";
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
