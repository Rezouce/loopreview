import { describe, expect, it } from "vitest";
import { parseDiff } from "../src/core/diff.ts";
import { mapLine, mapRange, rangeChanged } from "../src/core/linemap.ts";
import type { Hunk } from "../src/core/model.ts";

const SAMPLE = `diff --git a/src/a.ts b/src/a.ts
index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,5 @@ export function f()
 const a = 1
-const b = 2
+const b = 3
+const c = 4
 const d = 5
 const e = 6
\\ No newline at end of file
diff --git a/new file.txt b/new file.txt
new file mode 100644
index 0000000000000000000000000000000000000000..3333333333333333333333333333333333333333
--- /dev/null
+++ b/new file.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/old.txt b/old.txt
deleted file mode 100644
index 4444444444444444444444444444444444444444..0000000000000000000000000000000000000000
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/x.png b/x.png
new file mode 100644
index 0000000000000000000000000000000000000000..5555555555555555555555555555555555555555
Binary files /dev/null and b/x.png differ
diff --git a/from.ts b/to.ts
similarity index 90%
rename from from.ts
rename to to.ts
index 6666666666666666666666666666666666666666..7777777777777777777777777777777777777777 100644
--- a/from.ts
+++ b/to.ts
@@ -2 +2 @@
-x
+y
`;

describe("parseDiff", () => {
  const files = parseDiff(SAMPLE);

  it("reads each file with its status", () => {
    expect(files.map((f) => [f.path, f.status, f.binary])).toEqual([
      ["src/a.ts", "modified", false],
      ["new file.txt", "added", false],
      ["old.txt", "deleted", false],
      ["x.png", "added", true],
      ["to.ts", "renamed", false],
    ]);
    expect(files[4]!.oldPath).toBe("from.ts");
    expect(files[1]!.oldBlob).toBeNull();
    expect(files[0]!.newBlob).toBe("2222222222222222222222222222222222222222");
  });

  it("numbers the lines on both sides", () => {
    const h = files[0]!.hunks[0]!;
    expect(h.header).toBe("export function f()");
    expect(h.lines.map((l) => `${l.t}${l.o ?? "_"}/${l.n ?? "_"} ${l.text}`)).toEqual([
      " 1/1 const a = 1",
      "-2/_ const b = 2",
      "+_/2 const b = 3",
      "+_/3 const c = 4",
      " 3/4 const d = 5",
      " 4/5 const e = 6",
    ]);
    expect(files[0]!.additions).toBe(2);
    expect(files[0]!.deletions).toBe(1);
  });

  it("handles implicit counts (@@ -2 +2 @@)", () => {
    expect(files[4]!.hunks[0]).toMatchObject({ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 });
    expect(files[2]!.hunks[0]).toMatchObject({ oldStart: 1, oldCount: 1, newStart: 0, newCount: 0 });
  });

  // The accented name is the point: git quotes non-ASCII paths as octal UTF-8 bytes.
  it("decodes quoted paths", () => {
    const quoted = `diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"\nindex 1..2 100644\nBinary files "a/caf\\303\\251.txt" and "b/caf\\303\\251.txt" differ\n`;
    expect(parseDiff(quoted)[0]!.path).toBe("café.txt");
  });
});

const hunk = (oldStart: number, oldCount: number, newStart: number, newCount: number): Hunk => ({
  oldStart, oldCount, newStart, newCount, header: "", lines: [],
});

describe("mapLine", () => {
  it("shifts after an insertion", () => {
    const hs = [hunk(5, 0, 6, 2)];
    expect(mapLine(hs, 5)).toEqual({ line: 5, changed: false });
    expect(mapLine(hs, 6)).toEqual({ line: 8, changed: false });
  });

  it("shifts after a deletion", () => {
    const hs = [hunk(5, 2, 4, 0)];
    expect(mapLine(hs, 4)).toEqual({ line: 4, changed: false });
    expect(mapLine(hs, 5).changed).toBe(true);
    expect(mapLine(hs, 7)).toEqual({ line: 5, changed: false });
  });

  it("adds up several hunks", () => {
    const hs = [hunk(2, 1, 2, 3), hunk(10, 2, 11, 0)];
    expect(mapLine(hs, 1).line).toBe(1);
    expect(mapLine(hs, 5).line).toBe(7);
    expect(mapLine(hs, 15).line).toBe(15);
  });

  it("reports a touched range, including by an insertion in the middle", () => {
    expect(rangeChanged([hunk(5, 1, 5, 1)], 3, 6)).toBe(true);
    expect(rangeChanged([hunk(5, 0, 6, 1)], 3, 6)).toBe(true);
    expect(rangeChanged([hunk(6, 0, 7, 1)], 3, 6)).toBe(false);
    expect(mapRange([hunk(0, 0, 1, 3)], 4, 6)).toEqual({ start: 7, end: 9, outdated: false });
  });
});
