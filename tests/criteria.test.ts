import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { loadCriteria, parseCriterion, renderCriterion } from "../src/core/criteria.ts";
import { VERIFY_CRITERION } from "../src/core/model.ts";
import { DEFAULT_CRITERIA } from "../src/core/model.ts";
import { ruleText } from "../src/core/scores.ts";
import { fakeResult, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

let repo: Repo;
let home: string;
afterEach(() => {
  repo?.cleanup();
  if (home) rmSync(home, { recursive: true, force: true });
});

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: { js: "", css: "" } });
  return { code, out, err };
}

/** The names of the criteria the branch's evaluation keeps, verify left out. */
const storedCriteria = async () => (JSON.parse((await lr("show", "--json")).out).criteria as { id: string; name: string }[]).filter((c) => c.id !== "verify").map((c) => c.name);

const DOCS = `---
name: Documented
question: Is the change documented where users look?
---

Read the README and the help of every command the change touches.
`;

describe("the criteria", () => {
  it("are LoopReview's own until a folder holds some", () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    expect(loadCriteria(repo.dir, home)).toEqual({ criteria: DEFAULT_CRITERIA, from: null });
  });

  it("are the files of the first folder found, the repository's before the user's: 2 files, 2 criteria", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    const init = await lr("criteria", "init");
    expect(init.out).toContain(`10 criteria written in ${join(home, ".loopreview", "criteria")}`);
    expect((await lr("criteria", "init")).err).toContain("holds criteria already");
    expect(loadCriteria(repo.dir, home).criteria).toEqual(DEFAULT_CRITERIA);

    // The user keeps two of them and adds their own. A file with no order field has order 0, so it comes before the written ones (1 to 10).
    const mine = join(home, ".loopreview", "criteria");
    for (const id of ["quality", "architecture", "approach", "regressions", "security", "performance", "ux", "docs"]) unlinkSync(join(mine, `${id}.md`));
    writeFileSync(join(mine, "documented.md"), DOCS);
    expect(loadCriteria(repo.dir, home).criteria.map((c) => c.id)).toEqual(["documented", "bugs", "tests"]);
    expect((await lr("criteria")).out).toContain(`From ${mine}:\n  documented   Documented: Is the change documented where users look? (blocks: breaks or misleads, normal reach)\n`);

    // The repository's folder wins, whole.
    mkdirSync(join(repo.dir, ".loopreview", "criteria"), { recursive: true });
    writeFileSync(join(repo.dir, ".loopreview", "criteria", "bugs.md"), renderCriterion(DEFAULT_CRITERIA[3]!));
    expect(loadCriteria(repo.dir, home).criteria.map((c) => c.id)).toEqual(["bugs"]);

    // Files an older lr criteria init wrote, with a judges line: one message names them all.
    const folder = join(repo.dir, ".loopreview", "criteria");
    for (const c of DEFAULT_CRITERIA.slice(0, 2)) writeFileSync(join(folder, `${c.id}.md`), renderCriterion(c).replace("name:", "judges: decision\nname:"));
    const [a, b] = DEFAULT_CRITERIA.slice(0, 2).map((c) => `${folder.replace(/\\/g, "/")}/${c.id}.md`);
    expect(() => loadCriteria(repo.dir, home)).toThrow(/Delete the judges line of .+, .+: an older lr criteria init wrote it/);
    // A line of a guide that starts with judges: is the guide's, not a field.
    for (const c of DEFAULT_CRITERIA.slice(0, 2)) writeFileSync(join(folder, `${c.id}.md`), `${renderCriterion(c)}\njudges: who reads it.\n`);
    expect(loadCriteria(repo.dir, home).criteria.map((c) => c.id).sort()).toEqual(["bugs", ...DEFAULT_CRITERIA.slice(0, 2).map((c) => c.id)].sort());
    try {
      loadCriteria(repo.dir, home);
    } catch (e) {
      const msg = (e as Error).message.replace(/\\/g, "/");
      expect(msg).toContain(a!);
      expect(msg).toContain(b!);
    }
  });

  it("are stored with the evaluation, which its reviewers and its page keep to", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    const dir = join(home, ".loopreview", "criteria");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "docs.md"), DOCS);
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    expect(await storedCriteria()).toEqual(["Documented"]);
    expect((await lr("brief", "1", "--agent", "claude=bugs")).err).toContain("Unknown criterion: bugs. This evaluation's criteria: verify, docs.");
    // Verify first, then the policy's criteria.
    const job = await lr("brief", "1", "--agent", "claude=verify");
    const jobPrompt = readFileSync(/Read (.+?) and do what it says/.exec(job.out)![1]!, "utf8");
    writeFileSync(/JSON object to (.+?), following/.exec(jobPrompt)![1]!, JSON.stringify(fakeResult(jobPrompt, ["verify"])));
    expect((await lr("submit", "1", "a1")).code).toBe(0);
    const brief = await lr("brief", "1", "--agent", "claude=docs");
    const prompt = readFileSync(/Read (.+?) and do what it says/.exec(brief.out)![1]!, "utf8");
    expect(prompt).toContain("### docs: Is the change documented where users look?\nRead the README");
    // Its reviewer reads the request it judges the change against.
    expect(prompt).toContain("### Intent: why the change exists\n\nThe request, as it was made:\n  Double f.");

    // A later change of the files leaves the evaluation as it was analysed.
    writeFileSync(join(dir, "docs.md"), DOCS.replace("Documented", "Docs"));
    expect(JSON.parse((await lr("show", "1", "--json")).out).criteria[1].name).toBe("Documented");
  });

  it("reads shared policy from the base unless the owner explicitly picks the working tree", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    repo.git("checkout", "main");
    repo.write(".loopreview/criteria/docs.md", DOCS);
    repo.commit("Team review policy");
    repo.git("checkout", "feature");
    repo.write(".loopreview/criteria/docs.md", DOCS.replace("Documented", "Changed on the branch"));
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    expect(await storedCriteria()).toEqual(["Documented"]);
    // lr analyze prints the evaluation's criteria, not those lr criteria reads from the base.
    expect((await lr("analyze", "--manifest", "manifest.json", "--worktree-criteria")).out).toContain("among this evaluation's:)\n      docs         Changed on the branch: Is the change documented where users look?\n");
    expect(await storedCriteria()).toEqual(["Changed on the branch"]);
    expect((await lr("criteria")).out).toContain("From main:.loopreview/criteria:");
  });

  it("come from the upstream base when the branch starts from it, in lr criteria as in lr analyze", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    repo.git("checkout", "-q", "main");
    repo.write(".loopreview/criteria/docs.md", DOCS);
    const local = repo.commit("Local policy");
    repo.write(".loopreview/criteria/docs.md", DOCS.replace("Documented", "Upstream docs"));
    const upstream = repo.commit("Upstream policy");
    // The local main lags behind origin/main, which the branch starts from.
    repo.git("update-ref", "refs/remotes/origin/main", upstream);
    repo.git("reset", "-q", "--hard", local);
    repo.git("checkout", "-q", "-b", "next", upstream);
    repo.write("c.ts", "export const c = 1;\n");
    repo.commit("Next");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    expect(await storedCriteria()).toEqual(["Upstream docs"]);
    expect((await lr("criteria")).out).toContain("Upstream docs: Is the change documented");
  });

  it("are read from files that say what is wrong with them", () => {
    const bad = (id: string, text: string) => () => parseCriterion(id, text);
    expect(bad("Bugs", DOCS)).toThrow(/file name is its id/);
    expect(bad("docs", "No front matter")).toThrow(/front matter/);
    expect(bad("docs", DOCS.replace("name: Documented\n", ""))).toThrow(/needs a name/);
    // A reviewer reads the manifest and judges none of it: a criterion names no items to judge.
    expect(bad("docs", DOCS.replace("name:", "judges: decision\nname:"))).toThrow(/unknown field "judges"/);
    expect(bad("docs", DOCS.replace("name:", "weight: 2\nname:"))).toThrow(/unknown field "weight"/);
    expect(bad("docs", DOCS.replace(/---\n\n[\s\S]*$/, "---\n"))).toThrow(/what the agent looks at/);
    // A rule lists harms and reaches, refused with the file it is in; without one, what breaks or misleads normal users blocks.
    const rule = (front: string) => parseCriterion("docs", DOCS.replace("name:", `${front}\nname:`), "x/docs.md").criterion.blocks;
    for (const b of ["blocks: breaks, crashes", "blocks:", "reach: none", "reach: everyone", "reach:"]) expect(() => rule(b)).toThrow(/^x\/docs\.md: (blocks|reach) lists some of /);
    expect(rule("blocks: misleads, breaks\nreach: [rare, normal]")).toEqual({ harms: ["breaks", "misleads"], reaches: ["normal", "rare"] });
    expect(rule("blocks: all\nreach: all")).toEqual({ harms: ["breaks", "misleads", "slows", "polish"], reaches: ["normal", "maintainer", "rare"] });
    expect(rule("blocks: none")).toEqual({ harms: [], reaches: ["normal"] });
    expect(parseCriterion("docs", DOCS).criterion.blocks).toEqual({ harms: ["breaks", "misleads"], reaches: ["normal"] });
    expect(() => parseCriterion("docs", DOCS.replace("name:", "minimum: 8\nname:"))).toThrow(/unknown field "minimum"/);
    // A byte order mark and Windows line ends are fine.
    expect(parseCriterion("docs", String.fromCharCode(0xfeff) + DOCS.replace(/\n/g, "\r\n")).criterion.name).toEqual("Documented");
    for (const c of DEFAULT_CRITERIA) expect(parseCriterion(c.id, renderCriterion(c, 1)).criterion).toEqual(c);
  });

  it("block every security finding, what breaks or misleads anyone on bugs, regressions and tests, users elsewhere, and the maintainer too on the code, the approach and the docs", () => {
    expect(Object.fromEntries(DEFAULT_CRITERIA.map((c) => [c.id, ruleText(c.blocks)]))).toEqual({
      quality: "breaks or misleads, normal or maintainer reach",
      architecture: "breaks or misleads, normal or maintainer reach",
      approach: "breaks or misleads, normal or maintainer reach",
      bugs: "breaks or misleads, any reach",
      regressions: "breaks or misleads, any reach",
      tests: "breaks or misleads, any reach",
      security: "every finding blocks",
      performance: "breaks or slows, normal reach",
      ux: "breaks or misleads, normal reach",
      docs: "breaks or misleads, normal or maintainer reach",
    });
    expect(renderCriterion(DEFAULT_CRITERIA.find((c) => c.id === "security")!)).toContain("\nblocks: all\nreach: all\n");
    expect(renderCriterion(DEFAULT_CRITERIA.find((c) => c.id === "bugs")!)).toContain("\nblocks: breaks, misleads\nreach: all\n");
    expect(renderCriterion(DEFAULT_CRITERIA.find((c) => c.id === "ux")!)).toContain("\nblocks: breaks, misleads\nreach: normal\n");
  });

  it("refuse an empty folder rather than evaluating nothing", () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    mkdirSync(join(repo.dir, ".loopreview", "criteria"), { recursive: true });
    expect(() => loadCriteria(repo.dir, home)).toThrow(/holds no criterion/);
  });

  it("leave verify to verify, LoopReview's own check", () => {
    expect(() => parseCriterion("verify", renderCriterion(VERIFY_CRITERION))).toThrow(/verify is LoopReview's own check/);
  });
});
