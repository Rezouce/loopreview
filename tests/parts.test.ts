import { describe, expect, it } from "vitest";
import type { DiffLine } from "../src/core/model.ts";
import { cutParts, partRange, sliceHunk } from "../src/core/parts.ts";
import { parseDiff } from "../src/core/diff.ts";
import { isGenerated } from "../src/core/generated.ts";

const add = (n: number, text = "x"): DiffLine => ({ t: "+", o: null, n, text });
const ctx = (o: number, n: number, text = "x"): DiffLine => ({ t: " ", o, n, text });
const del = (o: number, text = "x"): DiffLine => ({ t: "-", o, n: null, text });

describe("sliceHunk", () => {
  it("keeps a small hunk whole", () => {
    const lines = [ctx(1, 1), add(2), add(3), ctx(2, 4)];
    expect(sliceHunk(lines)).toEqual([lines]);
  });

  it("cuts where unchanged code separates two changes of a few lines each", () => {
    const lines = [...[1, 2, 3, 4].map((n) => add(n)), ctx(1, 5), ...[6, 7, 8, 9].map((n) => add(n))];
    const parts = sliceHunk(lines);
    expect(parts).toHaveLength(2);
    expect(parts[0]!.at(-1)).toEqual(ctx(1, 5));
  });

  it("does not cut off a tiny tail", () => {
    const lines = [...[1, 2, 3, 4].map((n) => add(n)), ctx(1, 5), add(6)];
    expect(sliceHunk(lines)).toHaveLength(1);
  });

  it("cuts a long new file at blank lines, and at the hard limit without them", () => {
    const withBlanks = Array.from({ length: 30 }, (_, i) => add(i + 1, i % 10 === 9 ? "" : "code"));
    expect(sliceHunk(withBlanks).length).toBeGreaterThan(1);
    const dense = Array.from({ length: 100 }, (_, i) => add(i + 1, "code"));
    expect(sliceHunk(dense).every((p) => p.length <= 40)).toBe(true);
  });
});

describe("cutParts", () => {
  it("numbers parts across files and skips generated and binary files", () => {
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
      "diff --git a/package-lock.json b/package-lock.json",
      "--- a/package-lock.json",
      "+++ b/package-lock.json",
      "@@ -1 +1 @@",
      "-1",
      "+2",
      "diff --git a/c.ts b/c.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/c.ts",
      "@@ -0,0 +1 @@",
      "+c",
      "diff --git a/old.ts b/old.ts",
      "deleted file mode 100644",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-a",
      "-b",
    ].join("\n");
    const files = cutParts(parseDiff(diff), isGenerated);
    expect(files.map((f) => [f.path, f.skipped, f.parts.map((p) => p.id)])).toEqual([
      ["a.ts", null, ["P1"]],
      ["package-lock.json", "generated", []],
      ["c.ts", null, ["P2"]],
      ["old.ts", "deleted", []],
    ]);
  });
});

describe("partRange", () => {
  it("uses the new lines, or the old ones for a part that only removes", () => {
    expect(partRange({ id: "P1", path: "a", lines: [ctx(1, 1), add(2), del(2)] })).toEqual({ side: "new", start: 1, end: 2 });
    expect(partRange({ id: "P1", path: "a", lines: [ctx(1, 1), del(2), del(3)] })).toEqual({ side: "old", start: 1, end: 3 });
  });
});
