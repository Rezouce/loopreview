import { describe, expect, it } from "vitest";
import { mergeAgents, problems, splitAgents, type FormState } from "../web/form.ts";

const state = (criteria: string[], agents: string[][]): FormState =>
  ({ criteria: new Set(criteria), agents: agents.map((c) => ({ runner: "codex", model: "o3", criteria: new Set(c) })) }) as FormState;

describe("new evaluation form", () => {
  it("splits into one agent per chosen criterion, or merges into one, keeping the runner", () => {
    const s = state(["bugs", "security"], [["bugs", "security"]]);
    expect(splitAgents(s).map((a) => [a.runner, [...a.criteria]])).toEqual([["codex", ["bugs"]], ["codex", ["security"]]]);
    expect(mergeAgents(state(["bugs", "security"], [["bugs"], ["security"]])).map((a) => [...a.criteria])).toEqual([["bugs", "security"]]);
  });

  it("blocks a criterion no agent evaluates and an agent with nothing to do", () => {
    expect(problems(state(["bugs", "security"], [["bugs"]]))).toEqual(["No agent evaluates “No new bugs”.".replace("No new bugs", "Security")]);
    expect(problems(state(["bugs"], [["bugs"], ["security"]]))).toEqual(["Agent 2 has nothing to evaluate."]);
    expect(problems(state([], [[]]))[0]).toMatch(/at least one/);
    expect(problems(state(["bugs"], [["bugs"]]), false)).toEqual(["Load the owner's manifest, with at least one proof that the change works."]);
  });
});
