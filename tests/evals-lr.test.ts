import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { remarksTable } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData, writePage } from "../src/core/page.ts";
import { latest, overall, verifyRuns } from "../src/core/scores.ts";
import { reviewHTML } from "../web/review.ts";
import { AT_FACTOR, atCheck, fakeResult, featureRepo, MANIFEST, review } from "./helpers.ts";
import { repo, agents, analyze, lr, pass, fix, dispute, setRepo } from "./evals-shared.ts";

describe("the evaluation of a branch", () => {
  it("is found whatever the spelling of its target", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals, { base: "main" });
    expect(analyze(evals, { base: "refs/heads/main" }).id).toBe(e.id);
    repo.git("remote", "add", "origin", repo.dir);
    repo.git("update-ref", "refs/remotes/origin/main", repo.git("rev-parse", "main").trim());
    expect(analyze(evals, { base: "origin/main" }).id).toBe(e.id);
    // A local branch named like a remote one is a target of its own.
    repo.git("branch", "origin/main", "main");
    expect(analyze(evals, { base: "refs/heads/origin/main" }).id).not.toBe(e.id);
  });

  it("starts anew when the branch's stored one is of an older lr", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    // What an older lr wrote carries its format number: lr sets it aside before reading anything else.
    const spec = join(evals.dir, String(e.id), "spec.json");
    writeFileSync(spec, JSON.stringify({ ...JSON.parse(readFileSync(spec, "utf8")), format: 3 }));
    expect(evals.find(e.id)).toBeNull();
    expect(analyze(evals).id).toBe(e.id + 1);
  });
});

describe("through lr", () => {
  /** Remarks 1 and 2 of bugs, both disputed and refused by the reviewer. */
  async function refusedDisputes(): Promise<Evals> {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "m.json");
    pass(evals, 1, ["bugs"]);
    pass(evals, 1, ["bugs"], () => "holds");
    evals.respond(1, [dispute(1), dispute(2)]);
    pass(evals, 1, ["bugs"], () => "disagree", false);
    return evals;
  }

  it("settles a dispute as the user said: --accept closes it, --refuse leaves it for the owner to fix, the page says so", async () => {
    const evals = await refusedDisputes();
    const accepted = (await lr("settle", "1", "--accept", "--note", "Right.")).out;
    expect(accepted).toContain("Remark 1 of evaluation #1: dispute accepted by the user, closed");
    // A reviewer's remark has no item: what taking a verify item unproved does is not said.
    expect(accepted).not.toContain("Its item stays ✗");
    expect((await lr("settle", "2", "--refuse", "--note", "Fix it.")).out).toContain("Remark 2 of evaluation #1: dispute refused by the user: the owner fixes it");
    const [one, two] = evals.remarks(evals.get(1));
    expect(one).toMatchObject({ state: "dispute_accepted", ruling: "accepted" });
    expect(one!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_accepted", text: "Right." });
    expect(two).toMatchObject({ state: "dispute_refused", ruling: "refused" });
    expect(two!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_refused", text: "Fix it." });
    const pages = join(evals.dir, "1", "findings");
    expect(readFileSync(join(pages, "1.html"), "utf8")).toContain("Closed: dispute accepted.");
    expect(readFileSync(join(pages, "2.html"), "utf8")).toContain("Waiting for the owner&#39;s fix: you refused the dispute.");
    expect((await lr("settle", "2", "--accept")).code).toBe(1);
  });

  it("writes a page for each remark it links to, closed ones included, with its code and history", async () => {
    const evals = await refusedDisputes();
    await lr("settle", "1", "--accept");
    const index = readFileSync(evals.pageFile(1), "utf8");
    const links = JSON.stringify(readPageData(index).view.remarks.map((r) => r.number));
    expect(links).toBe("[1,2]");
    for (const n of [1, 2]) {
      const html = readFileSync(join(evals.dir, "1", "findings", `${n}.html`), "utf8");
      expect(html).toContain(`<span class="crumb-sep">/</span>Remark ${n}</span>`);
      expect(html).toContain("return x * 2;");
      expect(html).toContain("the owner disputes it");
      expect(html).toContain("dispute refused");
    }
    expect(readFileSync(join(evals.dir, "1", "findings", "1.html"), "utf8")).toContain("the user accepts the dispute");
    // The last remark's page has no Next: the one before links to it.
    expect(readFileSync(join(evals.dir, "1", "findings", "1.html"), "utf8")).toContain('<a class="btn sm" href="2.html">Next →</a>');
    expect(readFileSync(join(evals.dir, "1", "findings", "2.html"), "utf8")).toContain('<span class="btn sm" aria-disabled="true">Next →</span>');
  });

  it("reads a pass's locations at the commit it was briefed on, though the branch moved meanwhile", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    repo.write("src/a.ts", "// moved\n// down\nexport const a = 3;\n\nexport function f(x: number) {\n  return x * 3;\n}\n");
    const moved = repo.commit("Moved");
    // The evaluation moves to the new commit before the pass hands in: its code is still read at the pass's.
    expect(analyze(evals).headSha).toBe(moved);
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"])));
    const [remark] = evals.remarks(evals.get(e.id));
    expect(remark!.locations[0]).toMatchObject({ commit: e.headSha, lines: [{ n: 4, text: "  return x * 2;" }] });
  });

  it("moves a reviewer's checkout to the commit of its next pass, with that commit's files", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    const first = evals.reviewer(e.id, "a1").checkout;
    repo.write("src/a.ts", "export const a = 3;\n");
    const head = repo.commit("Three");
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    expect(r!.checkout).toBe(first);
    expect(repo.git("-C", r!.checkout, "rev-parse", "HEAD").trim()).toBe(head);
    expect(readFileSync(join(r!.checkout, "src", "a.ts"), "utf8")).toBe("export const a = 3;\n");
    expect(readFileSync(r!.prompt, "utf8")).toContain(head.slice(0, 10));
  });

  it("writes the page again when an answer arrives while it renders, so that no answer is hidden", async () => {
    const evals = await refusedDisputes();
    const view = evals.view.bind(evals);
    let calls = 0;
    // The first snapshot is taken, then the owner answers before the page is checked.
    evals.view = (id: number) => {
      const v = view(id);
      if (calls++ === 0) evals.settle(1, 2, false, "Fix it.");
      return v;
    };
    const file = writePage(evals, 1, { js: "", css: "" });
    expect(calls).toBeGreaterThan(1);
    expect(readPageData(readFileSync(file, "utf8")).view.remarks[1]).toMatchObject({ ruling: "refused" });
    expect(readFileSync(join(evals.dir, "1", "findings", "2.html"), "utf8")).toContain("you refused the dispute");
  });
});

