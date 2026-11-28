import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeProject, projectName, Projects, repoNameFromUrl } from "../src/core/projects.ts";
import { makeRepo } from "./helpers.ts";

describe("repoNameFromUrl", () => {
  it("takes the repository name from HTTPS, SSH and scp-like URLs, with or without .git", () => {
    expect(repoNameFromUrl("https://github.com/Rezouce/loopreview.git")).toBe("loopreview");
    expect(repoNameFromUrl("https://github.com/Rezouce/loopreview")).toBe("loopreview");
    expect(repoNameFromUrl("https://github.com/Rezouce/loopreview/")).toBe("loopreview");
    expect(repoNameFromUrl("git@github.com:Rezouce/loopreview.git")).toBe("loopreview");
    expect(repoNameFromUrl("git@github.com:loopreview")).toBe("loopreview");
    expect(repoNameFromUrl("ssh://git@gitlab.example:2222/group/sub/loopreview.git")).toBe("loopreview");
    expect(repoNameFromUrl("  https://example.com/a/My.Repo.GIT \n")).toBe("My.Repo");
  });

  it("takes the folder of a local remote, and gives null when there is no name", () => {
    expect(repoNameFromUrl("C:\\repos\\loopreview.git")).toBe("loopreview");
    expect(repoNameFromUrl("/srv/git/loopreview/")).toBe("loopreview");
    expect(repoNameFromUrl("file:///C:/repos/loopreview")).toBe("loopreview");
    expect(repoNameFromUrl("")).toBeNull();
    expect(repoNameFromUrl(null)).toBeNull();
    expect(repoNameFromUrl(".git")).toBeNull();
  });
});

describe("projectName", () => {
  const main = { root: "C:/code/localreview", common: "C:/code/localreview/.git", gitDir: "C:/code/localreview/.git" };
  const worktree = {
    root: "C:/Users/me/.t3/worktrees/localreview/t3-8ff4d699",
    common: "C:/code/localreview/.git",
    gitDir: "C:/code/localreview/.git/worktrees/t3-8ff4d699",
  };

  it("prefers the origin remote's repository name, in the main checkout and in a worktree", () => {
    expect(projectName({ ...main, origin: "git@github.com:Rezouce/loopreview.git" })).toEqual({ name: "loopreview", worktree: null });
    expect(projectName({ ...worktree, origin: "https://github.com/Rezouce/loopreview" })).toEqual({ name: "loopreview", worktree: "t3-8ff4d699" });
  });

  it("falls back to the main checkout's folder when there is no remote", () => {
    expect(projectName({ ...main, origin: null })).toEqual({ name: "localreview", worktree: null });
    expect(projectName({ ...worktree, origin: null })).toEqual({ name: "localreview", worktree: "t3-8ff4d699" });
  });

  it("names a worktree of a bare repository after it, and the main checkout of a separate git dir after its folder", () => {
    const bare = { root: "/w/feat", common: "/srv/loopreview.git", gitDir: "/srv/loopreview.git/worktrees/feat", origin: null };
    expect(projectName(bare)).toEqual({ name: "loopreview", worktree: "feat" });
    expect(projectName({ root: "/code/app", common: "/elsewhere/app-git", gitDir: "/elsewhere/app-git", origin: null })).toEqual({
      name: "app",
      worktree: null,
    });
  });

  it("compares git paths across separators and case, and falls back to the folder itself", () => {
    expect(projectName({ root: "C:\\code\\app", common: "C:/Code/App/.git/", gitDir: "c:\\code\\app\\.git", origin: null })).toEqual({
      name: "app",
      worktree: null,
    });
    expect(projectName({ root: "/w/wt", common: "/", gitDir: "/x", origin: "" })).toEqual({ name: "wt", worktree: "wt" });
  });
});

describe("project names from git", () => {
  it("names the main checkout and its worktree after the repository, and stores that name when added", () => {
    const repo = makeRepo();
    try {
      repo.write("a.txt", "a\n");
      repo.commit("init");
      const folder = repo.dir.split(/[\\/]/).pop()!;
      const wt = join(mkdtempSync(join(tmpdir(), "lr-wt-")), "t3-1234abcd");
      repo.git("worktree", "add", "-q", "-b", "feat", wt);
      expect(describeProject(repo.dir)).toEqual({ name: folder, worktree: null });
      expect(describeProject(wt)).toEqual({ name: folder, worktree: "t3-1234abcd" });

      repo.git("remote", "add", "origin", "git@github.com:someone/loopreview.git");
      expect(describeProject(wt)).toEqual({ name: "loopreview", worktree: "t3-1234abcd" });

      const dir = mkdtempSync(join(tmpdir(), "lr-config-"));
      expect(new Projects(dir).add(wt).project).toMatchObject({ name: "loopreview", path: expect.stringContaining("t3-1234abcd") });
    } finally {
      repo.cleanup();
    }
  });
});
