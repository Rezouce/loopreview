import { ALL_CRITERIA } from "../src/core/scores.ts";
import { describe, expect, it, vi } from "vitest";
import { parseRoute } from "../web/route.ts";
import { hiddenByDefault, renderCode, visibleFiles, type CodeOptions } from "../web/code.ts";
import type { Scored } from "../web/shell.ts";


describe("code page files", () => {
  const file = (path: string, skipped: Scored["file"]["skipped"], score: number | null): Scored => ({
    file: { path, oldPath: path, status: skipped === "deleted" ? "deleted" : "modified", additions: 0, deletions: 0, skipped, parts: [] },
    index: 0,
    parts: [],
    fileLevelPoints: [],
    score,
  });
  const o = (over: Partial<CodeOptions> = {}): CodeOptions => ({ lens: ALL_CRITERIA, fold: false, foldAt: 9, weakOnly: false, weakAt: 8, shown: new Map(), ...over });
  const files = [file("a.ts", null, 9), file("b.ts", null, 4), file("gone.ts", "deleted", null), file("yarn.lock", "generated", null)];

  it("hides deleted and generated files by default, and shows what the reader asks", () => {
    expect(hiddenByDefault(files[2]!)).toBe(true);
    expect(visibleFiles(files, o()).map((f) => f.file.path)).toEqual(["a.ts", "b.ts"]);
    expect(visibleFiles(files, o({ shown: new Map([["gone.ts", true], ["a.ts", false]]) })).map((f) => f.file.path)).toEqual(["b.ts", "gone.ts"]);
  });

  it("keeps only the files below a score when asked", () => {
    expect(visibleFiles(files, o({ weakOnly: true, weakAt: 8 })).map((f) => f.file.path)).toEqual(["b.ts"]);
  });

  it("keeps both score thresholds when an input is cleared", () => {
    const saved = new Map([["foldAt", "7"], ["weakAt", "6"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key.slice(3)) ?? null,
      setItem: (key: string, value: string) => saved.set(key.slice(3), value),
    });
    vi.stubGlobal("window", { scrollY: 0, scrollTo: () => {} });
    vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [] });
    const app = { innerHTML: "", onchange: null } as unknown as HTMLElement;
    const evaluation = { id: 1, head: "feature", base: "main", createdBy: "me", createdAt: new Date().toISOString(), agents: [], criteria: [] };
    try {
      renderCode(app, { project: "app", writtenAt: "", view: { evaluation, files: [], commits: [], earlier: [] } } as never, null);
      for (const act of ["fold-at", "weak-at", "fold"]) {
        app.onchange!({ target: { dataset: { act }, value: "", checked: true } } as unknown as Event);
      }
      expect(app.innerHTML).toContain('value="7" data-act="fold-at"');
      expect(app.innerHTML).toContain('value="6" data-act="weak-at"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("page routes", () => {
  it("leaves the tab to the page by default, and opens the Code at a part or a finding", () => {
    expect(parseRoute("")).toEqual({ page: "default" });
    expect(parseRoute("#request")).toEqual({ page: "request" });
    expect(parseRoute("#review")).toEqual({ page: "review" });
    expect(parseRoute("#code")).toEqual({ page: "code", part: null, finding: null });
    expect(parseRoute("#code/P12")).toEqual({ page: "code", part: "P12", finding: null });
    expect(parseRoute("#finding/4.a2.3")).toEqual({ page: "code", part: null, finding: "4.a2.3" });
  });
});
