import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as g from "../src/core/git.ts";
import { makeRepo, type Repo } from "./helpers.ts";

/** Git results on full SHAs are kept in memory; never a missing object, never a branch name. */
describe("git: cache of immutable results", () => {
  const repos: Repo[] = [];
  const repo = () => {
    const r = makeRepo();
    repos.push(r);
    return r;
  };
  afterEach(() => {
    for (const r of repos.splice(0)) r.cleanup();
  });

  it("does not cache a missing commit: it is found once fetched", () => {
    const src = repo();
    src.write("a.txt", "1\n");
    const base = src.commit("base");
    const dst = repo();
    dst.git("fetch", "-q", src.dir, "main");
    dst.git("reset", "-q", "--hard", "FETCH_HEAD");
    src.write("a.txt", "2\n");
    const later = src.commit("later");

    expect(g.hasCommit(dst.dir, later)).toBe(false);
    expect(g.countCommits(dst.dir, base, later)).toBeNull();
    dst.git("fetch", "-q", src.dir, "main");
    expect(g.hasCommit(dst.dir, later)).toBe(true);
    expect(g.countCommits(dst.dir, base, later)).toBe(1);
  });

  it("caches a diff between full SHAs, not between branch names", () => {
    const r = repo();
    r.write("a.txt", "1\n");
    const a = r.commit("a");
    r.git("checkout", "-q", "-b", "feat");
    r.write("a.txt", "2\n");
    const b = r.commit("b");

    const bySha = g.diff(r.dir, a, b);
    const byName = g.diff(r.dir, "main", "feat");
    expect(byName).toBe(bySha);

    // The branch moves on: the name gives the new diff, the (immutable) SHAs the same one as before.
    r.write("a.txt", "3\n");
    r.commit("c");
    expect(g.diff(r.dir, "main", "feat")).not.toBe(byName);
    expect(g.diff(r.dir, a, b)).toBe(bySha);
    expect(g.countCommits(r.dir, a, b)).toBe(1);
    expect(g.countCommits(r.dir, "main", "feat")).toBe(2);
    expect(g.hasCommit(r.dir, a)).toBe(true);

    // Proof of the cache: without a repository, results on SHAs still come back, those on names fail.
    rmSync(join(r.dir, ".git"), { recursive: true, force: true });
    expect(g.diff(r.dir, a, b)).toBe(bySha);
    expect(g.countCommits(r.dir, a, b)).toBe(1);
    expect(g.hasCommit(r.dir, a)).toBe(true);
    expect(g.countCommits(r.dir, "main", "feat")).toBeNull();
  });
});
