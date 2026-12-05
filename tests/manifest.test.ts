import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { contextItems, upgradeManifest, validateManifest } from "../src/core/manifest.ts";
import { buildPrompt, parseResult, renderManifest } from "../src/core/prompt.ts";
import { DEFAULT_CRITERIA, type Manifest } from "../src/core/model.ts";
import { contextNotes } from "../src/core/scores.ts";
import { fakeResult, featureRepo, review, type Repo } from "./helpers.ts";

const full = {
  version: 1,
  request: { text: "Double f, and keep negative numbers negative.", link: "https://tracker.example/ABC-1", media: "shot" },
  deviations: [{ what: "Zero stays zero instead of raising an error", why: "The request did not say; callers pass zero." }],
  verifications: [
    { id: "t", shows: "f doubles", how: "npx vitest run a.test.ts -t doubles", expect: "The test passes; it fails on the base branch", files: ["run.sh"] },
    { shows: "The screen shows the doubled values", how: "npm run dev, open /, screenshot the list", expect: "The list reads 2, 4, 6" },
  ],
  media: [{ id: "shot", title: "Screen", after: "shot.png" }],
  diagrams: [{ id: "flow", title: "Flow", kind: "flow", nodes: [{ id: "a", type: "decision" }, { id: "b" }], edges: [{ from: "a", to: "b", type: "branch", label: "yes" }] }],
  notes: [{ text: "Measured: no change in speed." }],
  files: [{ path: "spec.txt" }],
};

const ONE = { request: { text: "Do it." }, deviations: [], verifications: [{ shows: "It works", how: "npm test", expect: "Every test passes" }] };

