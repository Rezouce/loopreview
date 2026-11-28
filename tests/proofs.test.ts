import { describe, expect, it } from "vitest";
import { formatTarget, parseTarget, targetExists, targetLabel, validateManifest } from "../src/core/manifest.ts";
import type { Actor, Manifest, Round, Thread } from "../src/core/model.ts";
import { checksLine, isUiPath, missingMediaProof, parseReproduced, proofsOf, proofState, readReproduced } from "../src/core/proofs.ts";

const media = [
  { id: "your-turn", title: "History tab once only your approval is missing", before: "a.png", after: "b.png" },
  { id: "old-shot", title: "The old screenshot", after: "c.png" },
];
const test = {
  id: "late-wakeup",
  kind: "test",
  title: "A second lr resume with no change says nothing new",
  test: { path: "tests/turn.test.ts", name: "late wakeup says nothing new" },
  base: { result: "fail", output: 'Expected "nothing new"' },
  head: { result: "pass", output: "1 passed (12 ms)" },
};
const proofs = [{ id: "turn", kind: "media", title: "Your turn banner", media: "your-turn" }, test, { id: "e2e", kind: "command", title: "Publishes end to end", command: "lr publish", output: "ok" }];

const valid = (o: Record<string, unknown>) => validateManifest({ version: 1, review: "code", media, ...o }, { media: () => null });
const paths = (o: Record<string, unknown>) => valid(o).errors.map((e) => e.path);

describe("manifest: proofs and project checks", () => {
  it("accepts media, test and command proofs and the project checks", () => {
    const checks = [
      { name: "typecheck", command: "npm run typecheck", result: "pass" },
      { name: "tests", command: "npx vitest run", result: "pass", summary: "604 tests", output: "604 passed" },
    ];
    const r = valid({ proofs, checks });
    expect(r.errors).toEqual([]);
    expect(r.manifest!.proofs).toEqual(proofs);
    expect(r.manifest!.checks).toEqual(checks);
  });

  it("refuses duplicate ids, unknown media, fields of another kind and bad results, each with its path", () => {
    expect(paths({ proofs: [proofs[0], { ...proofs[0], media: "old-shot" }] })).toEqual(["proofs[1].id"]);
    expect(paths({ proofs: [{ id: "x", kind: "media", title: "X", media: "nope" }] })).toEqual(["proofs[0].media"]);
    expect(paths({ proofs: [proofs[0], { id: "y", kind: "media", title: "Y", media: "your-turn" }] })).toEqual(["proofs[1].media"]);
    expect(paths({ proofs: [{ ...test, command: "x" }] })).toEqual(["proofs[0].command"]);
    expect(paths({ proofs: [{ ...test, base: { result: "red" } }] })).toEqual(["proofs[0].base.result"]);
    expect(paths({ proofs: [{ ...test, head: undefined, test: { path: "a" } }] })).toEqual(["proofs[0].test.name", "proofs[0].head"]);
    expect(paths({ proofs: [{ id: "c", kind: "command", title: "C" }] })).toEqual(["proofs[0].command"]);
    expect(paths({ proofs: [{ id: "c", kind: "video", title: "" }] })).toEqual(["proofs[0].kind", "proofs[0].title"]);
    // A proof may not take the id of a media item, except as that item's own proof.
    expect(paths({ proofs: [{ ...test, id: "old-shot" }] })).toEqual(["proofs[0].id"]);
    expect(paths({ proofs: [{ id: "old-shot", kind: "media", title: "O", media: "old-shot" }] })).toEqual([]);
    expect(paths({ proofs: [{ ...test, title: "x".repeat(201) }] })).toEqual(["proofs[0].title"]);
    expect(paths({ proofs: [{ ...test, head: { result: "pass", output: "x".repeat(2001) } }] })).toEqual(["proofs[0].head.output"]);
    expect(paths({ checks: [{ name: "tests", result: "ok" }, { name: "tests", result: "pass", extra: 1 }] })).toEqual([
      "checks[1].name",
      "checks[0].result",
      "checks[1].extra",
    ]);
  });

  it("cleans the test path like the other paths", () => {
    const r = valid({ proofs: [{ ...test, test: { path: ".\\tests\\turn.test.ts", name: "n" } }] });
    expect(r.manifest!.proofs![0]!.test!.path).toBe("tests/turn.test.ts");
  });

  it("targets a proof with @proof:<id>", () => {
    const m = valid({ proofs }).manifest!;
    const t = parseTarget("@proof:late-wakeup")!;
    expect(t).toEqual({ type: "proof", id: "late-wakeup" });
    expect(formatTarget(t)).toBe("@proof:late-wakeup");
    expect(targetExists(m, t)).toBe(true);
    expect(targetLabel(t, m)).toBe('Proof "A second lr resume with no change says nothing new"');
    expect(targetExists(m, { type: "proof", id: "gone" })).toBe(false);
    expect(parseTarget("@proof")).toBeNull();
  });
});

