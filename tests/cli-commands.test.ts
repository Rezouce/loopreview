import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { fakeResult, MANIFEST } from "./helpers.ts";
import { ASSETS, repo, home, lr, setUp } from "./cli-shared.ts";

describe("lr page", () => {
  it("writes the page again, and opens it when asked", async () => {
    setUp();
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "manifest.json");
    const r = await lr("page", "1", "--open");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/index\.html\nfile:\/\/\//);
    expect(r.opened).toHaveLength(1);
    expect((await lr("page", "7")).err).toContain("not found");
  });
});

describe("the evaluation a command acts on", () => {
  /** #1 of feature, then #2 of another branch analysed from the same checkout, as another session would. */
  async function twoBranches() {
    setUp();
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    repo.git("branch", "other", "main");
    repo.git("checkout", "-q", "other");
    repo.write("src/a.ts", "export const a = 3;\n");
    repo.commit("Other change");
    repo.git("checkout", "-q", "feature");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    const other = await lr("analyze", "--manifest", "manifest.json", "--head", "other");
    expect(other.out).toContain("  lr brief 2 --other-branch --verify ");
    return new Evals(repo.dir);
  }

  it("is the latest evaluation of the current branch when no id is given", async () => {
    const evals = await twoBranches();
    const brief = await lr("brief", "--agent", "claude=verify");
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against main.\n");
    expect(evals.get(1).agents).toHaveLength(1);
    expect(evals.get(2).agents).toEqual([]);
    const json = await lr("show", "--json");
    expect(JSON.parse(json.out).id).toBe(1);
    expect(json.err).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against main.");
    expect((await lr("page")).out).toMatch(/evals[\\/]1[\\/]index\.html/);
  });

  it("refuses the id of another branch's evaluation, and changes nothing in it", async () => {
    const evals = await twoBranches();
    const refused = await lr("brief", "2", "--agent", "claude=verify");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Evaluation #2 is of branch other, and this checkout is on feature, whose evaluation is #1");
    expect(refused.err).toContain("--other-branch");
    expect(evals.get(2).agents).toEqual([]);
    expect(readdirSync(join(evals.dir, "2", "agents"))).toEqual([]);
    expect(existsSync(join(evals.common, "loopreview", "worktrees"))).toBe(false);
    for (const cmd of ["show", "page"]) expect((await lr(cmd, "2")).err).toContain("Evaluation #2 is of branch other");

    repo.git("checkout", "-q", "main");
    expect((await lr("show", "1")).err).toContain("this checkout is on main, which has no evaluation.");
    expect((await lr("show")).err).toContain("No evaluation of branch main: run lr analyze");
  });

  it("takes another branch's evaluation with --other-branch, and any id from a detached checkout", async () => {
    const evals = await twoBranches();
    const brief = await lr("brief", "2", "--other-branch", "--agent", "claude=verify");
    expect(brief.code).toBe(0);
    const [a1] = evals.get(2).agents;
    expect(a1).toMatchObject({ criteria: ["verify"] });
    const r = evals.reviewer(2, a1!.id);
    const prompt = readFileSync(r.prompt, "utf8");
    expect(readFileSync(join(r.checkout, "src", "a.ts"), "utf8")).toContain("a = 3");
    expect((await lr("show", "2", "--other-branch")).out).toContain("Evaluation #2: other → main");

    // The reviewer hands in from its detached checkout, with the id its prompt names.
    writeFileSync(r.result, JSON.stringify(fakeResult(prompt, ["verify"])));
    let out = "";
    const io = { env: {}, home, out: (s: string) => (out += s), err: (s: string) => (out += s), assets: ASSETS };
    expect(await main(["submit", "2", a1!.id], { ...io, cwd: r.checkout })).toBe(0);
    expect(out).toContain("Result of a1 handed in.\n");
    expect(await main(["show"], { ...io, cwd: r.checkout })).toBe(1);
    expect(out).toContain("No current branch (detached HEAD): name the evaluation.");
  });

  it("hands in with no id on the current branch, and with --repo from a checkout on any branch", async () => {
    const evals = await twoBranches();
    expect((await lr("brief", "--agent", "claude=verify")).code).toBe(0);
    expect((await lr("brief", "2", "--other-branch", "--agent", "claude=verify")).code).toBe(0);
    for (const id of [1, 2]) {
      const r = evals.reviewer(id, "a1");
      writeFileSync(r.result, JSON.stringify(fakeResult(readFileSync(r.prompt, "utf8"), ["verify"])));
    }

    const own = await lr("submit", "a1");
    expect(own.out).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against main.\n");
    expect(own.out).toContain("Result of a1 handed in.\n");

    const elsewhere = await lr("submit", "2", "a1", "--repo", repo.dir);
    expect(elsewhere.code).toBe(0);
    expect(elsewhere.out).toContain("Result of a1 handed in.\n");
  });
});
