import { describe, expect, it } from "vitest";
import { parseDiff } from "../src/core/diff.ts";
import { isGenerated } from "../src/core/generated.ts";
import { projectName, repoNameFromUrl } from "../src/core/projects.ts";

describe("parseDiff", () => {
  it("reads additions, deletions, renames, binary files and quoted paths", () => {
    const files = parseDiff(
      [
        "diff --git a/src/a.ts b/src/a.ts",
        "index 1111111..2222222 100644",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,3 +1,3 @@ function f()",
        " keep",
        "-old",
        "+new",
        " keep",
        "diff --git a/old name.ts b/new name.ts",
        "similarity index 90%",
        "rename from old name.ts",
        "rename to new name.ts",
        "diff --git a/logo.png b/logo.png",
        "new file mode 100644",
        "Binary files /dev/null and b/logo.png differ",
        'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"',
        "deleted file mode 100644",
        '--- "a/caf\\303\\251.ts"',
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-x",
      ].join("\n"),
    );
    expect(files.map((f) => [f.path, f.oldPath, f.status, f.binary, f.additions, f.deletions])).toEqual([
      ["src/a.ts", "src/a.ts", "modified", false, 1, 1],
      ["new name.ts", "old name.ts", "renamed", false, 0, 0],
      ["logo.png", "logo.png", "added", true, 0, 0],
      ["café.ts", "café.ts", "deleted", false, 0, 1],
    ]);
    expect(files[0]!.hunks[0]).toMatchObject({ oldStart: 1, newStart: 1, header: "function f()" });
    expect(files[0]!.hunks[0]!.lines.map((l) => [l.t, l.o, l.n])).toEqual([
      [" ", 1, 1],
      ["-", 2, null],
      ["+", null, 2],
      [" ", 3, 3],
    ]);
  });
});

describe("generated files", () => {
  it("recognises lockfiles and built files", () => {
    expect(["package-lock.json", "web/yarn.lock", "dist/app.js", "a.min.js", "x.generated.ts"].every(isGenerated)).toBe(true);
    expect(isGenerated("src/app.ts")).toBe(false);
  });
});

describe("project names", () => {
  it("come from the origin remote, else the main checkout, and mark linked worktrees", () => {
    expect(repoNameFromUrl("git@github.com:me/loopreview.git")).toBe("loopreview");
    expect(repoNameFromUrl("https://github.com/me/app/")).toBe("app");
    expect(projectName({ root: "/w/feature-x", common: "/code/app/.git", gitDir: "/code/app/.git/worktrees/feature-x", origin: null })).toEqual({ name: "app", worktree: "feature-x" });
    expect(projectName({ root: "/code/app", common: "/code/app/.git", gitDir: "/code/app/.git", origin: "https://x/y/real.git" })).toEqual({ name: "real", worktree: null });
  });
});
