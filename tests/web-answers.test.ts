import { describe, expect, it } from "vitest";
import type { AttentionPointView } from "../src/core/model.ts";
import { answersHTML } from "../web/answers.ts";

const point = (over: Partial<AttentionPointView> = {}): AttentionPointView => ({
  index: 0, kind: "risk", level: "unsure", text: "Ran under PHP 8.5 only.", options: [], choice: null, refs: [], since: null, answers: [], missing: [], unasked: [], ...over,
});

describe("UI: attention point answers", () => {
  it("shows each reviewer's answer with its note, then who has not answered", () => {
    const html = answersHTML(point({
      answers: [
        { pid: "a", name: "alice", answer: "verified", note: "Ran it under <PHP 8.4>.", at: "", revision: 1 },
        { pid: "b", name: "bob", answer: "out-of-scope", note: null, at: "", revision: 1 },
      ],
      missing: [{ pid: "c", name: "carol" }, { pid: "d", name: "dan" }],
    }));
    expect(html).toContain('<span class="pill k-ok">verified</span><b>alice</b><div class="desc">Ran it under &lt;PHP 8.4&gt;.</div>');
    expect(html).toContain('<span class="pill k-nit">out of scope</span><b>bob</b></div>');
    expect(html).toContain('<span class="pill k-warn">no answer</span><span class="mut">carol, dan</span>');
    expect(html.indexOf("alice")).toBeLessThan(html.indexOf("carol"));
  });

  it("marks an answer given on an earlier revision than the published one", () => {
    const p = point({ answers: [{ pid: "a", name: "alice", answer: "verified", note: null, at: "", revision: 1 }] });
    expect(answersHTML(p, 3)).toContain('<b>alice</b><span class="mut" title="The code may have changed since this answer">on revision 1</span>');
    expect(answersHTML(p, 1)).not.toContain("on revision");
    expect(answersHTML(p)).not.toContain("on revision");
  });

  it("shows nothing without reviewers", () => {
    expect(answersHTML(point())).toBe("");
    expect(answersHTML(undefined)).toBe("");
  });
});

describe("UI: answers to a decision", () => {
  it("reads as an opinion on the owner's choice, not as a verification", () => {
    const html = answersHTML(point({
      kind: "decision",
      answers: [
        { pid: "a", name: "alice", answer: "verified", note: null, at: "", revision: 1 },
        { pid: "b", name: "bob", answer: "not-verified", note: null, at: "", revision: 1 },
        { pid: "c", name: "carol", answer: "out-of-scope", note: null, at: "", revision: 1 },
      ],
    }));
    expect(html).toContain('<span class="pill k-ok">agrees with the choice</span><b>alice</b>');
    expect(html).toContain('<span class="pill k-warn">doubts the choice</span><b>bob</b>');
    expect(html).toContain('<span class="pill k-nit">no opinion</span><b>carol</b>');
    expect(html).not.toContain(">verified<");
  });
});