describe("proofs: media of older manifests", () => {
  it("shows every media item no proof refers to as a media proof, after the proofs", () => {
    const m = valid({ proofs }).manifest!;
    expect(proofsOf(m).map((p) => [p.id, p.kind, p.fallback, p.target])).toEqual([
      ["turn", "media", false, { type: "proof", id: "turn" }],
      ["late-wakeup", "test", false, { type: "proof", id: "late-wakeup" }],
      ["e2e", "command", false, { type: "proof", id: "e2e" }],
      ["old-shot", "media", true, { type: "media", id: "old-shot" }],
    ]);
    expect(proofsOf(m)[0]!.media!.id).toBe("your-turn");
    // A manifest written before proofs existed keeps its screenshots, and their threads on @media.
    const old: Manifest = { version: 1, media };
    expect(proofsOf(old).map((p) => [p.title, p.target])).toEqual([
      [media[0]!.title, { type: "media", id: "your-turn" }],
      [media[1]!.title, { type: "media", id: "old-shot" }],
    ]);
    expect(proofsOf(null)).toEqual([]);
  });
});

describe("proofs: the UI files heuristic", () => {
  it("counts web, ui and components directories, style sheets, pages and component files, not tests", () => {
    for (const p of ["web/summary.ts", "src/ui/button.ts", "app/components/Nav.ts", "a/b.css", "x.scss", "index.html", "App.tsx", "a.jsx", "B.vue", "C.svelte", ".\\web\\x.ts"]) {
      expect(isUiPath(p), p).toBe(true);
    }
    for (const p of ["src/core/proofs.ts", "tests/web-summary.test.ts", "web/a.test.ts", "src/App.test.tsx", "docs/web.md", "webpack.config.js", "README.md"]) {
      expect(isUiPath(p), p).toBe(false);
    }
  });

  it("flags the UI files only when no proof shows the UI", () => {
    const files = ["web/summary.ts", "src/core/x.ts", "web/style.css"];
    expect(missingMediaProof(files, [])).toEqual(["web/summary.ts", "web/style.css"]);
    expect(missingMediaProof(files, [{ kind: "test" }])).toEqual(["web/summary.ts", "web/style.css"]);
    expect(missingMediaProof(files, [{ kind: "media", media: media[0] }])).toEqual([]);
    expect(missingMediaProof(["src/core/x.ts"], [])).toEqual([]);
  });
});

const rev: Actor = { name: "works-2", agent: true, pid: "revpid0001" };
const rev2: Actor = { name: "checker", agent: true, pid: "revpid0002" };
const round = (author: Actor, reproduced: Round["reproduced"], revision = 1) => ({ role: "reviewer" as const, author, revision, reproduced });
const known = [{ id: "late-wakeup", title: test.title }, { id: "e2e", title: "Publishes end to end" }];

