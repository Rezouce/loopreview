import { afterEach, describe, expect, it } from "vitest";
import { branchMark, diffBase, git, gitBytes, keepingReads, markBranch, pickBase, resolveBase, revParse } from "../src/core/git.ts";
import { makeRepo, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

describe("the base of the diff", () => {
  it("is where the branch left its base, the remote one when the local base is behind", () => {
    repo = makeRepo();
    repo.write("a.txt", "1\n");
    const old = repo.commit("Old main");
    repo.write("a.txt", "2\n");
    const fresh = repo.commit("Main, as on the remote");
    // The local main stays behind; origin/main has the new commit.
    repo.git("update-ref", "refs/remotes/origin/main", fresh);
    repo.git("reset", "-q", "--hard", old);
    repo.git("checkout", "-q", "-b", "feature", fresh);
    repo.write("b.txt", "b\n");
    const head = repo.commit("Feature");
    expect(diffBase(repo.dir, "main", head)).toBe(fresh);

    // Without the remote, the local main is all there is.
    repo.git("update-ref", "-d", "refs/remotes/origin/main");
    expect(diffBase(repo.dir, "main", head)).toBe(old);
    expect(diffBase(repo.dir, "nope", head)).toBe(null);
  });

  it("uses the configured upstream even when its name differs and ignores another remote's tip", () => {
    repo = makeRepo();
    repo.write("a.txt", "1\n");
    const old = repo.commit("Old main");
    repo.write("a.txt", "2\n");
    const fresh = repo.commit("Upstream trunk");
    repo.git("reset", "-q", "--hard", old);
    repo.git("remote", "add", "upstream", ".");
    repo.git("update-ref", "refs/remotes/upstream/trunk", fresh);
    repo.git("branch", "--set-upstream-to", "upstream/trunk", "main");
    repo.git("checkout", "-q", "-b", "feature", fresh);
    repo.write("b.txt", "b\n");
    const head = repo.commit("Feature");
    repo.git("update-ref", "refs/remotes/origin/main", head);
    expect(diffBase(repo.dir, "main", head)).toBe(fresh);
    expect(diffBase(repo.dir, "upstream/trunk", head)).toBe(fresh);
  });

  it("is the branch, not a tag of the same name, and gives the base commit the policy is read from", () => {
    repo = makeRepo();
    repo.write("a.txt", "1\n");
    const old = repo.commit("Old main");
    repo.write("a.txt", "2\n");
    const tip = repo.commit("Main");
    // A tag named like the branch wins in git rev-parse main: it must not move the base.
    repo.git("tag", "main", old);
    repo.git("checkout", "-q", "-b", "feature");
    repo.write("b.txt", "b\n");
    const head = repo.commit("Feature");
    expect(resolveBase(repo.dir, "main")).toBe("refs/heads/main");
    expect(resolveBase(repo.dir, "refs/tags/main")).toBe("refs/tags/main");
    expect(resolveBase(repo.dir, old)).toBe(old);
    expect(pickBase(repo.dir, resolveBase(repo.dir, "main"), head)).toEqual({ tip, sha: tip });
  });
});

describe("the reads a command keeps", () => {
  /** A repository whose main is at `one`; `two` is a commit main can be moved to behind lr's back. */
  function twoCommits() {
    repo = makeRepo();
    repo.write("a.txt", "1\n");
    const one = repo.commit("One");
    repo.write("a.txt", "2\n");
    const two = repo.commit("Two");
    repo.git("reset", "-q", "--hard", one);
    return { one, two };
  }

  it("answers a read asked again from what git answered, the moves of others unseen, and reads again outside", () => {
    const { one, two } = twoCommits();
    keepingReads(() => {
      expect(revParse(repo.dir, "refs/heads/main")).toBe(one);
      repo.git("update-ref", "refs/heads/main", two);
      expect(revParse(repo.dir, "refs/heads/main")).toBe(one);
    });
    expect(revParse(repo.dir, "refs/heads/main")).toBe(two);
  });

  it("keeps a failed read as failed: a ref missing when first read stays missing", () => {
    const { two } = twoCommits();
    keepingReads(() => {
      expect(revParse(repo.dir, "refs/heads/later")).toBe(null);
      repo.git("update-ref", "refs/heads/later", two);
      expect(revParse(repo.dir, "refs/heads/later")).toBe(null);
    });
    expect(revParse(repo.dir, "refs/heads/later")).toBe(two);
  });

  it("forgets every read once it runs a command that may write: lr sees its own writes", () => {
    const { one, two } = twoCommits();
    keepingReads(() => {
      expect(revParse(repo.dir, "refs/heads/main")).toBe(one);
      repo.git("update-ref", "refs/heads/main", two);
      git(repo.dir, ["update-ref", "refs/heads/other", one]);
      expect(revParse(repo.dir, "refs/heads/main")).toBe(two);
      // A config read, then lr's own write of that key.
      expect(branchMark(repo.dir, "main")).toBe(null);
      const mark = markBranch(repo.dir, "main");
      expect(branchMark(repo.dir, "main")).toBe(mark);
    });
  });

  it("keeps no read made with an input or another environment, and forgets the others then", () => {
    const { one, two } = twoCommits();
    keepingReads(() => {
      expect(revParse(repo.dir, "refs/heads/main")).toBe(one);
      repo.git("update-ref", "refs/heads/main", two);
      expect(gitBytes(repo.dir, ["rev-parse", "refs/heads/main"], { env: { GIT_TEST: "1" } }).toString().trim()).toBe(two);
      expect(revParse(repo.dir, "refs/heads/main")).toBe(two);
    });
  });

  it("is shared by a run inside another, and lasts through what the command awaits", async () => {
    const { one, two } = twoCommits();
    await keepingReads(async () => {
      expect(revParse(repo.dir, "refs/heads/main")).toBe(one);
      repo.git("update-ref", "refs/heads/main", two);
      await new Promise((r) => setTimeout(r, 1));
      expect(keepingReads(() => revParse(repo.dir, "refs/heads/main"))).toBe(one);
    });
  });
});
