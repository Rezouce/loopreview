import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { repo, scratch, setUp, lr, promptOf, withRemote } from "./review-shared.ts";

const axis = (level: string, why: string) => ({ level, why, code: [{ path: "src/b.ts", line_start: 1, line_end: 1, side: "head", note: "The line that runs the input." }] });

/** The ratings an agent writes from the prompt lr impact gave it: the evaluation, base, head and change it names. */
function ratingsFor(prompt: string): string {
  const evaluation = Number(/`evaluation` set to (\d+)/.exec(prompt)![1]);
  const [, base, head] = /`base` set to "(\w+)", `head` set to "(\w+)"/.exec(prompt)!;
  const name = /^- Name: (.+)$/m.exec(prompt)![1]!;
  const file = join(scratch, "impact.json");
  writeFileSync(
    file,
    JSON.stringify({
      evaluation,
      base,
      head,
      rated: [{ name, commit: head, focus: "Check that input stays plain text.", blast_radius: axis("low", "Nothing calls it yet."), complexity: axis("low", "One line."), damage: { ...axis("high", "Any input runs as code."), scenario: "Opening an untrusted file could run a command." } }],
    }),
  );
  return file;
}

describe("lr impact on another branch or a pull request", () => {
  it("rates the branch --head names, in that branch's evaluation, from a checkout on another branch", async () => {
    setUp();
    repo.git("checkout", "-q", "main");
    const briefed = await lr("impact", "--head", "feature");
    expect(briefed.err).toBe("");
    expect(briefed.out).toContain("The change of feature → main is to rate.");
    const prompt = promptOf(briefed.out);
    expect(prompt).toContain(`- Commit: ${repo.git("rev-parse", "feature").trim().slice(0, 12)}`);
    const taken = await lr("impact", "--submit", ratingsFor(prompt));
    expect(taken.err).toBe("");
    expect(taken.out).toContain("Impact of feature recorded: blast radius low, behavioral complexity low, potential damage high.");
    const e = new Evals(repo.dir).list().find((x) => x.head === "feature")!;
    expect(e.impact).toMatchObject({ headSha: repo.git("rev-parse", "feature").trim(), rating: { damage: { level: "high" } } });
    expect((await lr("show", String(e.id), "--other-branch")).out).toContain("Impact: blast radius low, behavioral complexity low, potential damage high\n");
  });

  it("rates a pull request fetched into its own branch, as lr review places it, and refuses --pr with --head", async () => {
    setUp();
    withRemote();
    repo.git("checkout", "-q", "main");
    const briefed = await lr("impact", "--pr", "7");
    expect(briefed.err).toBe("");
    expect(briefed.out).toContain("The change of lr/pr-7 → origin/main is to rate.");
    const prompt = promptOf(briefed.out);
    expect(prompt).toContain("You rate the change of the branch lr/pr-7, against origin/main");
    expect((await lr("impact", "--submit", ratingsFor(prompt))).err).toBe("");
    const e = new Evals(repo.dir).list().find((x) => x.head === "lr/pr-7")!;
    expect(e.impact?.rating.damage.level).toBe("high");
    // lr review --pr 7 adds to the same evaluation, which keeps its impact.
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7")).out).toContain(`Evaluation #${e.id} of pull request #7`);
    expect(new Evals(repo.dir).get(e.id).impact?.rating.damage.level).toBe("high");
    expect((await lr("impact", "--pr", "7", "--head", "feature")).err).toContain("--pr takes the pull request's head: leave out --head.");
  });
});
