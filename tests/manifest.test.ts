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
  task: "Double f.",
  ticket: "ABC-1",
  changes: [{ title: "Multiply instead of shifting", text: "Clearer.", options: ["Multiply", "Shift"], choice: "Multiply" }],
  risks: [{ id: "neg", level: "breaking", title: "Negative input", text: "f(-1) changes sign." }],
  proofs: [
    { id: "t", kind: "test", title: "f doubles", test: { path: "a.test.ts", name: "doubles" }, base: { result: "fail", output: "1 != 2" }, head: { result: "pass" } },
    { kind: "media", title: "Screen", media: "shot" },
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
    expect(m!.changes[0]).toEqual({ id: "c1", title: "Multiply instead of shifting", text: "Clearer.", kind: "changed", files: [], options: ["Multiply", "Shift"], choice: "Multiply" });
    expect(m!.proofs[1]).toMatchObject({ id: "p2", kind: "media", media: "shot" });
    expect(m!.diagrams[0]!.nodes[0]).toMatchObject({ id: "a", label: "a", status: "unchanged", type: "decision", initial: false });
    expect(m!.files[0]).toMatchObject({ id: "f1", title: "spec.txt" });
    expect(contextItems(m!).map((x) => x.item)).toEqual(["proof:t", "proof:p2", "check:tests", "change:c1", "risk:neg", "diagram:flow", "note:n1", "file:f1"]);
  });

  it("says what is wrong, with the path", () => {
    const { manifest, issues } = validateManifest({
      extra: 1,
      proofs: [{ kind: "test", title: "t" }, { kind: "media", title: "t", media: "none" }],
      changes: [{ options: ["a"], choice: "b" }],
      risks: [{ text: "x", level: "huge" }],
      media: [{ title: "m", before: "a.svg" }],
      diagrams: [{ title: "d", nodes: [{ id: "a" }], edges: [{ from: "a", to: "z" }] }],
    });
    expect(manifest).toBeNull();
    expect(issues.map((i) => i.path)).toEqual(["extra", "changes[0].choice", "changes[0].title", "risks[0].level", "media[0].before", "proofs[0].test", "proofs[1].media", "diagrams[0].edges[0].to"]);
    expect(validateManifest([]).issues[0]!.message).toMatch(/JSON object/);
    expect(validateManifest({ task: "x" }).issues).toEqual([{ path: "proofs", message: expect.stringMatching(/^needs at least one proof that shows at a glance/) }]);
    expect(validateManifest({ verification: {}, proofs: [{ title: "a", command: "b" }] }).issues).toEqual([{ path: "verification", message: "is now the proofs list: move it to proofs" }]);
    expect(validateManifest({ components: [], proofs: [{ title: "a", command: "b" }] }).issues.map((i) => i.path)).toEqual(["components"]);
    expect(contextItems(validateManifest(full).manifest!, { criteria: ["bugs"], defs: DEFAULT_CRITERIA }).map((x) => x.item)).toEqual(["risk:neg", "note:n1", "file:f1"]);
    expect(contextItems(validateManifest(full).manifest!, { criteria: ["tests"], defs: DEFAULT_CRITERIA }).map((x) => x.item)).toEqual(["check:tests", "note:n1", "file:f1"]);
  });

  it("reads what the change does, with the choice made, and keeps it short", () => {
    const proofs = [{ title: "a", command: "b" }];
    const { manifest: m } = validateManifest({
      proofs,
      changes: [{ id: "gate", kind: "added", title: "Refuses a bad round", text: "Every point needs a response.", files: ["src/a.ts"], options: ["Refuse", "Warn"], choice: "Refuse" }],
    });
    expect(m!.changes).toEqual([{ id: "gate", kind: "added", title: "Refuses a bad round", text: "Every point needs a response.", files: ["src/a.ts"], options: ["Refuse", "Warn"], choice: "Refuse" }]);
    // The agents read it too, as the owner's claim, and score it.
    expect(renderManifest(m!, "/f")).toContain(
      "### What the owner says the change does, and the choices made\n\n- change:gate (added): Refuses a bad round\n  Every point needs a response.\n  Files: src/a.ts.\n  Options: Refuse | Warn. Chosen: Refuse.",
    );
    const issues = (raw: object) => validateManifest({ proofs, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues({ changes: [{ kind: "moved", title: "x".repeat(81), text: "y".repeat(301) }] })).toEqual([
      "changes[0].title is longer than 80 characters: the page is read at a glance, say it shorter",
      "changes[0].text is longer than 300 characters: the page is read at a glance, say it shorter",
      "changes[0].kind must be one of: added, changed, removed",
    ]);
    expect(issues({ task: "z".repeat(1001) })).toEqual(["task is longer than 1000 characters: the page is read at a glance, say it shorter"]);
    expect(issues({ decisions: [] })).toEqual(["decisions are part of changes now: give the change its text (what and why), options and choice"]);
  });

  it("reads the manifest an older evaluation stored: its decisions become changes", () => {
    const old = { proofs: [], changes: [{ title: "Gate", text: "", kind: "added", files: [] }], decisions: [{ id: "d1", title: "Refuse", text: "Why.", options: ["Refuse", "Warn"], choice: "Refuse" }] } as unknown as Manifest;
    expect(upgradeManifest(old)).toEqual({
      proofs: [],
      changes: [
        { id: "c1", title: "Gate", text: "", kind: "added", files: [], options: [], choice: null },
        { id: "d1", title: "Refuse", text: "Why.", kind: "changed", files: [], options: ["Refuse", "Warn"], choice: "Refuse" },
      ],
    });
    expect(upgradeManifest(undefined)).toBeNull();
  });

  it("lets one response answer the findings that report the same problem, one each", () => {
    const proofs = [{ title: "a", command: "b" }];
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
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["intent"] }, { runner: "claude", criteria: ["approach"] }], createdBy: "me", manifest: full, manifestDir: repo.dir });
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
    expect(call.prompt).toContain("`context`: a score for each of these items of the owner's (proof:t, proof:p2, check:tests, change:c1, note:n1, file:f1)");
    expect(other.prompt).toContain("(change:c1, diagram:flow, note:n1, file:f1)");
    const notes = contextNotes(done);
    expect(notes.get("proof:t")).toEqual([{ agent: "a1", criterion: "intent", score: 6, note: "Checked proof:t." }]);
    expect(notes.get("change:c1")).toEqual([
      { agent: "a1", criterion: "intent", score: 6, note: "Checked change:c1." },
      { agent: "a2", criterion: "approach", score: 6, note: "Checked change:c1." },
    ]);
    expect(notes.has("risk:neg")).toBe(false);
  });

  it("refuses a result that scores an item twice: which score counts must not depend on the order", () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["intent"] }], createdBy: "me", manifest: full, manifestDir: repo.dir });
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["intent"]);
    const twice = [...result.context, { ...result.context[0]!, score: 2 }];
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: twice }))).toThrow(/duplicate intent scores for manifest items proof:t/);
    evals.submit(e.id, "a1", JSON.stringify(result));
  });

  it("refuses a manifest that is not valid or points at a missing file, and creates nothing", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const create = (manifest: unknown) => () => evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["bugs"] }], createdBy: "me", manifest, manifestDir: repo.dir });
    const v = [{ kind: "command", title: "Runs", command: "x" }];
    expect(create({ proofs: v, risks: [{}] })).toThrow(/risks\[0\]\.text: is required/);
    expect(create({ risks: [] })).toThrow(/proofs: needs at least one proof/);
    expect(create({ proofs: v, files: [{ path: "nope.pdf" }] })).toThrow(/does not exist: nope.pdf/);
    expect(existsSync(evals.dir) ? evals.list() : []).toEqual([]);
  });
});

describe("prompt without a manifest", () => {
  it("asks for an empty context and keeps only known items when reading the answer", () => {
    const spec = { id: 1, base: "main", head: "f", baseSha: "a".repeat(40), headSha: "b".repeat(40), intent: "", createdAt: "", createdBy: "", criteria: DEFAULT_CRITERIA, agents: [] };
    expect(buildPrompt(spec, { id: "a1", runner: "claude", model: null, criteria: ["bugs"] }, [], [])).toContain("`context`: an empty list");
    const m = validateManifest({ proofs: [{ id: "run", title: "Runs", command: "x" }], notes: [{ id: "x", text: "t" }] }).manifest!;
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
