import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { writePage } from "../src/core/page.ts";
import { verifyRuns, latest, overall } from "../src/core/scores.ts";
import { AT_FACTOR, fakeResult, featureRepo, MANIFEST, FIX_AT } from "./helpers.ts";
import { repo, analyze, lr, pass, fix, stateOf, setRepo } from "./evals-shared.ts";

describe("passes and commands at the same time", () => {
  it("keep every pass when lr analyze writes a new analysis, and the next brief still adds passes", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    analyze(evals, { manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, why: "Callers need it." } } });
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.criteria, a.analysis])).toEqual([
      ["a1", ["bugs"], 1],
      ["a2", ["tests"], 2],
    ]);
    // Each brief is a file of its own, created once: lr analyze and lr respond never rewrite one.
    expect(readdirSync(join(evals.dir, String(e.id), "agents")).filter((f) => f.startsWith("brief-")).sort()).toEqual(["brief-0.json", "brief-1.json"]);
  });

  it("check a result against the analysis its pass was briefed with, and show verify's verdict on that analysis only", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(r!.prompt, "utf8");
    // A new criterion arrives while verify is at work: its result answers the prompt it was given.
    const changed = { ...MANIFEST, acceptance_criteria: [...MANIFEST.acceptance_criteria, { id: "negative", what: "f of -1 gives -2" }], evidence: [{ ...MANIFEST.evidence[0]!, proves: ["doubles", "negative"] }] };
    analyze(evals, { manifest: changed });
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(prompt, ["verify"])));
    const after = evals.get(e.id);
    expect(after.agents[0]).toMatchObject({ status: "done", analysis: 1 });
    expect(after.analysis).toBe(2);
    // What it saw of the first analysis proves nothing of the second.
    expect(verifyRuns(latest(after)).size).toBe(0);
    const shown = (await lr("show")).out;
    expect(shown).toContain("Verify: not run on the latest commit and analysis");
    expect((await lr("show", "--pr")).out).toContain("- ⏳ f of -1 gives -2");
  });

  it("judge a remark as it stood when the pass was briefed: an answer given meanwhile waits for the next pass", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(r!.prompt, "utf8");
    expect(prompt).toContain("Where it stands: new");
    evals.respond(e.id, [fix(1)]);
    // Its prompt asked whether remark 1 still holds: that verdict is taken, and leaves the newer fix to verify.
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(prompt, ["bugs"], () => "holds", false)));
    const [one] = evals.remarks(evals.get(e.id));
    expect(one).toMatchObject({ state: "fixed" });
    expect(one!.history.map((h) => h.action)).toEqual(["raised", "answered_fixed"]);
    // The next pass judges the fix.
    expect(pass(evals, e.id, ["bugs"], () => "fixed", false)).toContain("Where it stands: fixed, to verify");
    expect(stateOf(evals, e.id)).toEqual([[1, "verified"]]);
  });

  it("let the owner replace a pass that stopped without handing in, by a pass on the head", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [stuck] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(stuck!.prompt, "utf8");
    repo.write("src/c.ts", "export const c = 3;\n");
    const head = repo.commit("More");
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/a1 \(bugs\) of evaluation #1 is still at work on these criteria.*--replace/);
    expect(evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }], true)).toEqual({ added: ["a2"], dropped: [{ id: "a1", criteria: [] }] });
    expect(evals.get(e.id).agents.map((a) => [a.id, a.status, a.headSha])).toEqual([
      ["a1", "dropped", e.headSha],
      ["a2", "waiting", head],
    ]);
    expect(() => evals.submit(e.id, "a1", JSON.stringify(fakeResult(prompt, ["bugs"])))).toThrow(/a1 was replaced by a later pass/);
    // lr brief gets ready only the pass still waiting.
    expect(evals.brief(e.id, () => "lr submit").map((r) => r.agent)).toEqual(["a2"]);
  });

  it("brief only the new passes when some are added while others are at work", async () => {
    setRepo(featureRepo());
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "m.json");
    expect((await lr("brief", "--agent", "claude=bugs")).out).toContain("a1  claude");
    const second = (await lr("brief", "--agent", "claude=tests")).out;
    expect(second).toContain("a2  claude");
    expect(second).not.toContain("a1  claude");
    // Without a new pass, lr brief gets ready again those still at work.
    expect((await lr("brief")).out).toMatch(/a1  claude[\s\S]*a2  claude/);
  });

  it("record no answer of a batch when one of them points at lines that do not exist", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    pass(evals, e.id, ["bugs"], () => "holds");
    const missing = { ...FIX_AT, line_start: 900, line_end: 901 };
    expect(() => evals.respond(e.id, [fix(1), { ...fix(2), locations: [missing] }])).toThrow(/the response to remark 2, location 1/);
    expect(stateOf(evals, e.id)).toEqual([
      [1, "new"],
      [2, "new"],
    ]);
    expect(evals.events(e.id).filter((ev) => ev.type === "response")).toEqual([]);
  });
});