describe("the example of the issue, through lr", () => {
  it("ends with 5 remarks: 2 fixed and verified, 1 fix refused, 2 new, on the commits they were raised on", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    const commitA = e.headSha;
    // Monday: the tests reviewer adds 3 remarks on commit A.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    const [t1] = evals.brief(e.id, () => "lr submit");
    const three = ["One", "Two", "Three"].map((title) => ({ criterion: "tests", harm: "breaks", reach: "normal", title: `Untested ${title.toLowerCase()}`, label: "bug", when: "A user runs it.", result: "No test.", observation: "", cost: "", proof: "Read in the code.", fix: "Add one.", locations: [AT_FACTOR] }));
    evals.submit(e.id, t1!.agent, JSON.stringify({ ...fakeResult(readFileSync(t1!.prompt, "utf8"), ["tests"]), summary: [{ criterion: "tests", summary: "Untested." }], findings: three }));
    // The owner fixes them on commit B and answers them.
    repo.write("tests/a.test.ts", "test\n");
    const commitB = repo.commit("Tests");
    writeFileSync(join(repo.dir, "answers.json"), JSON.stringify([fix([1, 2, 3])]));
    const answered = await lr("respond", "--file", "answers.json");
    expect(answered.code, answered.out).toBe(0);
    expect(answered.out).toContain("3 answers recorded on evaluation #1");
    // Tuesday: the performance reviewer adds 1 remark on B.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["performance"] }]);
    const [p] = evals.brief(e.id, () => "lr submit");
    const slow = { criterion: "performance", harm: "slows", reach: "normal", title: "Slow loop", label: "bug", when: "A user runs it.", result: "Quadratic.", observation: "", cost: "", proof: "Read in the code.", fix: "Use a map.", locations: [AT_FACTOR] };
    evals.submit(e.id, p!.agent, JSON.stringify({ ...fakeResult(readFileSync(p!.prompt, "utf8"), ["performance"]), summary: [{ criterion: "performance", summary: "Slow." }], findings: [slow] }));
    // The tests reviewer runs again: 2 fixes hold, 1 does not, and it finds a new problem.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    const [t2] = evals.brief(e.id, () => "lr submit");
    const again = fakeResult(readFileSync(t2!.prompt, "utf8"), ["tests"], (n) => (n === 3 ? "not_fixed" : "fixed"));
    const fourth = { criterion: "tests", harm: "breaks", reach: "normal", title: "Untested error path", label: "bug", when: "A user runs it.", result: "No test.", observation: "", cost: "", proof: "Read in the code.", fix: "Add one.", locations: [AT_FACTOR] };
    evals.submit(e.id, t2!.agent, JSON.stringify({ ...again, summary: [{ criterion: "tests", summary: "Still untested." }], findings: [fourth] }));

    const remarks = evals.remarks(evals.get(e.id));
    expect(remarks.map((r) => [r.number, r.criterion, r.state, r.history[0]!.commit])).toEqual([
      [1, "tests", "verified", commitA],
      [2, "tests", "verified", commitA],
      [3, "tests", "fix_refused", commitA],
      [4, "performance", "new", commitB],
      [5, "tests", "new", commitB],
    ]);
    const shown = (await lr("show")).out;
    expect(shown).toContain("Remarks: 3 to fix · 0 minor · 2 closed");
    // A refused fix shows what its reviewer said last, not the problem and the fix it raised first.
    expect(shown).toMatch(/3\. +\[Tested\] Untested three \(src\/a\.ts:4\) · fix refused\n {8}Judged the remark\.\n(?! {8}(No test\.|How we know|→))/);
    expect(shown).toContain("Closed:");
    // The table sent to the user leaves out the remarks fixed and verified.
    const table = (await lr("show", "--markdown")).out;
    expect(table.match(/^\| \[\d+\]/gm)).toEqual(["| [3]", "| [5]", "| [4]"]);
    expect(table).not.toContain("fixed and verified");
  });
});

