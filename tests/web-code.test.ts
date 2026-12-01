import { describe, expect, it } from "vitest";
import { parseRoute } from "../web/route.ts";
import { hiddenByDefault, visibleFiles, type CodeOptions } from "../web/code.ts";
import type { Scored } from "../web/evaluation.ts";


describe("code page files", () => {
  const file = (path: string, skipped: Scored["file"]["skipped"], score: number | null): Scored => ({
    file: { path, oldPath: path, status: skipped === "deleted" ? "deleted" : "modified", additions: 0, deletions: 0, skipped, parts: [] },
    index: 0,
    parts: [],
    score,
  });
  const o = (over: Partial<CodeOptions> = {}): CodeOptions => ({ lens: "all", fold: false, foldAt: 9, weakOnly: false, weakAt: 8, shown: new Map(), ...over });
  const files = [file("a.ts", null, 9), file("b.ts", null, 4), file("gone.ts", "deleted", null), file("yarn.lock", "generated", null)];

  it("hides deleted and generated files by default, and shows what the reader asks", () => {
    expect(hiddenByDefault(files[2]!.file)).toBe(true);
    expect(visibleFiles(files, o()).map((f) => f.file.path)).toEqual(["a.ts", "b.ts"]);
    expect(visibleFiles(files, o({ shown: new Map([["gone.ts", true], ["a.ts", false]]) })).map((f) => f.file.path)).toEqual(["b.ts", "gone.ts"]);
  });

  it("keeps only the files below a score when asked", () => {
    expect(visibleFiles(files, o({ weakOnly: true, weakAt: 8 })).map((f) => f.file.path)).toEqual(["b.ts"]);
  });
});

describe("page routes", () => {
  it("shows the Summary by default and the Code with an optional part", () => {
    expect(parseRoute("")).toEqual({ page: "summary" });
    expect(parseRoute("#code")).toEqual({ page: "code", part: null });
    expect(parseRoute("#code/P12")).toEqual({ page: "code", part: "P12" });
  });
});