describe("commands that cross each other", () => {
  it("counts a stored result only once its remarks are published, and publishes it once when lr submit runs again", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    // lr stopped after storing the result, before publishing it.
    const dir = join(evals.dir, String(e.id));
    rmSync(join(dir, "events", "1.json"));
    expect(evals.get(e.id).agents[0]!.status).toBe("waiting");
    expect(overall(latest(evals.get(e.id))).bugs).toBeUndefined();
    expect(evals.remarks(evals.get(e.id))).toEqual([]);
    // lr submit again publishes it, once: its remark appears, and the pass is done.
    evals.submit(e.id, "a1", "{}");
    expect(evals.get(e.id).agents[0]!.status).toBe("done");
    expect(evals.remarks(evals.get(e.id)).map((r) => r.number)).toEqual([1]);
    expect(() => evals.submit(e.id, "a1", "{}")).toThrow(/already handed in/);
    expect(evals.events(e.id).filter((ev) => ev.type === "pass" && ev.agent === "a1")).toHaveLength(1);
    // So does any command that adds a pass or an event, before it reads the remarks.
    rmSync(join(dir, "events", "1.json"));
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.status, a.asked])).toEqual([
      ["a1", "done", []],
      ["a2", "waiting", [1]],
    ]);
    expect(evals.events(e.id).filter((ev) => ev.type === "pass" && ev.agent === "a1")).toHaveLength(1);
  });

  it("stores an answer right after the events it was checked against, and replays none that a later event made wrong", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [fix(1)]);
    pass(evals, e.id, ["bugs"], () => "fixed", false);
    expect(stateOf(evals, e.id)).toEqual([[1, "verified"]]);
    // A fix checked while the remark was open, stored after the verdict closed it, changes nothing.
    const dir = join(evals.dir, String(e.id), "events");
    const late = { seq: 99, at: new Date().toISOString(), commit: e.headSha, type: "response", answers: [{ remark: 1, status: "fixed", text: "Late.", locations: [] }] };
    writeFileSync(join(dir, "99.json"), JSON.stringify(late));
    expect(stateOf(evals, e.id)).toEqual([[1, "verified"]]);
    // lr respond itself checks the remark as the latest event leaves it.
    expect(() => evals.respond(e.id, [fix(1)])).toThrow(/remark 1 is closed \(fixed and verified\)/);
  });

  it("gives a branch one evaluation even when two lr analyze start it together", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const rival = new Evals(repo.dir);
    // The rival lr analyze writes and claims its evaluation while this one is writing its own.
    const claim = (evals as any).claim.bind(evals);
    (evals as any).claim = (file: string, id: number) => {
      analyze(rival);
      return claim(file, id);
    };
    const e = analyze(evals);
    expect(evals.list().map((x) => x.id)).toEqual([e.id]);
    expect(rival.list().map((x) => x.id)).toEqual([e.id]);
  });

  it("analyses a detached commit first in a repository, where no branch was analysed yet", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const sha = repo.git("rev-parse", "feature").trim();
    expect(analyze(evals, { head: sha }).head).toBe(sha);
    expect(evals.list()).toHaveLength(1);
  });

  it("leaves no evaluation and no lock behind an lr analyze interrupted before its claim", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    (evals as any).claim = () => {
      throw new Error("Interrupted");
    };
    expect(() => analyze(evals)).toThrow(/Interrupted/);
    const next = new Evals(repo.dir);
    expect(next.list()).toEqual([]);
    expect(next.forBranch("feature")).toBeNull();
    const e = analyze(next);
    expect(next.list().map((x) => x.id)).toEqual([e.id]);
  });

  it("gives a branch made again under its name a new evaluation, which commands take, and keeps it through reflog expiry", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const first = analyze(evals);
    pass(evals, first.id, ["bugs"]);
    // Git forgetting the branch's history keeps its evaluation.
    repo.git("reflog", "expire", "--expire=now", "--all");
    expect(analyze(evals).id).toBe(first.id);
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-q", "-D", "feature");
    repo.git("checkout", "-q", "-b", "feature");
    repo.write("src/n.ts", "export const n = 1;\n");
    repo.commit("New work");
    // Until it is analysed, the branch made again has no evaluation of its own.
    expect(evals.forBranch("feature")).toBeNull();
    const second = analyze(evals);
    expect(second.id).not.toBe(first.id);
    expect(second.agents).toEqual([]);
    expect(evals.remarks(second)).toEqual([]);
    expect(evals.forBranch("feature")).toMatchObject({ evaluation: { id: second.id }, others: [] });
  });

  it("keeps the analysis when lr analyze gets the same manifest, criteria and files, and verify's verdict with it", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["verify"]);
    expect(evals.analyze({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST }).changed).toBe(false);
    const same = evals.get(e.id);
    expect(same.analysis).toBe(1);
    expect(verifyRuns(latest(same)).size).toBe(1);
    expect(readdirSync(join(evals.dir, String(e.id), "analyses"))).toEqual(["1.json"]);
    expect(evals.analyze({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, why: "Other." } } }).changed).toBe(true);
  });

  it("counts verify only on the commits it ran on: a new commit shows it as not run, code scores stay", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["verify"]);
    pass(evals, e.id, ["bugs"]);
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    // Briefing another reviewer moves the evaluation to the new commit, with the same analysis.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["security"] }]);
    const moved = evals.get(e.id);
    expect(moved.analysis).toBe(1);
    expect(verifyRuns(latest(moved)).size).toBe(0);
    expect(overall(latest(moved)).bugs).toBe(3);
    expect((await lr("show")).out).toContain("Verify: not run on the latest commit and analysis");
    expect((await lr("show", "--pr")).out).toContain("- ⏳ f of 2 gives 4");
  });

  it("keeps code scores when the analysis changes", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    analyze(evals, { manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, why: "Other." } } });
    expect(overall(latest(evals.get(e.id))).bugs).toBe(3);
  });

  it("stores each analysis's files under names of their own: a later one never writes over an earlier one's", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const attach = (content: string) => {
      writeFileSync(join(repo.dir, "out.txt"), content);
      return { ...MANIFEST, evidence: [{ ...MANIFEST.evidence[0]!, files: ["out.txt"] }] };
    };
    const e = analyze(evals, { manifest: attach("first") });
    analyze(evals, { manifest: attach("second") });
    const files = join(evals.dir, String(e.id), "files");
    expect(readdirSync(files).sort()).toEqual(["out-2.txt", "out.txt"]);
    expect(readFileSync(join(files, "out.txt"), "utf8")).toBe("first");
    expect(readFileSync(join(files, "out-2.txt"), "utf8")).toBe("second");
  });

  it("refuses a verdict that keeps a code remark open without saying where it still is", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"], () => "holds", false);
    const bare = { ...result, verdicts: result.verdicts.map(({ remark, criterion, verdict, note }) => ({ remark, criterion, verdict, note })) };
    expect(() => evals.submit(e.id, r!.agent, JSON.stringify(bare))).toThrow(/does not say where the problem still is/);
    expect(evals.get(e.id).agents[1]!.status).toBe("waiting");
  });

  it("refuses answers with a bad number among good ones, or no kind, and records none of them", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    expect(() => evals.respond(e.id, [{ ...fix(1), remark: [1, 0] }])).toThrow(/must be a remark's number/);
    expect(() => evals.respond(e.id, [{ ...fix(1), status: null }])).toThrow(/status: is required/);
    expect(evals.events(e.id).filter((ev) => ev.type === "response")).toEqual([]);
    expect(stateOf(evals, e.id)).toEqual([[1, "new"]]);
  });

  it("empties a reused checkout of what the previous reviewer left, but what git ignores", () => {
    setRepo(featureRepo());
    repo.write(".gitignore", "node_modules/\n");
    repo.commit("Ignore");
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    const checkout = evals.reviewer(e.id, "a1").checkout;
    writeFileSync(join(checkout, "left.txt"), "from the previous reviewer");
    mkdirSync(join(checkout, "node_modules"), { recursive: true });
    writeFileSync(join(checkout, "node_modules", "kept.js"), "");
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    evals.brief(e.id, () => "lr submit");
    expect(existsSync(join(checkout, "left.txt"))).toBe(false);
    expect(existsSync(join(checkout, "node_modules", "kept.js"))).toBe(true);
  });

  it("keeps a remark's page that a newer refresh wrote: a remark never goes away", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    writePage(evals, e.id, { js: "", css: "" });
    const newer = join(evals.dir, String(e.id), "findings", "2.html");
    writeFileSync(newer, "a page a newer refresh wrote");
    writePage(evals, e.id, { js: "", css: "" });
    expect(readFileSync(newer, "utf8")).toBe("a page a newer refresh wrote");
  });
});

