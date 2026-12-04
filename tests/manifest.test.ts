import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { contextItems, upgradeManifest, validateManifest } from "../src/core/manifest.ts";
import { buildPrompt, parseResult, renderManifest } from "../src/core/prompt.ts";
import { DEFAULT_CRITERIA, type Manifest } from "../src/core/model.ts";
import { contextNotes } from "../src/core/scores.ts";
import { fakeResult, featureRepo, review, type Repo } from "./helpers.ts";

const full = {
  version: 1,
  task: { goal: "Double f." },
  ticket: "ABC-1",
  changes: [{ now: "Multiply instead of shifting", why: "Clearer.", options: ["Multiply", "Shift"], choice: "Multiply", risk: { level: "breaking", text: "f(-1) changes sign." } }],
  proofs: [
    { id: "t", kind: "test", claim: "f doubles", test: { path: "a.test.ts", name: "doubles" }, base: { result: "fail", output: "1 != 2" }, head: { result: "pass" } },
    { kind: "media", claim: "Screen", media: "shot", look: "The list" },
  ],
  checks: [{ name: "tests", result: "pass", summary: "3 tests" }],
  media: [{ id: "shot", title: "Screen", after: "shot.png" }],
  diagrams: [{ id: "flow", title: "Flow", kind: "flow", nodes: [{ id: "a", type: "decision" }, { id: "b" }], edges: [{ from: "a", to: "b", type: "branch", label: "yes" }] }],
  notes: [{ text: "Measured: no change in speed." }],
  files: [{ path: "spec.txt" }],
};