describe("proofs: reproductions", () => {
  it("reads ids and failure objects, with errors at their paths", () => {
    expect(parseReproduced(["late-wakeup", { proof: "e2e", result: "failed", note: "  exit 1\n on node 20 " }], known)).toEqual({
      reproduced: [
        { id: "late-wakeup", title: test.title, result: "reproduced" },
        { id: "e2e", title: "Publishes end to end", result: "failed", note: "exit 1 on node 20" },
      ],
      issues: [],
    });
    expect(parseReproduced(undefined, known)).toEqual({ reproduced: [], issues: [] });
    expect(parseReproduced("late-wakeup", known).issues.map((x) => x.path)).toEqual(["reproduced"]);
    const bad = parseReproduced([3, { proof: "e2e", result: "maybe", why: 1 }, { proof: "nope" }, { proof: "e2e", result: "failed" }], known);
    expect(bad.reproduced).toEqual([]);
    expect(bad.issues.map((x) => x.path)).toEqual(["reproduced[0]", "reproduced[1].why", "reproduced[1].result", "reproduced[2].proof", "reproduced[3].note", "reproduced[3]"]);
    expect(parseReproduced(["x"], []).issues[0]!.message).toBe('unknown proof "x": this publication has no proof');
  });

  it("drops what a snapshot holds that this machine cannot read", () => {
    expect(readReproduced([{ id: "a", title: "A", result: "reproduced" }, { id: "b", result: "reproduced" }, { id: "c", title: "C", result: "guessed" }, "d"])).toEqual([
      { id: "a", title: "A", result: "reproduced" },
    ]);
  });

  it("is reproduced by a reviewer's latest word, not reproduced while nobody said so, and challenged by an open thread", () => {
    const p = { id: "late-wakeup", title: test.title, targets: [{ type: "proof" as const, id: "late-wakeup" }] };
    expect(proofState(p, [], [])).toEqual({ reproducedBy: [], failedBy: [], challenged: [] });
    const ok = { id: "late-wakeup", title: test.title, result: "reproduced" as const };
    const failed = { ...ok, result: "failed" as const, note: "red on both" };
    const rounds = [round(rev, [failed]), round(rev, [ok], 2), round(rev2, [failed], 2), { role: "author" as const, author: rev, revision: 2, reproduced: [ok] }];
    const s = proofState(p, rounds, [], [{ pid: rev.pid!, name: "works-2 (renamed)" }]);
    expect(s.reproducedBy).toEqual([{ name: "works-2 (renamed)", revision: 2, note: null }]);
    expect(s.failedBy).toEqual([{ name: "checker", revision: 2, note: "red on both" }]);
    // A proof whose title changed is a different claim: earlier reproductions no longer count.
    expect(proofState({ ...p, title: "Changed" }, rounds, []).reproducedBy).toEqual([]);
    const th = (id: number, status: Thread["status"], draft = false, target: Thread["target"] = p.targets[0]) => ({ id, status, draft, target });
    expect(proofState(p, [], [th(1, "open"), th(2, "resolved"), th(3, "fixed"), th(4, "open", true), th(5, "open", false, { type: "media", id: "late-wakeup" })]).challenged).toEqual([1, 3]);
    // A media proof also gathers the threads opened on its screenshot before it became a proof.
    const shot = proofsOf(valid({ proofs }).manifest!)[0]!;
    expect(shot.targets).toEqual([{ type: "proof", id: "turn" }, { type: "media", id: "your-turn" }]);
    expect(proofState(shot, [], [th(6, "open", false, { type: "media", id: "your-turn" }), th(7, "open", false, { type: "proof", id: "turn" })]).challenged).toEqual([6, 7]);
  });
});

describe("proofs: project checks line", () => {
  it("uses the summary when the owner gave one", () => {
    expect(checksLine([{ name: "typecheck", result: "pass" }, { name: "tests", result: "fail", summary: "604 tests" }])).toBe("✓ typecheck  ✗ 604 tests");
  });
});
