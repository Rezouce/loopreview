import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { featureRepo, MANIFEST, review, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const agents = [{ runner: "claude" as const, criteria: ["acceptance"] }, { runner: "claude" as const, criteria: ["bugs"] }, { runner: "claude" as const, criteria: ["security"] }];

describe("a later round's reviewer", () => {
  it("gets only its own open points: no diff, no history, no other agent's point or response, no point it agreed is fixed", () => {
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
    const acceptancePoints = [
      { finding: "coverage:request", status: "disputed", text: "The test shows the request." },
      { finding: "verification:doubles", status: "disputed", text: "It shows what it says." },
    ];
    const round = (responses: unknown[]) => evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const second = round([{ finding: `${first.id}.a2.1`, status: "fixed", text: "f adds x to itself now." }, ...acceptancePoints]);
    const { prompts } = review(evals, second.id);
    const [acceptance, bugs, security] = prompts as [string, string, string];

    for (const p of prompts) {
      // No diff, and no history of the earlier evaluations.
      expect(p).not.toContain("return x");
      expect(p).not.toContain("## What earlier evaluations");
      expect(p).not.toContain(`#${first.id}`);
      expect(p).not.toContain(`#${other.id}`);
      expect(p).toContain("- src/a.ts (modified, +2 −2)");
    }
    // Acceptance still gets the verifications it runs.
    expect(acceptance).toContain("- verification:doubles: f of 2 gives 4\n  How:\n  node -e f(2)");
    expect(bugs).not.toContain("node -e f(2)");
    // Each gets its own points, and nothing of the others'.
    expect(bugs).toContain(`- ${first.id}.a2.1 [bugs 2/10] Wrong factor (src/a.ts:4)`);
    expect(bugs).not.toContain("The test shows the request.");
    expect(acceptance).not.toContain(`${first.id}.a2.1`);
    expect(acceptance).not.toContain("f adds x to itself now.");
    expect(security).not.toContain(`${first.id}.a2.1`);
    expect(security).not.toContain("## Your open points");
    expect(security).toContain("## Your task\n\nHunt for problems in the whole change");

    // The next round: the bugs reviewer agreed the fix holds, so that point is never sent again.
    const third = round([{ finding: `${second.id}.a2.1`, status: "fixed", text: "Fixed again." }, ...acceptancePoints.map((p) => ({ ...p, status: "fixed" }))]);
    const later = review(evals, third.id).prompts[1]!;
    expect(later).toContain(`- ${second.id}.a2.1 [bugs 2/10] Wrong factor`);
    expect(later).not.toContain(`${first.id}.a2.1`);
    expect(later).not.toContain("f adds x to itself now.");
    expect(evals.view(third.id).earlier.map((x) => x.id)).toEqual([first.id, second.id]);
    expect(evals.view(first.id).earlier).toEqual([]);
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
    expect(evals.view(second.id).earlier).toEqual([]);
  });
});
