import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as g from "../src/core/git.ts";
import { makeRepo, type Repo } from "./helpers.ts";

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

    r.write("a.txt", "3\n");
    r.commit("c");
    expect(g.diff(r.dir, "main", "feat")).not.toBe(byName);
    expect(g.diff(r.dir, a, b)).toBe(bySha);
    expect(g.countCommits(r.dir, a, b)).toBe(1);
    expect(g.countCommits(r.dir, "main", "feat")).toBe(2);
    expect(g.hasCommit(r.dir, a)).toBe(true);

    rmSync(join(r.dir, ".git"), { recursive: true, force: true });
    expect(g.diff(r.dir, a, b)).toBe(bySha);
    expect(g.countCommits(r.dir, a, b)).toBe(1);
    expect(g.hasCommit(r.dir, a)).toBe(true);
    expect(g.countCommits(r.dir, "main", "feat")).toBeNull();
  });

  it("caches ancestry and merge-base between full SHAs, never a failure", () => {
    const r = repo();
    r.write("a.txt", "1\n");
    const a = r.commit("a");
    r.git("checkout", "-q", "-b", "feat");
    r.write("a.txt", "2\n");
    const b = r.commit("b");
    const missing = "0".repeat(40);
    expect(g.isAncestor(r.dir, missing, b)).toBe(false);
    expect([g.isAncestor(r.dir, a, b), g.isAncestor(r.dir, b, a), g.mergeBase(r.dir, a, b)]).toEqual([true, false, a]);
    expect(g.isAncestor(r.dir, "main", "feat")).toBe(true);

    rmSync(join(r.dir, ".git"), { recursive: true, force: true });
    expect([g.isAncestor(r.dir, a, b), g.isAncestor(r.dir, b, a), g.mergeBase(r.dir, a, b)]).toEqual([true, false, a]);
    expect(g.isAncestor(r.dir, "main", "feat")).toBe(false);
    expect(g.isAncestor(r.dir, missing, b)).toBe(false);
  });

  it("reads a branch once per operation, and again in the next one", () => {
    const r = repo();
    r.write("a.txt", "1\n");
    const a = r.commit("a");
    const seen = g.sameRefs(() => {
      const first = g.revParse(r.dir, "main");
      r.write("a.txt", "2\n");
      r.commit("b");
      return [first, g.sameRefs(() => g.revParse(r.dir, "main"))];
    });
    expect(seen).toEqual([a, a]);
    expect(g.revParse(r.dir, "main")).not.toBe(a);
  });

  it("keeps one ref state through an asynchronous operation", async () => {
    const r = repo();
    r.write("a.txt", "1\n");
    const a = r.commit("a");
    const after = await g.sameRefs(async () => {
      g.revParse(r.dir, "main");
      await new Promise((ok) => setTimeout(ok, 10));
      r.write("a.txt", "2\n");
      r.commit("b");
      return g.revParse(r.dir, "main");
    });
    expect(after).toBe(a);
    expect(g.sameRefs(() => g.revParse(r.dir, "main"))).not.toBe(a);
  });

  it("lets work started by an operation read the branches again", () => {
    const r = repo();
    r.write("a.txt", "1\n");
    const a = r.commit("a");
    const later = g.sameRefs(() => {
      g.revParse(r.dir, "main");
      r.write("a.txt", "2\n");
      const b = r.commit("b");
      return [g.revParse(r.dir, "main"), g.outsideRefs(() => g.revParse(r.dir, "main")), b];
    });
    expect(later).toEqual([a, later[2], later[2]]);
  });

  it("does not cache ancestry in a shallow clone: more history can change it", () => {
    const src = repo();
    src.write("a.txt", "1\n");
    const a = src.commit("a");
    src.git("tag", "start");
    src.write("a.txt", "2\n");
    src.commit("b");
    src.write("a.txt", "3\n");
    const c = src.commit("c");
    const dst = repo();
    const url = "file://" + src.dir.replace(/\\/g, "/");
    dst.git("fetch", "-q", "--depth", "1", url, "main");
    dst.git("fetch", "-q", "--depth", "1", url, "tag", "start");
    expect([g.hasCommit(dst.dir, a), g.hasCommit(dst.dir, c)]).toEqual([true, true]);
    expect(g.isAncestor(dst.dir, a, c)).toBe(false);
    dst.git("fetch", "-q", "--unshallow", url, "main");
    expect(g.isAncestor(dst.dir, a, c)).toBe(true);
    expect(g.countCommits(dst.dir, a, c)).toBe(2);
  });
});
