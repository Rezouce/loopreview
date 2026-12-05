import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import type { PriorEvaluation } from "../src/core/model.ts";
import { PRIOR_MAX_CHARS, renderPrior } from "../src/core/prompt.ts";
import { featureRepo, MANIFEST, review, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const agents = [{ runner: "claude" as const, criteria: ["acceptance"] }, { runner: "claude" as const, criteria: ["bugs"] }];

describe("earlier evaluations", () => {
  it("are given to the agents of a later evaluation of the same branch, with where each point was", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    review(evals, first.id);

    // Another branch's evaluation is not part of this branch's history.
    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("x.ts", "x\n");
    repo.commit("Other");
    const other = evals.create({ base: "main", head: "other", agents, createdBy: "me", manifest: MANIFEST });
    review(evals, other.id);

    repo.git("checkout", "-q", "feature");
    repo.write("src/a.ts", "export const a = 2;\n\nexport function f(x: number) {\n  return x + x;\n}\n");
    repo.commit("Fix");
    const second = evals.create({
      base: "main",
      head: "feature",
      agents,
      createdBy: "me",
      manifest: {
        ...MANIFEST,
        responses: [
          { finding: `${first.id}.a2.1`, status: "fixed", text: "f adds x to itself now." },
          { finding: ["coverage:request", "verification:doubles"], status: "disputed", text: "The test shows it." },
        ],
      },
    });
    const { prompts } = review(evals, second.id);
    const prompt = prompts[1]!;

    expect(prompt).toContain("## What earlier evaluations of this branch found");
    expect(prompt).toContain(`### Evaluation #${first.id}, at ${first.headSha.slice(0, 10)}`);
    expect(prompt).not.toContain(`### Evaluation #${other.id}`);
    expect(prompt).toContain("- bugs 3/10: Summary of bugs.");
    expect(prompt).toContain(`- ${first.id}.a2.1 [bugs 2/10] Wrong factor (src/a.ts:4)\n  Doubles.`);
    expect(prompt).toContain("- [bugs 3/10] src/a.ts:1-5: Note on part 1.");
    expect(prompt).toContain("- [acceptance 6/10] verification:doubles f of 2 gives 4: Checked verification doubles.");
    expect(evals.view(second.id).earlier.map((x) => x.id)).toEqual([first.id]);

    // The first evaluation of a branch has no history.
    expect(prompts.length).toBe(2);
    expect(evals.view(first.id).earlier).toEqual([]);
  });

  it("drops the details of the older ones when the history gets too long", () => {
    const big = (id: number): PriorEvaluation => ({
      id,
      headSha: "a".repeat(40),
      createdAt: "2026-01-01T00:00:00Z",
      summaries: [{ criterion: "bugs", score: 5, summary: "s" }],
      findings: Array.from({ length: 30 }, (_, i) => ({ id: `${id}.a1.${i + 1}`, criterion: "bugs" as const, score: 4, title: `F${i}`, detail: "d".repeat(600), where: "a.ts:1" })),
      partNotes: [],
      items: [],
    });
    const out = renderPrior([big(1), big(2), big(3)]);
    expect(out.length).toBeLessThanOrEqual(PRIOR_MAX_CHARS);
    expect(out).toContain("- 1.a1.30 [bugs 4/10] F29 (a.ts:1)\n\n### Evaluation #2");
    expect(out).toContain("### Evaluation #3");
    expect(out.slice(out.indexOf("### Evaluation #3"))).toContain("ddd");
  });
});

describe("earlier evaluations of a detached HEAD", () => {
  it("are not mixed up: a head that is not a branch has no history", async () => {
    repo = featureRepo();
    repo.git("checkout", "-q", "--detach", "feature");
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "HEAD", agents, createdBy: "me", manifest: MANIFEST });
    review(evals, first.id);
    const second = evals.create({ base: "main", head: "HEAD", agents, createdBy: "me", manifest: MANIFEST });
    expect(evals.prior(second)).toEqual([]);
  });
});