describe("rounds", () => {
  it("exist no more in the stored data, the CLI's output or the page", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    const outs = [(await lr("help")).out, (await lr("help", "respond")).out, (await lr("analyze", "--manifest", "m.json")).out];
    pass(evals, 1, ["bugs"]);
    evals.respond(1, [fix(1)]);
    pass(evals, 1, ["bugs"], () => "not_fixed");
    outs.push((await lr("show")).out, (await lr("show", "--markdown")).out, (await lr("list")).out);
    for (const out of outs) expect(out).not.toMatch(/\bround/i);
    const stored = readdirSync(join(evals.dir, "1"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"));
    for (const f of stored) expect(readFileSync(join(evals.dir, "1", f), "utf8")).not.toMatch(/"(previous|responses|settled|fresh|carried|reviewedBefore|verifyLoop|priorVerify|declined)"/);
    const page = readFileSync(evals.pageFile(1), "utf8");
    expect(JSON.stringify(readPageData(page))).not.toMatch(/\bround/i);
    expect(reviewHTML(evals.get(1), evals.remarks(evals.get(1)))).not.toMatch(/\bround/i);
  });
});

describe("lr settle and lr brief --replace", () => {
  it("refuses a ruling with neither --accept nor --refuse, or both, and leaves the dispute as it was", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "m.json");
    pass(evals, 1, ["bugs"]);
    evals.respond(1, [dispute(1)]);
    pass(evals, 1, ["bugs"], () => "disagree", false);
    const before = JSON.stringify(evals.remarks(evals.get(1)));
    expect((await lr("settle", "1")).out).toContain("Usage: lr settle");
    expect((await lr("settle", "1", "--accept", "--refuse")).out).toContain("Usage: lr settle");
    expect(JSON.stringify(evals.remarks(evals.get(1)))).toBe(before);
  });

  it("drops a stopped pass for one on the head, and warns of the criteria it had that no new pass takes", async () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "m.json");
    await lr("brief", "--agent", "claude=bugs,security");
    expect((await lr("brief", "--agent", "claude=bugs")).code).toBe(1);
    const out = (await lr("brief", "--agent", "claude=bugs", "--replace")).out;
    expect(out).toContain("Warning, tell the user: --replace dropped a1, which also had security");
    expect(out).toMatch(/a2 +claude/);
    expect(evals.get(1).agents.map((a) => [a.id, a.status])).toEqual([
      ["a1", "dropped"],
      ["a2", "waiting"],
    ]);
  });
});