describe("what a command reads while others write", () => {
  it("leaves a fix given while a pass works to the next pass, though the pass verifies the one before", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [fix(1)]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(r!.prompt, "utf8");
    // A second fix while the pass checks the first: its verdict on the first is not taken.
    evals.respond(e.id, [{ ...fix(1), text: "Fixed again." }]);
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(prompt, ["bugs"], () => "fixed", false)));
    const [one] = evals.remarks(evals.get(e.id));
    expect(one!.state).toBe("fixed");
    expect(one!.history.map((h) => h.action)).toEqual(["raised", "answered_fixed", "answered_fixed"]);
  });

  it("numbers the remarks of a pass that handed in after the evaluation was read", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    const before = evals.get(e.id);
    // A pass hands in between reading the evaluation and reading its events.
    writeFileSync(join(repo.dir, "src", "t.ts"), "");
    const [r] = evals.brief(e.id, () => "lr submit");
    const result = { ...fakeResult(readFileSync(r!.prompt, "utf8"), ["tests"]), findings: [{ criterion: "tests", harm: "breaks", reach: "normal", title: "Untested factor", label: "bug", when: "A user runs it.", result: "No test.", observation: "", cost: "", proof: "Read in the code.", fix: "Test it.", locations: [AT_FACTOR] }], summary: [{ criterion: "tests", summary: "No test." }] };
    evals.submit(e.id, r!.agent, JSON.stringify(result));
    expect(evals.remarks(before).map((x) => [x.number, x.criterion])).toEqual([
      [1, "bugs"],
      [2, "tests"],
    ]);
  });

  it("takes, without a number, the evaluation lr analyze last wrote for the branch, and names the others", async () => {
    setRepo(featureRepo());
    repo.git("branch", "develop", "main");
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "m.json", "--base", "develop");
    await lr("analyze", "--manifest", "m.json", "--base", "main");
    await lr("analyze", "--manifest", "m.json", "--base", "develop");
    const shown = (await lr("show")).out;
    expect(shown).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against develop. The branch has others: #2 (against main); give a number to use one.");
    expect(shown).toContain("Evaluation #1: feature → develop");
  });

  it("shows verify at work while its pass runs on an earlier commit", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "m.json");
    evals.setAgents(1, [{ runner: "claude", criteria: ["verify"] }]);
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    evals.setAgents(1, [{ runner: "claude", criteria: ["bugs"] }]);
    expect((await lr("show")).out).toContain("Verify: at work.");
  });
});
