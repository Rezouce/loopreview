import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPageData } from "../src/core/page.ts";
import { CRITERIA_DIR } from "../src/core/criteria.ts";
import { Evals } from "../src/core/evals.ts";
import { defaultTab } from "../web/shell.ts";
import { repo, home, lr, setUp, writePlan, changes, MANIFEST } from "./split-shared.ts";

describe("lr split", () => {
  it("refuses to replace a base whose name holds a slash", async () => {
    setUp();
    repo.git("branch", "team/base", "main");
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "team/base", "--plan", writePlan(headSha, [{ branch: "team/base", title: "All", changes: all.map((c) => c.id) }]), "--force");
    expect(refused.err).toContain("would replace team/base");
  });

  it("refuses a body that is not text before making any branch", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", body: 42, changes: all.map((c) => c.id) }]));
    expect(refused.err).toContain('Chunk a: "body" is not text.');
    expect(repo.git("branch", "--list", "a")).toBe("");
  });

  it("names the chunk that needs another chunk's change, such as a file replaced by a folder, and makes no branch", async () => {
    setUp();
    repo.git("rm", "-q", "tail.txt");
    repo.write("tail.txt/inside.txt", "now a folder\n");
    repo.commit("File to folder");
    const { changes: all, headSha, byFile } = await changes();
    const [removal] = byFile("tail.txt");
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "folder", title: "Folder", changes: ["tail.txt/inside.txt"] },
      { branch: "rest", title: "Rest", changes: all.map((c) => c.id).filter((id) => !byFile("tail.txt/inside.txt").includes(id)) },
    ]));
    expect(removal).toBeDefined();
    expect(refused.err).toContain("The changes of chunk folder do not apply, so no branch was made. It needs a change held by another chunk");
    expect(repo.git("branch", "--list", "folder", "rest")).toBe("");
  });

  it("splits a branch with no analysis and no review, and shows the split in the branch's page", async () => {
    setUp();
    expect(JSON.parse((await lr("list", "--json")).out)).toEqual([]);
    const listed = await lr("split", "--base", "main");
    expect(listed.code).toBe(0);
    expect(listed.out).not.toContain("analysis");
    expect(JSON.parse((await lr("split", "--base", "main", "--json")).out).analysis).toBeNull();

    const { changes: all, headSha } = await changes();
    const plan = writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]);
    const made = await lr("split", "--base", "main", "--plan", plan);
    expect(made.code).toBe(0);
    expect(made.out).toContain("The branch's page shows it in its Split tab:");
    const [e] = JSON.parse((await lr("list", "--json")).out) as { id: number; head: string }[];
    expect(e).toMatchObject({ id: 1, head: "feature" });
    const pageFile = (await lr("page", "1")).out.split("\n")[0]!;
    const data = readPageData(readFileSync(pageFile, "utf8"));
    expect(data.split!.chunks.map((c) => c.branch)).toEqual(["split/all"]);
    expect(data.view.evaluation.manifest).toBeNull();
    expect(defaultTab(data)).toBe("split");

    // Split again, then analysed: one page for the branch, which keeps the split.
    const again = JSON.parse((await lr("split", "--base", "main", "--plan", plan, "--force", "--json")).out) as { page: string };
    expect(again.page).toBe(pageFile);
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--base", "main", "--manifest", join(home, "manifest.json"))).out).toContain("Analysis of feature recorded: evaluation #1,");
    const analysed = readPageData(readFileSync(pageFile, "utf8"));
    expect(analysed.split).not.toBeNull();
    expect(defaultTab(analysed)).toBe("analysis");
  });

  it("moves the branch's page to a new commit before it shows the split", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const pageFile = (await lr("page", "1")).out.split("\n")[0]!;
    repo.write("later.txt", "after the analysis\n");
    repo.commit("Later work");

    const { changes: all, headSha } = await changes();
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(made.out).toContain(`The branch's page shows it in its Split tab: ${pageFile}`);
    const data = readPageData(readFileSync(pageFile, "utf8"));
    expect(data.view.evaluation.headSha).toBe(headSha);
    expect(data.split!.chunks.map((c) => c.branch)).toEqual(["split/all"]);
  });

  it("sends verify nowhere on a page lr split made alone: there is no analysis to check yet", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    const shown = await lr("show");
    expect(shown.out).toContain("Verify: no analysis to verify: lr analyze writes one.");
    expect(shown.out).not.toContain("--verify");
    const briefed = await lr("brief", "--agent", "claude=verify");
    expect(briefed.code).toBe(1);
    expect(briefed.err).toContain("Verify checks the branch's analysis, and feature has none yet");
    // A reviewer of the code needs no analysis.
    expect((await lr("brief", "--agent", "claude=bugs")).code).toBe(0);
  });

  it("finds the analysis whichever way --head names the branch, and prints no empty decisions", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify({ ...MANIFEST, decisions: [] }));
    expect((await lr("analyze", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const text = (await lr("split", "--base", "main", "--head", "refs/heads/feature")).out;
    expect(text).toContain("The branch's analysis, to group the changes by subject:\nIntent: Parse dates, then show them.\n");
    expect(text).not.toContain("Decisions:");
  });

  it("takes the page another command made first, when both make it at once", async () => {
    setUp();
    const first = new Evals(repo.dir).openBranch({ base: "main", head: "feature", createdBy: "me" })!;
    // The second one looked before the first claimed the branch: it makes its own, loses the claim, and takes the first.
    const second = new Evals(repo.dir);
    const ofBranch = second.ofBranch.bind(second);
    let looked = false;
    second.ofBranch = (head, base) => (looked ? ofBranch(head, base) : ((looked = true), null));
    expect(second.openBranch({ base: "main", head: "feature", createdBy: "me" })!.id).toBe(first.id);
    expect(second.list().map((e) => e.id)).toEqual([first.id]);
  });

  it("warns and still prints the split when the branch's page cannot be made", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    // A file where lr keeps the branches' claims: no new evaluation can be claimed.
    mkdirSync(join(repo.dir, ".git", "loopreview"), { recursive: true });
    writeFileSync(join(repo.dir, ".git", "loopreview", "branches"), "");
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(made.code).toBe(0);
    expect(made.out).toContain("1 branches made");
    expect(made.err).toContain("The branches are made, but the branch's page could not be:");
    expect(made.out).not.toContain("Split tab");
  });

  it("still makes the branch's page and prints the split when the criteria cannot be read", async () => {
    setUp();
    mkdirSync(join(home, CRITERIA_DIR), { recursive: true });
    const { changes: all, headSha } = await changes();
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(made.code).toBe(0);
    expect(made.out).toContain("1 branches made");
    expect(made.out).toContain("The branch's page shows it in its Split tab:");
    expect(JSON.parse((await lr("list", "--json")).out)).toHaveLength(1);
  });

  it("finds the branch's page whichever way --head names the branch, and makes none for a commit", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const plan = writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]);
    for (const head of ["refs/heads/feature", "heads/feature"]) {
      const made = JSON.parse((await lr("split", "--base", "main", "--head", head, "--plan", plan, "--force", "--json")).out) as { page?: string };
      expect(made.page).toBeDefined();
    }
    expect(JSON.parse((await lr("list", "--json")).out)).toHaveLength(1);
    const detached = JSON.parse((await lr("split", "--base", "main", "--head", headSha, "--plan", plan, "--force", "--json")).out) as { page?: string };
    expect(detached.page).toBeUndefined();
    expect(JSON.parse((await lr("list", "--json")).out)).toHaveLength(1);
  });

  it("gives the intent and the decisions of the branch's analysis, to group the changes by subject", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const text = (await lr("split", "--base", "main")).out;
    expect(text).toContain("The branch's analysis, to group the changes by subject:\nIntent: Parse dates, then show them.\nDecisions:\n  d1: The parser comes first, the UI after it.\n");
    expect(JSON.parse((await lr("split", "--base", "main", "--json")).out).analysis).toEqual({
      intent: "Parse dates, then show them.",
      decisions: [{ id: "d1", what: "The parser comes first, the UI after it." }],
    });
  });

  it("explains the plan with lr help split", async () => {
    setUp();
    const help = await lr("help", "split");
    expect(help.code).toBe(0);
    expect(help.out).toContain("The split plan: how a branch's changes become several pull requests.");
  });
});