describe("the reviewers", () => {
  it("each get a checkout of their head and a prompt, and their results are stored", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, agents);
    const { prompts, checkouts } = review(evals, e.id);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("- src/a.ts (modified, +2 −2)");
    expect(prompts[1]).toContain('"enum":["quality","security"]');
    expect(checkouts.map((c) => basename(c))).toEqual([`${e.id}-bugs`, `${e.id}-quality+security`]);
    const done = evals.get(e.id);
    expect(done.agents.map((a) => a.status)).toEqual(["done", "done"]);
    expect(overall(done)).toEqual({ bugs: 3, quality: 10, security: 10 });
    expect(done.agents[0]!.result!.findings[0]!.locations).toEqual([
      { path: "src/a.ts", lineStart: 4, lineEnd: 4, side: "head", role: "problem", note: "The factor.", commit: done.headSha, lines: [{ t: "+", o: null, n: 4, text: "  return x * 2;" }] },
    ]);
    const view = evals.view(e.id);
    expect(view.files.map((f) => [f.path, f.skipped])).toEqual([
      ["package-lock.json", "generated"],
      ["src/a.ts", null],
      ["src/b.ts", null],
    ]);
    expect(view.commits.map((c) => c.subject)).toEqual(["Double f"]);
  });

  it("keep their checkout while the branch lives, and the one a reviewer submits from until the next lr command", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, [agents[0]!]);
    const [r] = evals.brief(e.id, () => "lr submit");
    new Evals(r!.checkout).submit(e.id, "a1", JSON.stringify(fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"])));
    evals.sweep();
    expect(existsSync(r!.checkout)).toBe(true);
    // The branch is gone: lr removes its checkouts, but not the one it runs in.
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-D", "feature");
    new Evals(r!.checkout).sweep();
    expect(existsSync(r!.checkout)).toBe(true);
    evals.sweep();
    expect(existsSync(r!.checkout)).toBe(false);
  });

  it("refuse a result that is not JSON, or for an agent that does not exist", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    evals.setAgents(e.id, [agents[0]!]);
    expect(() => evals.submit(e.id, "a1", "I found nothing.")).toThrow(/not valid: .*no JSON/);
    expect(() => evals.submit(e.id, "a9", "{}")).toThrow(/no agent a9/);
    expect(evals.get(e.id).agents[0]!.status).toBe("waiting");
  });

  it("works from a linked worktree, storing in the common git directory", () => {
    setRepo(featureRepo());
    const linked = `${repo.dir}-linked`;
    repo.git("worktree", "add", "-q", "--detach", linked, "feature");
    try {
      const fromLinked = new Evals(linked);
      expect(fromLinked.dir).toBe(new Evals(repo.dir).dir);
      expect(fromLinked.dir).toContain(join(".git", "loopreview", "evals"));
      const e = analyze(fromLinked);
      expect(new Evals(repo.dir).get(e.id).head).toBe("feature");
    } finally {
      repo.git("worktree", "remove", "--force", linked);
    }
  });
});

describe("Verify", () => {
  it("shows its latest pass, its screenshots kept, and raises its items ✗ as remarks", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    const run = (ok: boolean) => {
      evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
      const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
      mkdirSync(join(r!.checkout, ".lr-runs"), { recursive: true });
      writeFileSync(join(r!.checkout, ".lr-runs", "shot.png"), "png");
      const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["verify"]);
      const runs = result.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] }));
      const context = result.context.map((c) => atCheck(c, ok));
      evals.submit(e.id, r!.agent, JSON.stringify({ ...result, runs, context, summary: [{ criterion: "verify", summary: "Verdict." }] }));
    };
    run(false);
    const first = evals.remarks(evals.get(e.id));
    expect(first.map((r) => [r.criterion, r.item, r.title, r.state])).toContainEqual(["verify", "coverage:intent", expect.any(String), "new"]);
    expect(first.every((r) => r.criterion === "verify" && r.blocking && r.harm === null)).toBe(true);
    evals.respond(e.id, first.map((r) => ({ remark: r.number, status: "fixed", text: "Done." })));
    run(true);
    const shown = latest(evals.get(e.id));
    expect(overall(shown).verify).toBe(10);
    // The evidence passed in the first pass on the same commit: the second keeps that run and its screenshot.
    expect([...verifyRuns(shown).values()][0]!.media).toEqual(["a1-run-1-shot.png"]);
    const remarks = evals.remarks(evals.get(e.id));
    expect(remarks.every((r) => r.state === "verified")).toBe(true);
    // Every remark fixed and verified: the table sent to the user is one sentence, with no header.
    expect(remarksTable(evals.get(e.id), remarks, String)).toBe("No remarks left: every one is fixed and verified.\n");
  });
});

describe("Evals.view", () => {
  it("keeps the files of the commit the evaluation is at, until a command moves it", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    const before = evals.view(e.id).files;
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    expect(evals.view(e.id).files).toEqual(before);
    evals.setAgents(e.id, [agents[0]!]);
    expect(evals.view(e.id).files.map((f) => f.path)).toContain("src/c.ts");
  });
});