describe("validateManifest", () => {
  it("normalises a full manifest: ids and titles filled in, every field present", () => {
    const { manifest: m, issues } = validateManifest(full);
    expect(issues).toEqual([]);
    expect(m!.changes[0]).toEqual({ id: "c1", now: "Multiply instead of shifting", before: "", why: "Clearer.", kind: "changed", files: [], options: ["Multiply", "Shift"], choice: "Multiply", risk: { level: "breaking", text: "f(-1) changes sign." } });
    expect(m!.proofs[1]).toMatchObject({ id: "p2", kind: "media", media: "shot" });
    expect(m!.diagrams[0]!.nodes[0]).toMatchObject({ id: "a", label: "a", status: "unchanged", type: "decision", initial: false });
    expect(m!.files[0]).toMatchObject({ id: "f1", title: "spec.txt" });
    expect(contextItems(m!).map((x) => x.item)).toEqual(["task:goal", "proof:t", "proof:p2", "check:tests", "change:c1", "risk:c1", "diagram:flow", "note:n1", "file:f1"]);
  });

  it("says what is wrong, with the path", () => {
    const { manifest, issues } = validateManifest({
      extra: 1,
      proofs: [{ kind: "test", claim: "t" }, { kind: "media", claim: "t", media: "none" }],
      changes: [{ options: ["a"], choice: "b", risk: { text: "x", level: "huge" } }],
      media: [{ title: "m", before: "a.svg" }],
      diagrams: [{ title: "d", nodes: [{ id: "a" }], edges: [{ from: "a", to: "z" }] }],
    });
    expect(manifest).toBeNull();
    expect(issues.map((i) => i.path)).toEqual(["extra", "changes[0].choice", "changes[0].risk.level", "changes[0].now", "media[0].before", "proofs[0].test", "proofs[1].look", "proofs[1].media", "diagrams[0].edges[0].to"]);
    expect(validateManifest([]).issues[0]!.message).toMatch(/JSON object/);
    expect(validateManifest({ task: { goal: "x" } }).issues).toEqual([{ path: "proofs", message: expect.stringMatching(/^needs at least one proof that shows at a glance/) }]);
    expect(validateManifest({ verification: {}, proofs: [{ claim: "a", command: "b" }] }).issues).toEqual([{ path: "verification", message: "is now the proofs list: move it to proofs" }]);
    expect(validateManifest({ components: [], proofs: [{ claim: "a", command: "b" }] }).issues.map((i) => i.path)).toEqual(["components"]);
    expect(contextItems(validateManifest(full).manifest!, { criteria: ["bugs"], defs: DEFAULT_CRITERIA }).map((x) => x.item)).toEqual(["risk:c1", "note:n1", "file:f1"]);
    expect(contextItems(validateManifest(full).manifest!, { criteria: ["tests"], defs: DEFAULT_CRITERIA }).map((x) => x.item)).toEqual(["check:tests", "note:n1", "file:f1"]);
  });

  it("reads what the change does, with what was there before, the choice made and its risk, and keeps it short", () => {
    const proofs = [{ claim: "a", command: "b", proves: ["gate"] }];
    const change = { id: "gate", kind: "added", now: "A round is refused until every point has an answer", before: "A round could skip points", why: "Points were lost.", files: ["src/a.ts"], options: ["Refuse", "Warn"], choice: "Refuse", risk: { level: "risk", text: "Long rounds" } };
    const { manifest: m } = validateManifest({ proofs, changes: [change] });
    expect(m!.changes).toEqual([change]);
    expect(m!.proofs[0]!.proves).toEqual(["gate"]);
    // The agents read it too, as the owner's claim, and score it.
    const text = renderManifest(m!, "/f");
    expect(text).toContain(
      "- change:gate (added): A round is refused until every point has an answer\n  Before: A round could skip points\n  Why: Points were lost.\n  Files: src/a.ts.\n  Options: Refuse | Warn. Chosen: Refuse.",
    );
    expect(text).toContain("- proof:p1 (command): a\n  Proves: change:gate");
    expect(text).toContain("### Risks the owner sees\n\n- risk:gate (risk), run by change:gate: Long rounds");
    const issues = (raw: object) => validateManifest({ proofs: [{ claim: "a", command: "b" }], ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues({ changes: [{ kind: "moved", now: "x".repeat(101), before: "y".repeat(161) }] })).toEqual([
      "changes[0].now is longer than 100 characters: the page is read at a glance, say it shorter",
      "changes[0].before is longer than 160 characters: the page is read at a glance, say it shorter",
      "changes[0].kind must be one of: added, changed, removed",
    ]);
    expect(issues({ changes: [{ title: "x", now: "y" }] })).toEqual(["changes[0].title is now: now (what the reader sees now, one sentence), before (what they saw before) and why (for a choice)"]);
    expect(issues({ proofs: [{ claim: "a", command: "b", proves: ["nope"] }] })).toEqual(['proofs[0].proves no change has the id "nope"']);
    expect(issues({ task: "Do it." })[0]).toMatch(/^task is now \{ goal, points, media \}/);
    expect(issues({ task: { goal: "Do it.", points: ["a", "b", "c", "d", "e", "f"] } })).toEqual(["task.points has more than 5 points: keep what the user must know"]);
    expect(issues({ task: { goal: "Do it.", media: "none" } })).toEqual(['task.media no media has the id "none"']);
    expect(issues({ decisions: [] })).toEqual(["decisions are part of changes now: give the change its why, options and choice"]);
    expect(issues({ risks: [] })).toEqual(["risks are part of changes now: give the change that runs it a risk { level, text }"]);
  });

  it("refuses a sentence a user who has not seen the code cannot follow", () => {
    const issues = (now: string) => validateManifest({ proofs: [{ claim: "a", command: "b" }], changes: [{ now }] }).issues.map((i) => i.message.split(".")[0]);
    expect(issues("Short text: limits, rules")).toEqual(["is a heading followed by a list: write one sentence that says what the reader sees"]);
    expect(issues("Fixes the page of #9")).toEqual(["names a number, such as #12, that the reader cannot open: say what it is"]);
    expect(issues("Answers 9.a1.2 on P64")).toEqual(["names a finding, a part or an item by its id: say what it is"]);
    expect(issues("Proves task:2 and change:gate")).toEqual(["names a finding, a part or an item by its id: say what it is"]);
    expect(issues("Rewrites web/what.ts")).toEqual(["names a file: say what the reader sees, and list the files in files"]);
    expect(issues("Moves main.ts")).toEqual(["names a file: say what the reader sees, and list the files in files"]);
    // Backticks hold a command or a field as it is; before/after and Node.js are words.
    expect(issues("`lr show --json` gives `a: b` with before/after images, as Node.js does")).toEqual([]);
    expect(validateManifest({ proofs: [{ claim: "a", kind: "media", media: "m" }], media: [{ id: "m", after: "a.png" }] }).issues.map((i) => i.path)).toEqual(["proofs[0].look"]);
  });

  it("reads the manifest an older evaluation stored: its task as a goal, its decisions and risks as changes, its proofs' titles as claims", () => {
    const old = {
      task: "Double f.",
      proofs: [{ id: "p1", kind: "command", title: "Runs", command: "x", output: "" }],
      changes: [{ title: "Gate", text: "", kind: "added", files: [] }],
      decisions: [{ id: "d1", title: "Refuse", text: "Why.", options: ["Refuse", "Warn"], choice: "Refuse" }],
      risks: [{ id: "r1", title: "Slow", text: "Long rounds.", level: "risk" }],
    } as unknown as Manifest;
    const none = { before: "", files: [], options: [], choice: null, risk: null };
    expect(upgradeManifest(old)).toEqual({
      task: { goal: "Double f.", points: [], media: null },
      proofs: [{ id: "p1", kind: "command", title: "Runs", claim: "Runs", look: "", proves: [], command: "x", output: "" }],
      changes: [
        { ...none, id: "c1", now: "Gate", why: "", kind: "added" },
        { ...none, id: "d1", now: "Refuse", why: "Why.", kind: "changed", options: ["Refuse", "Warn"], choice: "Refuse" },
        { ...none, id: "r1", now: "Slow", why: "", kind: "changed", risk: { level: "risk", text: "Long rounds." } },
      ],
    });
    expect(upgradeManifest(undefined)).toBeNull();
  });

  it("lets one response answer the findings that report the same problem, one each", () => {
    const proofs = [{ claim: "a", command: "b" }];
    const { manifest } = validateManifest({ proofs, responses: [{ finding: ["1.a1.2", "1.a3.1"], status: "fixed", text: "Same problem." }, { finding: "1.a2.1", status: "disputed", text: "No." }] });
    expect(manifest!.responses).toEqual([
      { finding: "1.a1.2", status: "fixed", text: "Same problem." },
      { finding: "1.a3.1", status: "fixed", text: "Same problem." },
      { finding: "1.a2.1", status: "disputed", text: "No." },
    ]);
    const issues = (responses: unknown) => validateManifest({ proofs, responses }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues([{ finding: ["1.a1.1", "1.a1.2"], status: "fixed", text: "x" }, { finding: "1.a1.2", status: "fixed", text: "y" }])).toEqual(['responses[1].finding "1.a1.2" is answered twice']);
    expect(issues([{ finding: [], status: "fixed", text: "x" }, { finding: ["1.a1.1", "x"], status: "fixed", text: "x" }])).toEqual([
      "responses[0].finding must be a finding id, such as 4.a2.3, or a list of them",
      "responses[1].finding must be a finding id, such as 4.a2.3, or a list of them",
    ]);
  });
});

describe("an evaluation with a manifest", () => {
  let repo: Repo;
  afterEach(() => repo?.cleanup());

  it("copies its files, takes the task as intent, shows it to the agents and keeps their scores of its items", async () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["job"] }, { runner: "claude", criteria: ["approach"] }], createdBy: "me", manifest: full, manifestDir: repo.dir });
    expect(e.intent).toBe("Double f.");
    expect(e.manifest!.media[0]!.after).toBe("1-shot.png");
    expect(e.manifest!.files[0]!.path).toBe("2-spec.txt");
    expect(readFileSync(evals.file(e.id, "2-spec.txt"), "utf8")).toBe("The spec.");
    expect(() => evals.file(e.id, "../spec.json")).toThrow(/not found/);

    const { prompts, checkouts } = review(evals, e.id);
    const done = evals.get(e.id);
    const call = { prompt: prompts[0]! };
    const other = { prompt: prompts[1]! };
    expect(checkouts[0]).not.toBe(checkouts[1]);
    expect(call.prompt).toContain(join(evals.filesDir(e.id), "1-shot.png"));
    expect(call.prompt).toContain("## What the owner provides besides the code");
    expect(call.prompt).toContain("- change:c1 (changed): Multiply instead of shifting");
    expect(call.prompt).toContain("### Proofs that the change works\n\n- proof:t (test): f doubles");
    expect(call.prompt).toContain("Checking the proofs is your job");
    expect(call.prompt.split("- proof:t (test)").length).toBe(2);
    expect(other.prompt).not.toContain("Checking the proofs is your job");
    expect(call.prompt).toContain("On the base branch: fail");
    expect(call.prompt).toContain("node a \"a\" [unchanged, decision]");
    expect(call.prompt).toContain(join(evals.filesDir(e.id), "2-spec.txt"));
    expect(call.prompt).toContain("`context`: a score for each of these items of the owner's (task:goal, proof:t, proof:p2, check:tests, change:c1)");
    expect(other.prompt).toContain("(change:c1, diagram:flow, note:n1, file:f1)");
    const notes = contextNotes(done);
    expect(notes.get("proof:t")).toEqual([{ agent: "a1", criterion: "job", score: 6, note: "Checked proof t." }]);
    expect(notes.get("task:goal")).toEqual([{ agent: "a1", criterion: "job", score: 6, note: "Checked task goal." }]);
    expect(notes.get("change:c1")).toEqual([
      { agent: "a1", criterion: "job", score: 6, note: "Checked change c1." },
      { agent: "a2", criterion: "approach", score: 6, note: "Checked change c1." },
    ]);
    expect(notes.has("risk:c1")).toBe(false);
  });

  it("refuses a result that scores an item twice, leaves a low score unexplained, or writes what the page reader cannot follow", () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["job"] }], createdBy: "me", manifest: full, manifestDir: repo.dir });
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["job"]);
    const twice = [...result.context, { ...result.context[0]!, score: 2 }];
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: twice }))).toThrow(/duplicate job scores for manifest items task:goal/);
    // A score below 10 says what keeps it from 10.
    const mute = result.context.map((c) => ({ ...c, note: "" }));
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: mute }))).toThrow(/job scores below 10 without a note saying what keeps them from 10, for manifest items task:goal, proof:t/);
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, summary: [{ criterion: "job", score: 9, summary: "" }] }))).toThrow(/the job summary scores below 10 and does not say what keeps it from 10/);
    // What the page shows the user is short and plain, as the owner's sentences are.
    const unclear = result.context.map((c, i) => ({ ...c, note: i ? "Shown in web/what.ts." : "x".repeat(300) }));
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: unclear }))).toThrow(/the job note on task:goal is longer than 240 characters\n- the job note on proof:t names a file/);
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, summary: [{ criterion: "job", score: 9, summary: "Point task:2 is not met, as #9 shows." }] }))).toThrow(/the job summary names a number/);
    evals.submit(e.id, "a1", JSON.stringify(result));
  });

  it("refuses a manifest that is not valid or points at a missing file, and creates nothing", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const create = (manifest: unknown) => () => evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["bugs"] }], createdBy: "me", manifest, manifestDir: repo.dir });
    const v = [{ kind: "command", claim: "Runs", command: "x" }];
    expect(create({ proofs: v, changes: [{}] })).toThrow(/changes\[0\]\.now: is required/);
    expect(create({ changes: [] })).toThrow(/proofs: needs at least one proof/);
    expect(create({ proofs: v, files: [{ path: "nope.pdf" }] })).toThrow(/does not exist: nope.pdf/);
    expect(existsSync(evals.dir) ? evals.list() : []).toEqual([]);
  });
});