describe("validateManifest", () => {
  it("normalises a full manifest: ids and titles filled in, every field present", () => {
    const { manifest: m, issues } = validateManifest(full);
    expect(issues).toEqual([]);
    expect(m!.request).toEqual({ text: "Double f, and keep negative numbers negative.", link: "https://tracker.example/ABC-1", media: "shot" });
    expect(m!.deviations).toEqual([{ id: "d1", what: "Zero stays zero instead of raising an error", why: "The request did not say; callers pass zero.", agreed: null }]);
    expect(m!.verifications[1]).toEqual({ id: "v2", shows: "The screen shows the doubled values", how: "npm run dev, open /, screenshot the list", expect: "The list reads 2, 4, 6", files: [] });
    expect(m!.diagrams[0]!.nodes[0]).toMatchObject({ id: "a", label: "a", status: "unchanged", type: "decision", initial: false });
    expect(m!.files[0]).toMatchObject({ id: "f1", title: "spec.txt" });
    expect(contextItems(m!).map((x) => x.item)).toEqual(["deviation:d1", "coverage:request", "verification:t", "verification:v2", "diagram:flow", "note:n1", "file:f1"]);
    // An empty list of deviations says the change does what was asked.
    expect(validateManifest(ONE).manifest!.deviations).toEqual([]);
  });

  it("says what is wrong, with the path", () => {
    const { manifest, issues } = validateManifest({
      extra: 1,
      request: { text: "Do it.", media: "none" },
      deviations: [{ what: "x" }],
      verifications: [{ shows: "It works", how: "npm test", expect: "Passes", output: "ok" }, { shows: "y" }],
      media: [{ title: "m", before: "a.svg" }],
      diagrams: [{ title: "d", nodes: [{ id: "a" }], edges: [{ from: "a", to: "z" }] }],
    });
    expect(manifest).toBeNull();
    expect(issues.map((i) => i.path)).toEqual([
      "extra",
      "media[0].before",
      "request.media",
      "deviations[0].why",
      "verifications[0].output",
      "verifications[1].how",
      "verifications[1].expect",
      "diagrams[0].edges[0].to",
    ]);
    expect(validateManifest([]).issues[0]!.message).toMatch(/JSON object/);
    expect(validateManifest({ request: { text: "x" }, deviations: [] }).issues).toEqual([{ path: "verifications", message: expect.stringMatching(/^needs at least one verification/) }]);
    // The owner says whether the change does what was asked, even when it does.
    expect(validateManifest({ ...ONE, deviations: undefined }).issues.map((i) => i.path)).toEqual(["deviations"]);
    expect(validateManifest({ deviations: [], verifications: ONE.verifications }).issues.map((i) => `${i.path} ${i.message}`)).toEqual(["request is required: { text, link }, the request the change answers, as it was made"]);
    expect(contextItems(validateManifest(full).manifest!, { criteria: ["bugs"], defs: DEFAULT_CRITERIA }).map((x) => x.item)).toEqual(["note:n1", "file:f1"]);
    expect(contextItems(validateManifest(full).manifest!, { criteria: ["acceptance"], defs: [...DEFAULT_CRITERIA, { id: "acceptance", name: "", question: "", guide: "", judges: ["deviation", "coverage", "verification"] }] }).map((x) => x.item)).toEqual([
      "deviation:d1",
      "coverage:request",
      "verification:t",
      "verification:v2",
    ]);
  });

  it("tells the owner of an older manifest what its fields became", () => {
    const issues = (raw: object) => validateManifest({ ...ONE, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues({ task: { goal: "x" } })).toEqual(["task is now request: { text, link }, the request as it was made (an issue, a ticket, the first prompt), not what the branch does"]);
    expect(issues({ changes: [] })).toEqual(["changes were removed: say where the change departs from the request in deviations, with why"]);
    expect(issues({ proofs: [] })).toEqual(["proofs are now verifications: how to check that the change works, which Acceptance runs"]);
    expect(issues({ checks: [] })).toEqual(["checks are now verifications: give the command in how"]);
    expect(issues({ ticket: "x" })).toEqual(["ticket is now request.link"]);
    // A manifest with a task hears it once, not that the request is missing too.
    expect(validateManifest({ task: { goal: "x" }, deviations: [], verifications: ONE.verifications }).issues.map((i) => i.path)).toEqual(["task"]);
  });

  it("keeps it short, and shows the agents the request, the deviations and the verifications", () => {
    const issues = (raw: object) => validateManifest({ ...ONE, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues({ deviations: [{ what: "x".repeat(101), why: "y".repeat(161) }] })).toEqual([
      "deviations[0].what is longer than 100 characters: the page is read at a glance, say it shorter",
      "deviations[0].why is longer than 160 characters: the page is read at a glance, say it shorter",
    ]);
    expect(issues({ request: { text: "x".repeat(401) } })).toEqual(["request.text is longer than 400 characters"]);
    // The request is quoted as it was asked: an issue number or a file name is kept.
    expect(issues({ request: { text: "Fix #42 in src/cache.ts, see P1." } })).toEqual([]);
    expect(issues({ verifications: [{ shows: "It works", how: "x".repeat(601), expect: "Passes" }] })).toEqual(["verifications[0].how is longer than 600 characters"]);
    const m = validateManifest(full).manifest!;
    const text = renderManifest(m, "/f");
    expect(text).toContain("### The request\n\nDouble f, and keep negative numbers negative.\n\nWhere it was made: https://tracker.example/ABC-1");
    expect(text).toContain("- deviation:d1: Zero stays zero instead of raising an error\n  Why: The request did not say; callers pass zero.");
    expect(text).toContain("- verification:t: f doubles\n  How:\n  npx vitest run a.test.ts -t doubles\n  Expect: The test passes; it fails on the base branch");
    expect(renderManifest(validateManifest(ONE).manifest!, "/f")).toContain("Nowhere, the owner says: it does what the request asks.");
  });

  it("refuses a sentence a user who has not seen the code cannot follow", () => {
    const issues = (what: string) => validateManifest({ ...ONE, deviations: [{ what, why: "Asked." }] }).issues.map((i) => i.message.split(".")[0]);
    expect(issues("Short text: limits, rules")).toEqual(["is a heading followed by a list: write one sentence that says what the reader sees"]);
    expect(issues("Fixes the page of #9")).toEqual(["names a number, such as #12, that the reader cannot open: say what it is"]);
    expect(issues("Answers 9.a1.2 on P64")).toEqual(["names a finding, a part or an item by its id: say what it is"]);
    expect(issues("Covers verification:t and deviation:d1")).toEqual(["names a finding, a part or an item by its id: say what it is"]);
    expect(issues("Rewrites web/what.ts")).toEqual(["names a file: say what the reader sees, and list the files in files"]);
    expect(issues("Moves main.ts")).toEqual(["names a file: say what the reader sees, and list the files in files"]);
    // Backticks hold a command or a field as it is; before/after and Node.js are words.
    expect(issues("`lr show --json` gives `a: b` with before/after images, as Node.js does")).toEqual([]);
    // The steps and what to expect may name files: they are read to run the verification.
    expect(validateManifest({ ...ONE, verifications: [{ shows: "It works", how: "npx vitest run tests/a.test.ts", expect: "The test in tests/a.test.ts passes" }] }).issues).toEqual([]);
  });

  it("reads the manifest an older evaluation stored: its task as the request, its proofs as verifications", () => {
    const old = {
      task: { goal: "Double f.", points: ["Fast"], media: "m" },
      ticket: "ABC-1",
      proofs: [
        { id: "p1", kind: "command", title: "Runs", command: "x", output: "" },
        { id: "p2", kind: "test", claim: "Passes", look: "Green", test: { path: "a.test.ts", name: "doubles" } },
      ],
      changes: [{ title: "Gate", text: "", kind: "added", files: [] }],
      media: [{ id: "m", title: "", caption: "", before: null, after: "1-a.png" }],
    } as unknown as Manifest;
    expect(upgradeManifest(old)).toEqual({
      version: 1,
      request: { text: "Double f.\n- Fast", link: "ABC-1", media: "m" },
      deviations: [],
      verifications: [
        { id: "p1", shows: "Runs", how: "x", expect: "", files: [] },
        { id: "p2", shows: "Passes", how: "a.test.ts › doubles", expect: "Green", files: [] },
      ],
      media: [{ id: "m", title: "", caption: "", before: null, after: "1-a.png" }],
      diagrams: [],
      notes: [],
      files: [],
      responses: [],
      declined: [],
      accepted: [],
      language: "English",
    });
    expect(upgradeManifest({ task: "Double f." } as unknown as Manifest)!.request.text).toBe("Double f.");
    expect(upgradeManifest(validateManifest(full).manifest)).toEqual(validateManifest(full).manifest);
    expect(upgradeManifest(undefined)).toBeNull();
  });

  it("lets one response answer the findings that report the same problem, one each", () => {
    const { manifest } = validateManifest({ ...ONE, responses: [{ finding: ["1.a1.2", "1.a3.1"], status: "fixed", text: "Same problem." }, { finding: "1.a2.1", status: "disputed", text: "No." }] });
    expect(manifest!.responses).toEqual([
      { finding: "1.a1.2", status: "fixed", text: "Same problem." },
      { finding: "1.a3.1", status: "fixed", text: "Same problem." },
      { finding: "1.a2.1", status: "disputed", text: "No." },
    ]);
    const issues = (responses: unknown) => validateManifest({ ...ONE, responses }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues([{ finding: ["1.a1.1", "1.a1.2"], status: "fixed", text: "x" }, { finding: "1.a1.2", status: "fixed", text: "y" }])).toEqual(['responses[1].finding "1.a1.2" is answered twice']);
    expect(issues([{ finding: [], status: "fixed", text: "x" }, { finding: ["1.a1.1", "x"], status: "fixed", text: "x" }])).toEqual([
      "responses[0].finding must be a finding id, such as 4.a2.3, an Acceptance item, such as coverage:request, or a list of them",
      "responses[1].finding must be a finding id, such as 4.a2.3, an Acceptance item, such as coverage:request, or a list of them",
    ]);
    // An Acceptance item is a point too; other_fix says the problem holds but the proposed fix does not.
    expect(validateManifest({ ...ONE, responses: [{ finding: "coverage:request", status: "other_fix", text: "A test shows it." }], declined: ["C1"], accepted: ["C2"] }).issues).toEqual([]);
    expect(issues([{ finding: "note:n1", status: "fixed", text: "x" }])).toHaveLength(1);
    expect(validateManifest({ ...ONE, declined: ["C1"], accepted: ["C1"] }).issues.map((i) => i.message)).toEqual(["C1 is both declined and accepted"]);
  });
});

describe("an evaluation with a manifest", () => {
  let repo: Repo;
  afterEach(() => repo?.cleanup());

  it("copies its files, takes the request as intent, shows it to the agents and keeps their scores of its items", async () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    repo.write("run.sh", "echo run");
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }, { runner: "claude", criteria: ["approach"] }], createdBy: "me", manifest: full, manifestDir: repo.dir });
    expect(e.intent).toBe("Double f, and keep negative numbers negative. (https://tracker.example/ABC-1)");
    expect(e.manifest!.media[0]!.after).toBe("shot.png");
    expect(e.manifest!.files[0]!.path).toBe("spec.txt");
    // A verification's own files are stored too, and given to Acceptance with the verification.
    expect(e.manifest!.verifications[0]!.files).toEqual(["run.sh"]);
    expect(readFileSync(evals.file(e.id, "spec.txt"), "utf8")).toBe("The spec.");
    expect(() => evals.file(e.id, "../spec.json")).toThrow(/not found/);

    const { prompts, checkouts } = review(evals, e.id);
    const done = evals.get(e.id);
    const acceptance = prompts[0]!;
    const other = prompts[1]!;
    expect(checkouts[0]).not.toBe(checkouts[1]);
    expect(acceptance).toContain(join(evals.filesDir(e.id), "shot.png"));
    expect(acceptance).toContain("## What the owner provides besides the code");
    expect(acceptance).toContain("## How to run the verifications");
    expect(acceptance).toContain("Running the owner's verifications is your job");
    expect(other).not.toContain("Running the owner's verifications is your job");
    expect(other).toContain("You may run the branch's code in your checkout");
    for (const p of [acceptance, other]) expect(p).toContain("change nothing outside your checkout, and do not commit or push.");
    expect(acceptance).toContain("node a \"a\" [unchanged, decision]");
    expect(acceptance).toContain(join(evals.filesDir(e.id), "spec.txt"));
    expect(acceptance).toContain(`Its files (where How names the path on the left, use the copy on the right):\n  - run.sh → ${join(evals.filesDir(e.id), "run.sh")}`);
    expect(acceptance).toContain("`context`: a score for each item of the owner's below");
    expect(acceptance).toContain("- `runs`: one entry per verification (t, v2):");
    for (const item of ["diagram:flow", "note:n1", "file:f1"]) expect(other).toContain(` → ${item}\n`);
    expect(other).toContain("- `runs`, `requirements` and `unconfirmed`: empty lists.");
    const notes = contextNotes(done);
    expect(notes.get("verification:t")).toEqual([{ agent: "a1", criterion: "acceptance", score: 6, note: "Checked verification t." }]);
    expect(notes.get("coverage:request")).toEqual([{ agent: "a1", criterion: "acceptance", score: 6, note: "Checked coverage request." }]);
    expect(notes.get("diagram:flow")).toEqual([{ agent: "a2", criterion: "approach", score: 6, note: "Checked diagram flow." }]);
    expect(done.agents[0]!.result!.runs).toEqual([
      { verification: "t", result: "pass", output: "Ran t.", media: [] },
      { verification: "v2", result: "pass", output: "Ran v2.", media: [] },
    ]);
    expect(done.agents[1]!.result!.runs).toEqual([]);
  });

  it("keeps the names of the files it copies, numbers only a name already taken, and tells Acceptance which copy each given path is", () => {
    repo = featureRepo();
    repo.write("checks/check-prepare.mjs", "one");
    repo.write("other/check-prepare.mjs", "two");
    repo.write("more/Check-Prepare.mjs", "three");
    const evals = new Evals(repo.dir);
    const manifest = {
      ...ONE,
      verifications: [{ shows: "It prepares", how: "node checks/check-prepare.mjs && node other/check-prepare.mjs", expect: "Both print ok", files: ["checks/check-prepare.mjs", "other/check-prepare.mjs", "more/Check-Prepare.mjs"] }],
    };
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }], createdBy: "me", manifest, manifestDir: repo.dir });
    const v = e.manifest!.verifications[0]!;
    expect(v.files).toEqual(["check-prepare.mjs", "check-prepare-2.mjs", "Check-Prepare-3.mjs"]);
    expect(v.givenPaths).toEqual(["checks/check-prepare.mjs", "other/check-prepare.mjs", "more/Check-Prepare.mjs"]);
    expect(readFileSync(evals.file(e.id, "check-prepare-2.mjs"), "utf8")).toBe("two");
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const prompt = readFileSync(r!.prompt, "utf8");
    expect(prompt).toContain(`  - checks/check-prepare.mjs → ${join(evals.filesDir(e.id), "check-prepare.mjs")}`);
    expect(prompt).toContain(`  - other/check-prepare.mjs → ${join(evals.filesDir(e.id), "check-prepare-2.mjs")}`);
  });

  it("takes the screenshots Acceptance took in its checkout, and only those", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir });
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
    const run = (media: string[], extra: object = {}) => JSON.stringify({ ...result, runs: [{ verification: "v1", result: "pass", output: "", media, ...extra }] });
    mkdirSync(join(r!.checkout, ".lr-runs"));
    writeFileSync(join(r!.checkout, ".lr-runs", "list.png"), "png");
    writeFileSync(join(repo.dir, "outside.png"), "png");
    // Each verification gets one run, with something to show.
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, runs: [] }))).toThrow(/no run for the verifications v1/);
    expect(() => evals.submit(e.id, "a1", run([]))).toThrow(/the run of v1 shows nothing: give its output, a screenshot, or why it was not run/);
    expect(() => evals.submit(e.id, "a1", run([".lr-runs/list.txt"]))).toThrow(/media that is no image or video/);
    expect(() => evals.submit(e.id, "a1", run([".lr-runs/none.png"]))).toThrow(/gives a file that does not exist/);
    expect(() => evals.submit(e.id, "a1", run([join(repo.dir, "outside.png")]))).toThrow(/gives a file outside your checkout/);
    // A screenshot carried from the previous round keeps its name: the new one takes the next free number.
    const carried = join(evals.filesDir(e.id), "a1-run-1-list.png");
    mkdirSync(dirname(carried), { recursive: true });
    writeFileSync(carried, "carried");
    const done = evals.submit(e.id, "a1", run([".lr-runs/list.png"]));
    const stored = done.agents[0]!.result!.runs![0]!.media;
    expect(stored).toEqual(["a1-run-2-list.png"]);
    expect(readFileSync(evals.file(e.id, stored[0]!), "utf8")).toBe("png");
    expect(readFileSync(carried, "utf8")).toBe("carried");
  });

  it.each([
    [String.raw`PS C:\Users\me\new> npm test\n3 passed`, "PS C:\\Users\\me\\new> npm test\n3 passed"],
    // Only valid escapes: JSON alone would read a carriage return and a tab.
    [String.raw`cd D:\repo\tests`, "cd D:\\repo\\tests"],
    // A space in the path: `\n` after it is still a folder name.
    [String.raw`C:\Program Files\nodejs\node.exe`, "C:\\Program Files\\nodejs\\node.exe"],
  ])("takes a run whose output holds a Windows path with its backslashes not escaped: %s", (written, read) => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir });
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
    const text = JSON.stringify({ ...result, runs: [{ verification: "v1", result: "pass", output: "@OUTPUT@", media: [] }] }, null, 2);
    const done = evals.submit(e.id, "a1", text.replace('"@OUTPUT@"', `"${written}"`));
    expect(done.agents[0]!.result!.runs![0]!.output).toBe(read);
  });

  it("says on which line the result's JSON breaks", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir });
    evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    expect(() => evals.submit(e.id, "a1", '{\n  "summary": [],\n  "parts": [1 2]\n}')).toThrow(/not valid: The JSON breaks at line 3, column 15: expected ',' or '\]'/);
  });

  it("refuses a result that scores an item twice, leaves a low score unexplained, or writes what the page reader cannot follow", () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    repo.write("run.sh", "echo run");
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }], createdBy: "me", manifest: full, manifestDir: repo.dir });
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
    const twice = [...result.context, { ...result.context[0]!, score: 2 }];
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: twice }))).toThrow(/duplicate acceptance scores for manifest items deviation:d1/);
    // A score below 10 says what keeps it from 10.
    const mute = result.context.map((c) => ({ ...c, note: "" }));
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: mute }))).toThrow(/acceptance scores below 10 without a note saying what keeps them from 10, for manifest items deviation:d1, coverage:request/);
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, summary: [{ criterion: "acceptance", score: 9, summary: "" }] }))).toThrow(/the acceptance summary scores below 10 and does not say what keeps it from 10/);
    // What the page shows the user is short and plain, as the owner's sentences are.
    const unclear = result.context.map((c, i) => ({ ...c, note: i ? "Shown in web/what.ts." : "x".repeat(300) }));
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: unclear }))).toThrow(/the acceptance note on deviation:d1 is longer than 240 characters\n- the acceptance note on coverage:request names a file/);
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, summary: [{ criterion: "acceptance", score: 9, summary: "Point two is not met, as #9 shows." }] }))).toThrow(/the acceptance summary names a number/);
    evals.submit(e.id, "a1", JSON.stringify(result));
  });

  it("refuses a manifest that is not valid or points at a missing file, and creates nothing", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const create = (manifest: unknown) => () => evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["bugs"] }], createdBy: "me", manifest, manifestDir: repo.dir });
    expect(create({ ...ONE, deviations: [{}] })).toThrow(/deviations\[0\]\.what: is required/);
    expect(create({ ...ONE, verifications: [] })).toThrow(/verifications: needs at least one verification/);
    expect(create({ ...ONE, files: [{ path: "nope.pdf" }] })).toThrow(/does not exist: nope.pdf/);
    expect(existsSync(evals.dir) ? evals.list() : []).toEqual([]);
  });
});

