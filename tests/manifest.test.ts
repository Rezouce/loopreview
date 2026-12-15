import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals, STORED_NAME } from "../src/core/evals.ts";
import { itemDefinition, validateManifest, verifyItems } from "../src/core/manifest.ts";
import { validateResponses } from "../src/core/responses.ts";
import { buildPrompt, parseResult, renderManifest } from "../src/core/prompt.ts";
import { DEFAULT_CRITERIA, scriptShownName, storedScriptName } from "../src/core/model.ts";
import { contextNotes, proofOf } from "../src/core/scores.ts";
import { fakeResult, featureRepo, NO_CODE, review, type Repo } from "./helpers.ts";

const full = {
  version: 1,
  intent: {
    request: "Double f, and keep negative numbers negative.",
    link: "https://tracker.example/ABC-1",
    media: "shot",
    why: "Callers need twice the value.",
    context: "f runs a million times a day.",
  },
  acceptance_criteria: [{ id: "double", what: "f doubles its input" }, { id: "c2", what: "The screen shows the doubled values" }],
  invariants: [{ id: "i1", what: "A negative number stays negative", why: "Callers test the sign." }],
  assumptions: [{ what: "Callers never pass a string", source: "Every caller is typed" }, { id: "fast", what: "Users run f on small inputs" }],
  decisions: [
    { what: "Zero stays zero instead of raising an error", why: "The request did not say; callers pass zero." },
    { id: "order", what: "The list is sorted by value", why: "Product asked for it.", departs: true },
  ],
  evidence: [
    { id: "t", proves: ["double", "i1"], how: "npx vitest run a.test.ts -t doubles", expect: "The test passes; it fails on the base branch", shows: "What the test prints", files: ["run.sh"] },
    { proves: ["c2"], how: "npm run dev, open /, screenshot the list", expect: "The list reads 2, 4, 6", shows: "A screenshot of the list" },
  ],
  media: [{ id: "shot", title: "Screen", after: "shot.png" }],
  diagrams: [{ id: "flow", title: "Flow", kind: "flow", nodes: [{ id: "a", type: "decision" }, { id: "b" }], edges: [{ from: "a", to: "b", type: "branch", label: "yes" }] }],
  files: [{ path: "spec.txt" }],
};

const ONE = {
  intent: { request: "Do it.", why: "It is needed." },
  acceptance_criteria: [{ id: "c1", what: "It works" }],
  invariants: [],
  assumptions: [],
  decisions: [],
  evidence: [{ proves: ["c1"], how: "npm test", expect: "Every test passes", shows: "The test report" }],
};

describe("itemDefinition", () => {
  it("changes with a criterion's evidence, what it proves and the files it was given, not with where lr stored them", () => {
    const m = validateManifest(full).manifest!;
    const def = (x: typeof m) => itemDefinition(x, "acceptance_criterion:double");
    const ev = (patch: object) => ({ ...m, evidence: m.evidence.map((x) => (x.id === "t" ? { ...x, ...patch } : x)) });
    expect(def(ev({ how: "npx vitest run b.test.ts" }))).not.toBe(def(m));
    expect(def(ev({ proves: ["double"] }))).not.toBe(def(m));
    expect(def(ev({ files: ["run2.sh"] }))).not.toBe(def(m));
    expect(itemDefinition(ev({ proves: ["double"] }), "evidence:t")).not.toBe(itemDefinition(m, "evidence:t"));
    // The stored copy of a file has another name; the path the owner gave is the same.
    const stored = ev({ files: ["files/run-1.sh"], givenPaths: ["run.sh"] });
    expect(def(stored)).toBe(def(m));
  });

  it("changes with an assumption's words or its source: an assumption the user accepted unproved is judged again once rewritten", () => {
    const m = validateManifest(full).manifest!;
    const def = (x: typeof m) => itemDefinition(x, "assumption:fast");
    const rewrite = (patch: object) => ({ ...m, assumptions: m.assumptions.map((x) => (x.id === "fast" ? { ...x, ...patch } : x)) });
    expect(def(m)).toBe(def(rewrite({})));
    expect(def(rewrite({ what: "Users run f on large inputs" }))).not.toBe(def(m));
    expect(def(rewrite({ source: "The logs" }))).not.toBe(def(m));
  });
});