describe("prompt without a manifest", () => {
  it("asks for an empty context and keeps only known items when reading the answer", () => {
    const spec = { id: 1, base: "main", head: "f", baseSha: "a".repeat(40), headSha: "b".repeat(40), intent: "", createdAt: "", createdBy: "", criteria: DEFAULT_CRITERIA, agents: [] };
    expect(buildPrompt(spec, { id: "a1", runner: "claude", model: null, criteria: ["bugs"] }, [], [])).toContain("`context`: an empty list");
    const m = validateManifest({ proofs: [{ id: "run", claim: "Runs", command: "x" }], notes: [{ id: "x", text: "t" }] }).manifest!;
    const r = parseResult(
      { summary: [{ criterion: "bugs", score: 9, summary: "" }], parts: [], findings: [], context: [{ item: "note:x", criterion: "bugs", score: 3, note: "false" }, { item: "note:y", criterion: "bugs", score: 1, note: "" }, { item: "proof:run", criterion: "bugs", score: 1, note: "not mine" }] },
      [],
      ["bugs"],
      m,
      DEFAULT_CRITERIA,
    );
    expect(r.context).toEqual([{ item: "note:x", criterion: "bugs", score: 3, note: "false" }]);
  });
});

describe("lr help manifest", () => {
  it("shows an example that is a valid manifest", async () => {
    const { MANIFEST_HELP } = await import("../src/cli/manifest-help.ts");
    const json = MANIFEST_HELP.slice(MANIFEST_HELP.indexOf("\n{") + 1, MANIFEST_HELP.indexOf("\n}\n") + 2);
    expect(validateManifest(JSON.parse(json)).issues).toEqual([]);
  });
});