describe("prompt without a manifest", () => {
  it("asks for an empty context and keeps only known items when reading the answer", () => {
    const spec = { id: 1, base: "main", head: "f", baseSha: "a".repeat(40), headSha: "b".repeat(40), intent: "", createdAt: "", createdBy: "", criteria: DEFAULT_CRITERIA, agents: [] };
    expect(buildPrompt(spec, { id: "a1", runner: "claude", model: null, criteria: ["bugs"] }, [], [])).toContain("`context`: an empty list");
    const m = validateManifest({ ...ONE, notes: [{ id: "x", text: "t" }] }).manifest!;
    const r = parseResult(
      {
        summary: [{ criterion: "bugs", score: 9, summary: "" }],
        parts: [],
        findings: [],
        context: [{ item: "note:x", criterion: "bugs", score: 3, note: "false" }, { item: "note:y", criterion: "bugs", score: 1, note: "" }, { item: "verification:v1", criterion: "bugs", score: 1, note: "not mine" }],
        runs: [{ verification: "v1", result: "pass", output: "Not mine to run.", media: [] }],
      },
      [],
      ["bugs"],
      m,
      DEFAULT_CRITERIA,
    );
    expect(r.context).toEqual([{ item: "note:x", criterion: "bugs", score: 3, note: "false" }]);
    // Only Acceptance runs the verifications.
    expect(r.runs).toEqual([]);
  });
});

describe("lr help manifest", () => {
  it("shows an example that is a valid manifest", async () => {
    const { MANIFEST_HELP } = await import("../src/cli/manifest-help.ts");
    const json = MANIFEST_HELP.slice(MANIFEST_HELP.indexOf("\n{") + 1, MANIFEST_HELP.indexOf("\n}\n") + 2);
    expect(validateManifest(JSON.parse(json)).issues).toEqual([]);
  });
});
