import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as g from "../src/core/git.ts";
import { makeRepo, type Repo } from "./helpers.ts";

/** Les résultats git sur des SHA complets sont gardés en mémoire ; jamais une absence, jamais un nom de branche. */
describe("git : cache des résultats immuables", () => {
  const repos: Repo[] = [];
  const repo = () => {
    const r = makeRepo();
    repos.push(r);
    return r;
  };
  afterEach(() => {
    for (const r of repos.splice(0)) r.cleanup();
  });

  it("ne garde pas un commit absent : il est trouvé une fois récupéré", () => {
    const src = repo();
    src.write("a.txt", "1\n");
    const base = src.commit("base");
    const dst = repo();
    dst.git("fetch", "-q", src.dir, "main");
    dst.git("reset", "-q", "--hard", "FETCH_HEAD");
    src.write("a.txt", "2\n");
    const later = src.commit("plus tard");

    expect(g.hasCommit(dst.dir, later)).toBe(false);
    expect(g.countCommits(dst.dir, base, later)).toBeNull();
    dst.git("fetch", "-q", src.dir, "main");
    expect(g.hasCommit(dst.dir, later)).toBe(true);
    expect(g.countCommits(dst.dir, base, later)).toBe(1);
  });

  it("garde un diff entre SHA complets, pas entre noms de branche", () => {
    const r = repo();
    r.write("a.txt", "1\n");
    const a = r.commit("a");
    r.git("checkout", "-q", "-b", "feat");
    r.write("a.txt", "2\n");
    const b = r.commit("b");

    const bySha = g.diff(r.dir, a, b);
    const byName = g.diff(r.dir, "main", "feat");
    expect(byName).toBe(bySha);

    // La branche avance : le nom donne le nouveau diff, les SHA (immuables) le même qu'avant.
    r.write("a.txt", "3\n");
    r.commit("c");
    expect(g.diff(r.dir, "main", "feat")).not.toBe(byName);
    expect(g.diff(r.dir, a, b)).toBe(bySha);
    expect(g.countCommits(r.dir, a, b)).toBe(1);
    expect(g.countCommits(r.dir, "main", "feat")).toBe(2);
    expect(g.hasCommit(r.dir, a)).toBe(true);

    // Preuve du cache : sans dépôt, les résultats sur SHA reviennent encore, ceux sur noms échouent.
    rmSync(join(r.dir, ".git"), { recursive: true, force: true });
    expect(g.diff(r.dir, a, b)).toBe(bySha);
    expect(g.countCommits(r.dir, a, b)).toBe(1);
    expect(g.hasCommit(r.dir, a)).toBe(true);
    expect(g.countCommits(r.dir, "main", "feat")).toBeNull();
  });
});
