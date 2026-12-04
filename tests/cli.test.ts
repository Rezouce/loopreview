import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { criterionSummary, main, parseAgent, printable } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { fakeResult, featureRepo, MANIFEST, review, type Repo } from "./helpers.ts";

/** A stand-in for the built UI, inlined in the pages the tests write. */
const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
afterEach(() => {
  repo?.cleanup();
  rmSync(home, { recursive: true, force: true });
});

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const opened: string[] = [];
  const code = await main(argv, { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, open: (p) => opened.push(p) });
  return { code, out, err, opened };
}

const setUp = () => {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
};

describe("lr", () => {
  it("prepares an evaluation, briefs the reviewers the user chose, takes their results and shows them", async () => {
    setUp();
    expect((await lr("prepare")).err).toContain("Pass --manifest");
    // An editor may write a byte order mark first.
    repo.write("manifest.json", String.fromCharCode(0xfeff) + JSON.stringify(MANIFEST));
    const prepared = await lr("prepare", "--manifest", "manifest.json");
    expect(prepared.code).toBe(0);
    expect(prepared.out).toContain("Evaluation #1 prepared.\nPage: ");
    expect(prepared.out).toContain("Its criteria:\n  intent       Does the job: Does the code do what it is supposed to do?\n");
    expect(prepared.out).toContain("  lr brief 1 --agent");
    const html = readFileSync(prepared.out.split("\n")[1]!.replace("Page: ", "").trim(), "utf8");
    expect(html).toContain("/*app*/");
    expect(readPageData(html).view.evaluation.agents).toEqual([]);
    expect((await lr("list")).out).toMatch(/#1 {2}feature → main {2}draft/);

    const brief = await lr("brief", "1", "--agent", "claude:opus@max=bugs", "--agent", "codex=security");
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("2 reviewers to launch");
    expect(brief.out).toContain("a1  claude, opus, reasoning max: bugs");
    expect(brief.out).toContain("a2  codex, default model, default reasoning: security");
    const prompts = [...brief.out.matchAll(/Read (.+?) and do what it says\.\n/g)].map((m) => m[1]!);
    expect(prompts).toHaveLength(2);
    const prompt = readFileSync(prompts[0]!, "utf8");
    const checkout = /checkout of the head of the change is (.+?): run/.exec(prompt)![1]!;
    expect(prompt).toContain("From your reviewer checkout, run `lr submit 1 a1`.");
    expect(existsSync(join(checkout, "src", "b.ts"))).toBe(true);
    expect((await lr("brief", "1", "--agent", "claude=bugs")).err).toContain("already has its agents");
    expect((await lr("brief", "2", "--agent", "claude=bugs")).err).toContain("not found");

    // A result that leaves parts unscored is refused, with what is missing.
    const resultFile = /JSON object to (.+?), following/.exec(prompt)![1]!;
    writeFileSync(resultFile, JSON.stringify({ summary: [{ criterion: "bugs", score: 5, summary: "s" }], parts: [], findings: [], context: [] }));
    const partial = await lr("submit", "1", "a1");
    expect(partial.code).toBe(1);
    expect(partial.err).toMatch(/not complete:\n- no bugs score for P1, P2/);

    writeFileSync(resultFile, JSON.stringify(fakeResult(prompt, ["bugs"])));
    expect((await lr("submit", "1", "a1")).out).toContain("Result of a1 handed in: 1 of 2 reviewers of evaluation #1 done.");
    expect((await lr("submit", "1", "a1")).err).toContain("already handed in");
    expect((await lr("list")).out).toMatch(/#1 {2}feature → main {2}running/);

    // Briefed again, only the reviewer still at work is listed.
    const again = await lr("brief", "1");
    expect(again.out).toContain("1 reviewer to launch");
    expect(again.out).not.toContain("a1  ");
    let out = "";
    repo.write("a2.json", JSON.stringify(fakeResult(readFileSync(prompts[1]!, "utf8"), ["security"])));
    const elsewhere = await main(["submit", "1", "a2", join(repo.dir, "a2.json"), "--repo", repo.dir], { cwd: home, env: {}, out: (t) => (out += t), err: (t) => (out += t), assets: ASSETS });
    expect(elsewhere).toBe(0);
    expect(out).toContain("2 of 2 reviewers");
    expect(existsSync(checkout)).toBe(false);
    const finalPage = readPageData(readFileSync(new Evals(repo.dir).pageFile(1), "utf8"));
    expect(finalPage.view.evaluation.agents.map((a) => a.status)).toEqual(["done", "done"]);
    expect((await lr("brief", "1")).out).toContain("Every reviewer of evaluation #1 handed in its result");

    const shown = await lr("show", "1");
    expect(shown.out).toContain("Evaluation #1: feature → main (done)");
    expect(shown.out).toContain("agent a1 (claude, opus, reasoning max; bugs): done");
    expect(shown.out).toMatch(/3\/10 {2}No new bugs/);
    expect(shown.out).toContain("[No new bugs] Wrong factor (P1 line 4)");
    expect(shown.out).toContain("Verification:\n  –/10  f(2) is 4");
    expect(shown.out).toMatch(/Page: .*loopreview[\\/]evals[\\/]1[\\/]index\.html\n {6}file:\/\/\//);
    const json = JSON.parse((await lr("show", "1", "--json")).out);
    expect(json.scores).toEqual({ bugs: 3, security: 10 });
    expect(json.findings[0]).toMatchObject({ id: "1.a1.1", agent: "a1", criterion: "bugs" });
    expect((await lr("show", "9")).code).toBe(1);
  });

  it("prints no control character it was given, so that a reviewer's text cannot rewrite the terminal", async () => {
    expect(printable("a\u001b[2Jb\u0007\tc\r\n\u009b")).toBe("a[2Jb\tc\n");
    let err = "";
    expect(await main(["\u001b]0;pwned\u0007x"], { cwd: tmpdir(), env: {}, out: () => {}, err: (s) => (err += s) })).toBe(2);
    expect(err).toContain("Unknown command: ]0;pwnedx");
    expect(err).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
  });

  it("reads a manifest from a file, its paths relative to it, and prints the items judged weak", async () => {
    setUp();
    repo.write("review/manifest.json", JSON.stringify({ task: "Double f.", proofs: [{ title: "f(2) is 4", command: "node f.js 2", output: "4" }], notes: [{ id: "speed", text: "No slower." }], files: [{ path: "log.txt" }] }));
    repo.write("review/log.txt", "log");
    expect((await lr("prepare", "--manifest", "review/manifest.json")).code).toBe(0);
    await lr("brief", "1", "--agent", "claude=intent,bugs");
    const evals = new Evals(repo.dir);
    const [reviewer] = evals.brief(1, () => "");
    const prompt = readFileSync(reviewer!.prompt, "utf8");
    const result = fakeResult(prompt, ["intent", "bugs"]);
    writeFileSync(reviewer!.result, JSON.stringify({ ...result, context: result.context.filter((s) => s.criterion !== "bugs") }));
    expect((await lr("submit", "1", "a1")).err).toContain("no bugs score for manifest items");
    writeFileSync(reviewer!.result, JSON.stringify({ ...result, parts: [...result.parts, result.parts[0]] }));
    expect((await lr("submit", "1", "a1")).err).toContain("duplicate bugs scores for P1");
    const { prompts } = review(evals, 1);
    expect(prompts[0]).toContain("- note:speed: No slower.");
    const r = await lr("show", "1");
    expect(r.out).toContain("What the owner provided, judged weak:");
    expect(r.out).toContain("Verification:\n  6/10  f(2) is 4");
    expect(r.out).toMatch(/6\/10 {2}\[Does the job\] note:speed No slower\./);
    expect((await lr("prepare", "--manifest", "nope.json")).err).toContain("Cannot read the manifest");
  });

  it("reads --agent specs and refuses bad ones", () => {
    expect(parseAgent("codex:o3=bugs,security")).toEqual({ runner: "codex", model: "o3", effort: null, criteria: ["bugs", "security"] });
    expect(parseAgent("claude=intent")).toEqual({ runner: "claude", model: null, effort: null, criteria: ["intent"] });
    expect(parseAgent("claude:opus@max=bugs")).toEqual({ runner: "claude", model: "opus", effort: "max", criteria: ["bugs"] });
    expect(parseAgent("codex@high=bugs")).toEqual({ runner: "codex", model: null, effort: "high", criteria: ["bugs"] });
    expect(() => parseAgent("claude")).toThrow(/Invalid/);
    expect(() => parseAgent("claude=Speed!")).toThrow(/Invalid criterion id/);
  });

  it("prints its usage", async () => {
    setUp();
    expect((await lr("help")).out).toContain("lr brief <id>");
    expect((await lr("help", "manifest")).out).toContain('"decisions"');
    expect((await lr("nope")).code).toBe(2);
  });
});

describe("the summary of a criterion", () => {
  it("is the one of the agent that scored it lowest, among those done", () => {
    const agent = (id: string, status: "done" | "waiting", score: number, criteria = ["bugs"]) => ({
      id,
      status,
      criteria,
      result: { summary: criteria.map((criterion) => ({ criterion, score, summary: `${id} says ${score}.` })), parts: [], findings: [], context: [] },
    });
    const e = { agents: [agent("a1", "done", 7), agent("a2", "done", 3), agent("a3", "waiting", 1), agent("a4", "done", 0, ["security"])] } as never;
    expect(criterionSummary(e, "bugs")).toBe("a2 says 3.");
    expect(criterionSummary(e, "tests")).toBeUndefined();
  });
});

describe("lr page", () => {
  it("writes the page again, and opens it when asked", async () => {
    setUp();
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "manifest.json");
    const r = await lr("page", "1", "--open");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/index\.html\nfile:\/\/\//);
    expect(r.opened).toHaveLength(1);
    expect((await lr("page", "7")).err).toContain("not found");
  });
});