describe("validateManifest", () => {
  it("normalises a full manifest: ids filled in, every field present", () => {
    const { manifest: m, issues } = validateManifest(full);
    expect(issues).toEqual([]);
    expect(m!.intent).toEqual({ request: "Double f, and keep negative numbers negative.", link: "https://tracker.example/ABC-1", media: "shot", why: "Callers need twice the value.", context: "f runs a million times a day." });
    expect(m!.acceptance_criteria).toEqual([{ id: "double", what: "f doubles its input" }, { id: "c2", what: "The screen shows the doubled values" }]);
    expect(m!.invariants).toEqual([{ id: "i1", what: "A negative number stays negative", why: "Callers test the sign." }]);
    // An assumption gets an id like the other items; its source is quoted as the owner gave it.
    expect(m!.assumptions).toEqual([
      { id: "a1", what: "Callers never pass a string", source: "Every caller is typed" },
      { id: "fast", what: "Users run f on small inputs", source: null },
    ]);
    expect(m!.decisions).toEqual([
      { id: "d1", what: "Zero stays zero instead of raising an error", why: "The request did not say; callers pass zero.", agreed: null, departs: false },
      { id: "order", what: "The list is sorted by value", why: "Product asked for it.", agreed: null, departs: true },
    ]);
    expect(m!.evidence[1]).toEqual({ id: "e2", proves: ["c2"], how: "npm run dev, open /, screenshot the list", expect: "The list reads 2, 4, 6", shows: "A screenshot of the list", files: [] });
    expect(m!.diagrams[0]!.nodes[0]).toMatchObject({ id: "a", label: "a", status: "unchanged", type: "decision", initial: false });
    expect(m!.files[0]).toMatchObject({ id: "f1", title: "spec.txt" });
    // Verify checks every item but the diagrams and the files, which the agents read as context.
    expect(verifyItems(m!).map((x) => x.item)).toEqual([
      "assumption:a1",
      "assumption:fast",
      "decision:d1",
      "decision:order",
      "coverage:intent",
      "acceptance_criterion:double",
      "acceptance_criterion:c2",
      "invariant:i1",
      "proof:double",
      "proof:c2",
      "evidence:t",
      "evidence:e2",
    ]);
    // Empty lists of invariants, assumptions and decisions say nothing must keep working, the change rests on nothing unproved and does what was asked, as asked.
    const one = validateManifest(ONE).manifest!;
    expect([one.invariants, one.assumptions, one.decisions, one.intent.context, one.intent.link]).toEqual([[], [], [], "", null]);
  });

  it("says what is wrong, with the path", () => {
    const { manifest, issues } = validateManifest({
      extra: 1,
      intent: { request: "Do it.", media: "none", why: "It is needed.", other: 2 },
      acceptance_criteria: [{ id: "c1", what: "It works" }],
      invariants: [{ id: "c1", what: "It stays fast" }],
      assumptions: [{ source: "x" }],
      decisions: [{ what: "x", departs: "yes" }],
      evidence: [{ proves: ["c1", "zz"], how: "npm test", expect: "Passes", output: "ok" }, { proves: [] }],
      media: [{ title: "m", before: "a.svg" }],
      diagrams: [{ title: "d", nodes: [{ id: "a" }], edges: [{ from: "a", to: "z" }] }],
    });
    expect(manifest).toBeNull();
    expect(issues.map((i) => i.path)).toEqual([
      "extra",
      "media[0].before",
      "intent.other",
      "intent.media",
      "invariants[0].id",
      "assumptions[0].what",
      "decisions[0].why",
      "decisions[0].departs",
      "evidence[0].output",
      "evidence[0].proves",
      "evidence[1].proves",
      "evidence[1].how",
      "evidence[1].expect",
      "acceptance_criteria[0]",
      "diagrams[0].edges[0].to",
    ]);
    expect(validateManifest([]).issues[0]!.message).toMatch(/JSON object/);
    const refusals = (raw: object) => validateManifest({ ...ONE, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(refusals({ acceptance_criteria: [], evidence: [] })).toEqual(["acceptance_criteria needs at least one acceptance criterion: one checkable thing the user sees or can do once the change is done"]);
    // The owner says what must keep working, what the change takes for true and which choices shaped it, even when nothing.
    // A misspelled field of an assumption is refused, not dropped.
    expect(refusals({ assumptions: [{ what: "Readers know the file", sorce: "The ticket" }] }).map((x) => x.split(" (")[0])).toEqual(["assumptions[0].sorce unknown field"]);
    expect(refusals({ invariants: undefined, assumptions: undefined, decisions: undefined }).map((x) => x.split(" ")[0])).toEqual(["invariants", "assumptions", "decisions"]);
    expect(refusals({ invariants: null, decisions: null }).map((x) => x.split(" ")[0])).toEqual(["invariants", "decisions"]);
    // A misspelt field is refused, not dropped: a decision that meant to depart would lose its check.
    expect(refusals({ decisions: [{ what: "It rounds down", why: "Asked.", depart: true }] })).toEqual(["decisions[0].depart unknown field (known: id, what, why, agreed, departs)"]);
    expect(refusals({ evidence: [{ ...ONE.evidence[0], show: "It works" }] })).toEqual(["evidence[0].show unknown field (known: id, proves, how, expect, shows, files)"]);
    expect(refusals({ acceptance_criteria: [{ id: "c1", what: "It works", why: "x" }], invariants: [{ id: "i1", what: "It stays fast", note: "x" }], evidence: [{ ...ONE.evidence[0], proves: ["c1", "i1"] }] }).map((x) => x.split(" (")[0])).toEqual([
      "acceptance_criteria[0].why unknown field",
      "invariants[0].note unknown field",
    ]);
    expect(refusals({ intent: undefined })).toEqual(["intent is required: { request, why }, the request the change answers, as it was made, and the problem it solves"]);
    expect(refusals({ intent: { request: "Do it." } })).toEqual(["intent.why is required"]);
    expect(refusals({ intent: "Do it." })).toEqual(["intent must be { request, link, media, why, context }"]);
    // Older fields are unknown, like any other, and no message names what they became.
    expect(refusals({ request: { text: "x" }, deviations: [], verifications: [], notes: [] }).map((x) => x.split(" (known")[0])).toEqual([
      "request unknown field",
      "deviations unknown field",
      "verifications unknown field",
      "notes unknown field",
    ]);
  });

  it("asks an id of every criterion and invariant, refuses one a criterion has, and names each proved item once", () => {
    const refusals = (raw: object) => validateManifest({ ...ONE, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    // Evidence names them: an id given by default would name another item once one is added before it.
    expect(refusals({ acceptance_criteria: [{ what: "It works" }], invariants: [{ what: "It stays fast" }], evidence: [{ proves: ["c1", "i1"], how: "npm test", expect: "Every test passes", shows: "The test report" }] })).toEqual([
      "acceptance_criteria[0].id is required: evidence names it in proves",
      "invariants[0].id is required: evidence names it in proves",
    ]);
    expect(refusals({ acceptance_criteria: [{ id: " ", what: "It works" }], invariants: [{ id: "", what: "It stays fast" }], evidence: [{ proves: ["c1", "i1"], how: "npm test", expect: "Every test passes", shows: "The test report" }] })).toEqual([
      "acceptance_criteria[0].id is required: evidence names it in proves",
      "invariants[0].id is required: evidence names it in proves",
    ]);
    expect(refusals({ invariants: [{ id: "c1", what: "It stays fast" }] })).toEqual(['invariants[0].id "c1" is also an acceptance criterion\'s id: evidence names them in proves']);
    const { manifest, issues } = validateManifest({ ...ONE, invariants: [{ id: "i1", what: "It stays fast" }], evidence: [{ proves: ["i1", "c1", "i1"], how: "npm test", expect: "Every test passes", shows: "The test report" }] });
    expect(issues).toEqual([]);
    expect(manifest!.evidence[0]!.proves).toEqual(["i1", "c1"]);
    // The other lists give an item without id one, skipping the ids written further down the list.
    const others = validateManifest({
      ...ONE,
      decisions: [{ what: "It rounds down", why: "Asked." }, { id: "d1", what: "It stays one line", why: "Short." }],
      evidence: [{ proves: ["c1"], how: "npm test", expect: "Every test passes", shows: "The test report" }, { id: "e1", proves: ["c1"], how: "npm run e2e", expect: "The page shows it" }],
      media: [{ after: "a.png" }, { id: "m1", after: "b.png" }],
      diagrams: [{ title: "Flow", nodes: [{ id: "a" }] }, { id: "g1", title: "Data", nodes: [{ id: "b" }] }],
      files: [{ path: "spec.pdf" }, { id: "f1", path: "log.txt" }],
    }).manifest!;
    expect([others.decisions, others.evidence, others.media, others.diagrams, others.files].map((l) => l.map((x) => x.id))).toEqual([
      ["d2", "d1"],
      ["e2", "e1"],
      ["m2", "m1"],
      ["g2", "g1"],
      ["f2", "f1"],
    ]);
  });

  it("holds a criterion by its evidence: failed once one failed, passed once one passed, else not run, else waiting", () => {
    const m = validateManifest({
      ...ONE,
      evidence: [
        { id: "a", proves: ["c1"], how: "npm test", expect: "Every test passes", shows: "The test report" },
        { id: "b", proves: ["c1"], how: "npm run e2e", expect: "The page shows it" },
      ],
    }).manifest!;
    const runs = (a?: "pass" | "fail" | "not_run", b?: "pass" | "fail" | "not_run") =>
      new Map(Object.entries({ a, b }).flatMap(([id, result]) => (result ? [[id, { result }] as const] : [])));
    expect([runs("pass", "fail"), runs("pass", "not_run"), runs("not_run"), runs()].map((r) => proofOf(m, "c1", r))).toEqual(["fail", "pass", "not_run", "waiting"]);
  });

  it("refuses an acceptance criterion or an invariant that no evidence proves", () => {
    const issues = (raw: object) => validateManifest({ ...ONE, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues({ acceptance_criteria: [{ id: "c1", what: "It works" }, { id: "c2", what: "It is fast" }] })).toEqual(['acceptance_criteria[1] "c2" is proved by no evidence: add evidence whose proves names it']);
    expect(issues({ invariants: [{ id: "i1", what: "It still starts" }] })).toEqual(['invariants[0] "i1" is proved by no evidence: add evidence whose proves names it, an existing test will do']);
    expect(issues({ invariants: [{ id: "i1", what: "It still starts" }], evidence: [{ proves: ["c1", "i1"], how: "npm test", expect: "Every test passes", shows: "The test report" }] })).toEqual([]);
  });

  it("keeps it short, and shows the agents the intent, the criteria, the invariants, the assumptions, the decisions and the evidence", () => {
    const issues = (raw: object) => validateManifest({ ...ONE, ...raw }).issues.map((i) => `${i.path} ${i.message}`);
    expect(issues({ decisions: [{ what: "x".repeat(101), why: "y".repeat(161) }] })).toEqual([
      "decisions[0].what is longer than 100 characters: the page is read at a glance, say it shorter",
      "decisions[0].why is longer than 160 characters: the page is read at a glance, say it shorter",
    ]);
    expect(issues({ intent: { request: "x".repeat(401), why: "It is needed.", context: "c".repeat(1001) } })).toEqual([
      "intent.request is longer than 400 characters",
      "intent.context is longer than 1000 characters",
    ]);
    // The request is quoted as it was asked: an issue number or a file name is kept.
    expect(issues({ intent: { request: "Fix #42 in src/cache.ts, see P1.", why: "It is needed." } })).toEqual([]);
    expect(issues({ evidence: [{ proves: ["c1"], how: "x".repeat(601), expect: "Passes", shows: "The test report" }] })).toEqual(["evidence[0].how is longer than 600 characters"]);
    const m = validateManifest(full).manifest!;
    const text = renderManifest(m, "/f");
    expect(text).toContain(
      "### Intent: why the change exists\n\nThe request, as it was made:\n  Double f, and keep negative numbers negative.\n\nWhere it was made: https://tracker.example/ABC-1",
    );
    expect(text).toContain("The problem it solves: Callers need twice the value.\n\nContext that cannot be checked in the branch:\n  f runs a million times a day.");
    expect(text).toContain("- acceptance_criterion:double: f doubles its input\n- acceptance_criterion:c2: The screen shows the doubled values");
    expect(text).toContain("- invariant:i1: A negative number stays negative\n  Why: Callers test the sign.");
    expect(text).toContain("### Assumptions: what the owner takes for true about the users or the domain\n\n- assumption:a1: Callers never pass a string\n  What backs it, the owner says: Every caller is typed\n- assumption:fast: Users run f on small inputs\n");
    expect(text).toContain("- decision:d1: Zero stays zero instead of raising an error\n  Why: The request did not say; callers pass zero.");
    expect(text).toContain("- decision:order (departs from the intent): The list is sorted by value");
    expect(text).toContain("- evidence:t, proves double, i1\n  How:\n  npx vitest run a.test.ts -t doubles\n  Expect: The test passes; it fails on the base branch");
    const one = renderManifest(validateManifest(ONE).manifest!, "/f");
    expect(one).toContain("### Invariants: what the change must not break\n\nNone, the owner says.");
    expect(one).toContain("### Assumptions: what the owner takes for true about the users or the domain\n\nNone, the owner says.");
    expect(one).toContain("None, the owner says: the change does what the request asks, as it asks it.");
  });

  it("refuses a sentence a user who has not seen the code cannot follow", () => {
    const issues = (what: string) => validateManifest({ ...ONE, decisions: [{ what, why: "Asked." }] }).issues.map((i) => i.message.split(".")[0]);
    expect(issues("Short text: limits, rules")).toEqual(["is a heading followed by a list: write one sentence that says what the reader sees"]);
    expect(issues("Fixes the page of #9")).toEqual(["names a number, such as #12, that the reader cannot open: say what it is"]);
    expect(issues("Answers 9.a1.2")).toEqual(["names a finding or an item by its id: say what it is"]);
    expect(issues("Covers evidence:t and decision:d1")).toEqual(["names a finding or an item by its id: say what it is"]);
    expect(issues("Meets acceptance_criterion:c1 and invariant:i1")).toEqual(["names a finding or an item by its id: say what it is"]);
    expect(issues("Rewrites web/what.ts")).toEqual(["names a file: say what the reader sees, and list the files in files"]);
    expect(issues("Moves main.ts")).toEqual(["names a file: say what the reader sees, and list the files in files"]);
    // Backticks hold a command or a field as it is; before/after and Node.js are words.
    expect(issues("`lr show --json` gives `a: b` with before/after images, as Node.js does")).toEqual([]);
    // The steps and what to expect may name files: they are read to run the evidence.
    expect(validateManifest({ ...ONE, evidence: [{ proves: ["c1"], how: "npx vitest run tests/a.test.ts", expect: "The test in tests/a.test.ts passes", shows: "The test report" }] }).issues).toEqual([]);
    // The criteria, the invariants and the intent's why are read by the same user.
    expect(validateManifest({ ...ONE, acceptance_criteria: [{ id: "c1", what: "Fixes #9" }] }).issues.map((i) => i.path)).toEqual(["acceptance_criteria[0].what"]);
    expect(validateManifest({ ...ONE, acceptance_criteria: [{ id: "c1", what: "It shows media:shot" }] }).issues.map((i) => `${i.path} ${i.message}`)).toEqual([
      "acceptance_criteria[0].what names a finding or an item by its id: say what it is. Write it for a user who has not seen the code",
    ]);
    expect(validateManifest({ ...ONE, intent: { request: "Do it.", why: "See src/a.ts" } }).issues.map((i) => i.path)).toEqual(["intent.why"]);
  });

  it("takes no answer to a remark: lr respond records those", () => {
    expect(validateManifest({ ...ONE, responses: [] }).issues.map((i) => i.path)).toEqual(["responses"]);
  });
});

describe("the owner's responses", () => {
  const at = [{ path: "src/a.ts", line_start: 9, line_end: 7, note: "The check." }];
  const issues = (raw: unknown) => validateResponses(raw).issues.map((i) => `${i.path} ${i.message}`);

  it("let one response answer the remarks that report the same problem, one each", () => {
    const { responses } = validateResponses([{ remark: [2, 4], status: "fixed", text: "Same problem.", locations: at }, { remark: 3, status: "disputed", text: "No." }]);
    const fixedAt = [{ path: "src/a.ts", lineStart: 7, lineEnd: 9, side: "head", role: "change", note: "The check." }];
    expect(responses).toEqual([
      { remark: 2, status: "fixed", text: "Same problem.", locations: fixedAt },
      { remark: 4, status: "fixed", text: "Same problem.", locations: fixedAt },
      { remark: 3, status: "disputed", text: "No.", locations: [] },
    ]);
    // A list under "responses" is read too.
    expect(validateResponses({ responses: [{ remark: 1, status: "disputed", text: "No." }] }).issues).toEqual([]);
    expect(issues([{ remark: [1, 2], status: "fixed", text: "x", locations: at }, { remark: 2, status: "fixed", text: "y", locations: at }])).toEqual(["responses[1].remark 2 is answered twice"]);
    expect(issues([{ remark: [], status: "fixed", text: "x" }, { remark: ["1"], status: "fixed", text: "x" }, { remark: 0, status: "fixed", text: "x" }])).toEqual([
      "responses[0].remark must be a remark's number, such as 3, or a list of them",
      "responses[1].remark must be a remark's number, such as 3, or a list of them",
      "responses[2].remark must be a remark's number, such as 3, or a list of them",
    ]);
    expect(issues([{ remark: 1, status: "other_fix", text: "x" }])).toEqual(["responses[0].status must be one of: fixed, disputed"]);
    expect(issues([{ remark: 1, text: "x" }])).toEqual(["responses[0].status is required: fixed or disputed"]);
    expect(issues([{ remark: 1, status: "fixed" }])).toEqual(["responses[0].text is required"]);
    expect(issues({ remark: 1 })).toEqual(["(root) must be a list of responses, each { remark, status, text, locations }"]);
  });

  it("read each location the owner gives at the head: where the fix is, or the code that backs a dispute", () => {
    expect(issues([{ remark: 1, status: "fixed", text: "Done.", locations: [{ path: "src/a.ts", line_start: 0, note: "x", side: "base" }] }])).toEqual([
      "responses[0].locations[0].side unknown field (known: path, line_start, line_end, note)",
      "responses[0].locations[0] its line_start 0 is not a line number: give a JSON number, whole and from 1; its line_end null is not a line number: give a JSON number, whole and from 1",
    ]);
    // The rules of a reviewer's locations: a note of one sentence, up to the same length.
    expect(issues([{ remark: 1, status: "fixed", text: "Done.", locations: [{ line_start: 1, line_end: 1, note: "x".repeat(241) }] }])).toEqual([
      "responses[0].locations[0] its note is longer than 240 characters; it has no path",
    ]);
    const { responses } = validateResponses([{ remark: 1, status: "disputed", text: "No.", locations: [{ path: "src/b.ts", line_start: 2, line_end: 2, note: "Per request." }] }]);
    expect(responses![0]!.locations).toEqual([{ path: "src/b.ts", lineStart: 2, lineEnd: 2, side: "head", role: "context", note: "Per request." }]);
  });
});

describe("an evaluation with a manifest", () => {
  let repo: Repo;
  afterEach(() => repo?.cleanup());

  it("copies its files, takes the request as intent, shows it to the agents and keeps verify's checks of its items", async () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    repo.write("run.sh", "echo run");
    const evals = new Evals(repo.dir);
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }, { runner: "claude", criteria: ["design"] }], createdBy: "me", manifest: full, manifestDir: repo.dir }).evaluation;
    expect(e.intent).toBe("Double f, and keep negative numbers negative. (https://tracker.example/ABC-1)");
    expect(e.manifest!.media[0]!.after).toBe("shot.png");
    expect(e.manifest!.files[0]!.path).toBe("spec.txt");
    // An evidence item's own files are stored too, and given to verify with it.
    expect(e.manifest!.evidence[0]!.files).toEqual(["run.sh"]);
    expect(readFileSync(evals.file(e.id, "spec.txt"), "utf8")).toBe("The spec.");
    expect(() => evals.file(e.id, "../spec.json")).toThrow(/not found/);

    const { prompts, checkouts } = review(evals, e.id);
    const done = evals.get(e.id);
    const verify = prompts[0]!;
    const other = prompts[1]!;
    expect(checkouts[0]).not.toBe(checkouts[1]);
    expect(verify).toContain(join(evals.filesDir(e.id), "shot.png"));
    expect(verify).toContain("## What the owner says of the change");
    expect(verify).toContain("## How to run the evidence");
    expect(verify).toContain("Running the owner's evidence is your job");
    expect(other).not.toContain("Running the owner's evidence is your job");
    expect(other).toContain("You may run the branch's code in your checkout");
    // Every reviewer reads the intent, its context included.
    for (const p of [verify, other]) expect(p).toContain("Context that cannot be checked in the branch:\n  f runs a million times a day.");
    for (const p of [verify, other]) expect(p).toContain("change nothing outside your checkout, and do not commit or push.");
    expect(verify).toContain("node a \"a\" [unchanged, decision]");
    expect(verify).toContain(join(evals.filesDir(e.id), "spec.txt"));
    expect(verify).toContain(`Its files (where How names the path on the left, use the copy on the right):\n  - run.sh → ${join(evals.filesDir(e.id), "run.sh")}`);
    // Verify checks each item (✓ or ✗); the other reviewers read the manifest and check none of it.
    expect(verify).toContain("`context`: a check for each item of the owner's below, `ok` true (✓) or false (✗)");
    expect(other).not.toContain("- `context`:");
    // Verify judges each assumption, and leaves to the user one nothing backs.
    expect(verify).toContain("does something in the branch or the intent back the assumption");
    expect(verify).toContain("  - assumption:a1\n  - assumption:fast\n");
    expect(verify).toContain("- `unconfirmed`: the items you leave to the user, as `decision:<id>` or `assumption:<id>`");
    expect(verify).toContain("- Each assumption (assumption:<id>)");
    expect(verify).toContain("- `runs`: one entry per evidence item (t, e2):");
    expect(verify).not.toContain("requirements");
    for (const item of ["decision:d1", "diagram:flow", "file:f1"]) expect(other).not.toContain(`  - ${item}\n`);
    expect(other).toContain("- `runs` and `unconfirmed`: empty lists.");
    const notes = contextNotes(done);
    // A ✗ is kept as the score at 0.
    expect(notes.get("evidence:t")).toEqual([{ agent: "a1", score: 0, note: "Checked evidence t." }]);
    expect(notes.get("coverage:intent")).toEqual([{ agent: "a1", score: 0, note: "Checked coverage intent." }]);
    expect(notes.get("invariant:i1")).toEqual([{ agent: "a1", score: 0, note: "Checked invariant i1." }]);
    expect(notes.get("diagram:flow")).toBeUndefined();
    expect(notes.get("decision:d1")!.map((n) => n.agent)).toEqual(["a1"]);
    expect(done.agents[0]!.result!.runs).toEqual([
      { evidence: "t", result: "pass", output: "Ran t.", media: [], script: [] },
      { evidence: "e2", result: "pass", output: "Ran e2.", media: [], script: [] },
    ]);
    expect(done.agents[1]!.result!.runs).toEqual([]);
  });

  it("keeps the names of the files it copies, numbers only a name already taken, and tells verify which copy each given path is", () => {
    repo = featureRepo();
    repo.write("checks/check-prepare.mjs", "one");
    repo.write("other/check-prepare.mjs", "two");
    repo.write("more/Check-Prepare.mjs", "three");
    const evals = new Evals(repo.dir);
    const manifest = {
      ...ONE,
      evidence: [{ proves: ["c1"], how: "node checks/check-prepare.mjs && node other/check-prepare.mjs", expect: "Both print ok", shows: "What both print", files: ["checks/check-prepare.mjs", "other/check-prepare.mjs", "more/Check-Prepare.mjs"] }],
    };
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest, manifestDir: repo.dir }).evaluation;
    const v = e.manifest!.evidence[0]!;
    expect(v.files).toEqual(["check-prepare.mjs", "check-prepare-2.mjs", "Check-Prepare-3.mjs"]);
    expect(v.givenPaths).toEqual(["checks/check-prepare.mjs", "other/check-prepare.mjs", "more/Check-Prepare.mjs"]);
    expect(readFileSync(evals.file(e.id, "check-prepare-2.mjs"), "utf8")).toBe("two");
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const prompt = readFileSync(r!.prompt, "utf8");
    expect(prompt).toContain(`  - checks/check-prepare.mjs → ${join(evals.filesDir(e.id), "check-prepare.mjs")}`);
    expect(prompt).toContain(`  - other/check-prepare.mjs → ${join(evals.filesDir(e.id), "check-prepare-2.mjs")}`);
  });

  it("takes the screenshots verify took in its checkout, and only those", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir }).evaluation;
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["verify"]);
    const run = (media: string[], extra: object = {}) => JSON.stringify({ ...result, runs: [{ evidence: "e1", result: "pass", output: "", media, ...extra }] });
    mkdirSync(join(r!.checkout, ".lr-runs"));
    writeFileSync(join(r!.checkout, ".lr-runs", "list.png"), "png");
    writeFileSync(join(repo.dir, "outside.png"), "png");
    // Each evidence item gets one run, with something to show.
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, runs: [] }))).toThrow(/no run for the evidence e1/);
    expect(() => evals.submit(e.id, "a1", run([]))).toThrow(/the run of e1 shows nothing: give its output, a screenshot, or why it was not run/);
    expect(() => evals.submit(e.id, "a1", run([".lr-runs/list.txt"]))).toThrow(/media that is no image or video/);
    expect(() => evals.submit(e.id, "a1", run([".lr-runs/none.png"]))).toThrow(/gives a file that does not exist/);
    expect(() => evals.submit(e.id, "a1", run([join(repo.dir, "outside.png")]))).toThrow(/gives a file outside your checkout/);
    // A screenshot an earlier pass stored keeps its name: the new one takes the next free number.
    const carried = join(evals.filesDir(e.id), "a1-run-1-list.png");
    mkdirSync(dirname(carried), { recursive: true });
    writeFileSync(carried, "carried");
    const done = evals.submit(e.id, "a1", run([".lr-runs/list.png"]));
    const stored = done.agents[0]!.result!.runs![0]!.media;
    expect(stored).toEqual(["a1-run-2-list.png"]);
    expect(readFileSync(evals.file(e.id, stored[0]!), "utf8")).toBe("png");
    expect(readFileSync(carried, "utf8")).toBe("carried");
  });

  it("keeps the script that makes a human proof, and gives it to the next pass while the evidence's steps stay the same", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir }).evaluation;
    const pass = () => {
      const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
      return { r: r!, prompt: readFileSync(r!.prompt, "utf8") };
    };
    const first = pass();
    expect(first.prompt).not.toContain("## The scripts of an earlier pass");
    mkdirSync(join(first.r.checkout, ".lr-runs"), { recursive: true });
    writeFileSync(join(first.r.checkout, ".lr-runs", "list.spec.ts"), "test('list')");
    mkdirSync(join(first.r.checkout, ".lr-runs", "data"));
    writeFileSync(join(first.r.checkout, ".lr-runs", "data", "list.json"), "[]");
    // Each run fails: the next pass runs the evidence again, with its script.
    const submitFailed = (p: { r: { agent: string }; prompt: string }, script: string[]) => {
      const result = fakeResult(p.prompt, ["verify"]);
      const failed = { evidence: "e1", result: "fail", output: "The list is empty.", media: [], script };
      const context = result.context.map((c) => (c.item === "proof:c1" ? { ...c, ok: false, note: "The list is empty: nothing to see." } : c));
      return evals.submit(e.id, p.r.agent, JSON.stringify({ ...result, context, runs: [failed] }));
    };
    const scriptsOf = (prompt: string) => prompt.split("## The scripts of an earlier pass")[1]?.split("\n## ")[0] ?? "";
    const done = submitFailed(first, [".lr-runs/list.spec.ts", ".lr-runs/data/list.json"]);
    const stored = done.agents[0]!.result!.runs![0]!.script;
    // The script keeps its place beside its test data.
    expect(stored).toEqual(["a1-e1-script/.lr-runs/list.spec.ts", "a1-e1-script/.lr-runs/data/list.json"]);
    expect(readFileSync(evals.file(e.id, stored[0]!), "utf8")).toBe("test('list')");
    expect(readFileSync(evals.file(e.id, stored[1]!), "utf8")).toBe("[]");
    // A stored name keeps a folder's leading dot, never a folder that leads out.
    for (const name of ["a1-e1-script/.lr-runs/list.spec.ts", "a1-run-1-list.png"]) expect(STORED_NAME.test(name)).toBe(true);
    for (const name of ["a1/../x", "a1/./x", "a1/..", ".lr-runs/x", "a1//x"]) expect(STORED_NAME.test(name)).toBe(false);
    // The page shows a stored script by the path it had in the checkout, whatever the storage rule.
    for (const [rel, shown] of [[".lr-runs/data/list.spec.ts", "data/list.spec.ts"], [".lr-runs/page.spec.ts", "page.spec.ts"]]) {
      const stored = storedScriptName("a1", "e 1", rel!);
      expect(STORED_NAME.test(stored)).toBe(true);
      expect(scriptShownName(stored)).toBe(shown);
    }

    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
    const second = pass();
    expect(second.prompt).toContain(`## The scripts of an earlier pass`);
    expect(second.prompt).toContain(`- e1: ${join(evals.filesDir(e.id), "a1-e1-script", ".lr-runs", "list.spec.ts")}, ${join(evals.filesDir(e.id), "a1-e1-script", ".lr-runs", "data", "list.json")}`);

    // A script outside .lr-runs/ is refused: the next pass would copy it over the branch's own file.
    writeFileSync(join(second.r.checkout, "list.spec.ts"), "test('tracked')");
    expect(() => submitFailed(second, ["list.spec.ts"])).toThrow(/gives a script outside \.lr-runs\/: list\.spec\.ts/);
    // The latest script saved for an evidence item is the one the next pass gets.
    mkdirSync(join(second.r.checkout, ".lr-runs"), { recursive: true });
    writeFileSync(join(second.r.checkout, ".lr-runs", "list-fixed.spec.ts"), "test('fixed')");
    const fixed = submitFailed(second, [".lr-runs/list-fixed.spec.ts"]).agents.find((a) => a.id === second.r.agent)!;
    expect(fixed.result!.runs![0]!.script).toEqual([`${second.r.agent}-e1-script/.lr-runs/list-fixed.spec.ts`]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
    const third = pass();
    expect(scriptsOf(third.prompt)).toContain("list-fixed.spec.ts");
    expect(scriptsOf(third.prompt)).not.toContain("list.json");
    // A pass that saves no script leaves the latest one to the next.
    submitFailed(third, []);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
    expect(scriptsOf(pass().prompt)).toContain("list-fixed.spec.ts");

    // A new shows: the old script no longer makes the proof it asks for.
    evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: { ...ONE, evidence: [{ ...ONE.evidence[0], shows: "A video of the list" }] }, manifestDir: repo.dir });
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }], true);
    expect(pass().prompt).not.toContain("## The scripts of an earlier pass");

    // New steps: the old script no longer makes the proof they ask for.
    evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: { ...ONE, evidence: [{ ...ONE.evidence[0], how: "npm test -- --all" }] }, manifestDir: repo.dir });
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }], true);
    expect(pass().prompt).not.toContain("## The scripts of an earlier pass");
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
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir }).evaluation;
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["verify"]);
    const text = JSON.stringify({ ...result, runs: [{ evidence: "e1", result: "pass", output: "@OUTPUT@", media: [] }] }, null, 2);
    const done = evals.submit(e.id, "a1", text.replace('"@OUTPUT@"', `"${written}"`));
    expect(done.agents[0]!.result!.runs![0]!.output).toBe(read);
  });

  it("says on which line the result's JSON breaks", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: ONE, manifestDir: repo.dir }).evaluation;
    evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    expect(() => evals.submit(e.id, "a1", '{\n  "summary": [],\n  "parts": [1 2]\n}')).toThrow(/not valid: The JSON breaks at line 3, column 15: expected ',' or '\]'/);
  });

  it("refuses a result that checks an item twice, leaves a ✗ unexplained, or writes what the page reader cannot follow", () => {
    repo = featureRepo();
    repo.write("shot.png", "png");
    repo.write("spec.txt", "The spec.");
    repo.write("run.sh", "echo run");
    const evals = new Evals(repo.dir);
    const e = evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["verify"] }], createdBy: "me", manifest: full, manifestDir: repo.dir }).evaluation;
    const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["verify"]);
    const twice = [...result.context, { ...result.context[0]!, ok: true }];
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: twice }))).toThrow(/duplicate verify checks for manifest items assumption:a1/);
    // A ✗ says what fails.
    const mute = result.context.map((c) => ({ ...c, note: "" }));
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: mute }))).toThrow(/verify marks ✗ without a note saying what fails, for manifest items assumption:a1, assumption:fast, decision:d1, decision:order, coverage:intent/);
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, summary: [{ criterion: "verify", summary: "" }] }))).toThrow(/the verify summary is empty, though it is ✗: say what fails/);
    // What the page shows the user is short and plain, as the owner's sentences are.
    const unclear = result.context.map((c, i) => ({ ...c, note: i ? "Shown in web/what.ts." : "x".repeat(300) }));
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, context: unclear }))).toThrow(/the verify note on assumption:a1 is longer than 240 characters\n- the verify note on assumption:fast names a file/);
    expect(() => evals.submit(e.id, "a1", JSON.stringify({ ...result, summary: [{ criterion: "verify", summary: "Point two is not met, as #9 shows." }] }))).toThrow(/the verify summary names a number/);
    evals.submit(e.id, "a1", JSON.stringify(result));
  });

  it("refuses a manifest that is not valid or points at a missing file, and creates nothing, pointing at the help", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const create = (manifest: unknown) => () => evals.analyze({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["bugs"] }], createdBy: "me", manifest, manifestDir: repo.dir }).evaluation;
    expect(create({ ...ONE, decisions: [{}] })).toThrow(/decisions\[0\]\.what: is required.*\nlr help manifest gives the format, with an example\./s);
    expect(create({ ...ONE, invariants: [{ id: "i1", what: "It still starts" }] })).toThrow(/invariants\[0\]: "i1" is proved by no evidence/);
    expect(create({ ...ONE, files: [{ path: "nope.pdf" }] })).toThrow(/does not exist: nope.pdf/);
    expect(existsSync(evals.dir) ? evals.list() : []).toEqual([]);
  });
});

