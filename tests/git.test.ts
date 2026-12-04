import { afterEach, describe, expect, it } from "vitest";
import { diffBase, pickBase, resolveBase } from "../src/core/git.ts";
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
