import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { verdicts } from "../src/core/scores.ts";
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
      { finding: "coverage:intent", status: "disputed", text: "The test shows the request." },
      { finding: "acceptance_criterion:doubles", status: "disputed", text: "It is shown." },
      { finding: "evidence:doubles", status: "disputed", text: "It shows what it says." },
    ];
    const round = (responses: unknown[]) => evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const firstBugsPoint = `${first.id}.a2.1`;
    const at = [{ path: "src/a.ts", line_start: 4, line_end: 4, note: "Adds x to itself." }];
    const second = round([{ finding: firstBugsPoint, status: "fixed", text: "f adds x to itself now.", locations: at }, ...acceptancePoints]);
    const { prompts } = review(evals, second.id);
    const [acceptance, bugs, security] = prompts as [string, string, string];

    // No diff: only the code of a reviewer's own open points, as stored, and the code the owner's answer points at.
    for (const p of [acceptance, security]) expect(p).not.toContain("return x");
    const sha = (id: number) => evals.get(id).headSha.slice(0, 10);
    expect(bugs).toContain(`    problem: src/a.ts:4, at ${sha(first.id)}. The factor.\n    \`\`\`\n    4 +   return x * 2;\n    \`\`\``);
    expect(bugs).toContain(`    change: src/a.ts:4, at ${sha(second.id)}. Adds x to itself.\n    \`\`\`\n    4 +   return x + x;\n    \`\`\``);
    for (const p of prompts) {
      expect(p).not.toContain("## What earlier evaluations");
      expect(p).not.toContain(`#${first.id}`);
      expect(p).not.toContain(`#${other.id}`);
      expect(p).toContain("- src/a.ts (modified, +2 −2)");
    }
    for (const p of prompts) expect(p).toContain("- evidence:doubles, proves doubles\n  How:\n  node -e f(2)");
    expect(acceptance).toContain("  - acceptance → evidence:doubles");
    expect(bugs).not.toMatch(/^  - acceptance → /m);
    expect(bugs).toContain(`- ${firstBugsPoint} [bugs 2/10] Wrong factor (src/a.ts:4)`);
    expect(bugs).not.toContain("The test shows the request.");
    expect(acceptance).not.toContain(firstBugsPoint);
    expect(acceptance).not.toContain("f adds x to itself now.");
    expect(security).not.toContain(firstBugsPoint);
    expect(security).not.toContain("## Your open points");
    expect(security).toContain("## Your task\n\nHunt for problems in the whole change");

    expect(verdicts(evals.get(second.id)).get(firstBugsPoint)!.map((v) => v.verdict)).toEqual(["fixed"]);
    const secondBugsPoint = `${second.id}.a2.1`;
    const third = round([{ finding: secondBugsPoint, status: "fixed", text: "Fixed again.", locations: at }, ...acceptancePoints.map((p) => ({ ...p, status: "fixed" }))]);
    const later = review(evals, third.id).prompts[1]!;
    expect(later).toContain(`- ${secondBugsPoint} [bugs 2/10] Wrong factor`);
    expect(later).not.toContain(firstBugsPoint);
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