describe("prompt without a manifest", () => {
  it("asks a reviewer for no context and reads none from its answer: it judges the code, not the manifest", () => {
    const spec = { id: 1, base: "main", head: "f", baseSha: "a".repeat(40), headSha: "b".repeat(40), intent: "", createdAt: "", createdBy: "", updatedAt: "", analysis: 1, criteria: DEFAULT_CRITERIA, agents: [] };
    expect(buildPrompt(spec, { id: "a1", runner: "claude", model: null, criteria: ["bugs"], baseSha: spec.baseSha, headSha: spec.headSha, asked: [], analysis: 1, seen: 0 }, [])).not.toContain("- `context`:");
    const m = validateManifest({ ...ONE, files: [{ id: "x", path: "t.txt" }] }).manifest!;
    const r = parseResult(
      {
        summary: [{ criterion: "bugs", score: 9, summary: "" }],
        findings: [],
        context: [{ item: "file:x", criterion: "bugs", score: 3, note: "false" }, { item: "file:y", criterion: "bugs", score: 1, note: "" }, { item: "evidence:e1", criterion: "bugs", score: 1, note: "not mine" }],
        runs: [{ evidence: "e1", result: "pass", output: "Not mine to run.", media: [] }],
      },
      NO_CODE,
      ["bugs"],
      m,
    );
    expect(r.context).toEqual([]);
    // Only verify runs the evidence.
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
