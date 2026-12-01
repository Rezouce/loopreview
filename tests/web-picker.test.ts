import { describe, expect, it } from "vitest";
import { CRITERIA } from "../src/core/model.ts";
import { mergeAgents, newPicker, pickerAgents, problems, splitAgents, type PickerState } from "../web/picker.ts";
import { hiddenByDefault, visibleFiles, type CodeOptions } from "../web/code.ts";
import type { Scored } from "../web/evaluation.ts";

const state = (criteria: string[], agents: string[][]): PickerState =>
  ({ criteria: new Set(criteria), agents: agents.map((c) => ({ runner: "codex", model: "o3", effort: "high", criteria: new Set(c) })) }) as PickerState;

describe("agent picker", () => {
  it("starts with one agent per criterion, on every criterion", () => {
    const s = newPicker();
    expect(s.agents).toHaveLength(CRITERIA.length);
    expect(problems(s)).toEqual([]);
  });

  it("splits into one agent per chosen criterion, or merges into one, keeping runner, model and reasoning", () => {
    const s = state(["bugs", "security"], [["bugs", "security"]]);
    expect(splitAgents(s).map((a) => [a.runner, a.model, a.effort, [...a.criteria]])).toEqual([
      ["codex", "o3", "high", ["bugs"]],
      ["codex", "o3", "high", ["security"]],
    ]);
    expect(mergeAgents(state(["bugs", "security"], [["bugs"], ["security"]])).map((a) => [...a.criteria])).toEqual([["bugs", "security"]]);
  });

  it("blocks a criterion no agent evaluates and an agent with nothing to do", () => {
    expect(problems(state(["bugs", "security"], [["bugs"]]))).toEqual(["No agent evaluates “Security”."]);
    expect(problems(state(["bugs"], [["bugs"], ["security"]]))).toEqual(["Agent 2 has nothing to evaluate."]);
    expect(problems(state([], [[]]))[0]).toMatch(/at least one/);
  });

  it("sends each agent with its reasoning level and only the chosen criteria", () => {
    expect(pickerAgents(state(["bugs"], [["bugs", "security"]]))).toEqual([{ runner: "codex", model: "o3", effort: "high", criteria: ["bugs"] }]);
  });
});

describe("code page files", () => {
  const file = (path: string, skipped: Scored["file"]["skipped"], score: number | null): Scored => ({
    file: { path, oldPath: path, status: skipped === "deleted" ? "deleted" : "modified", additions: 0, deletions: 0, skipped, parts: [] },
    index: 0,
    parts: [],
    score,
  });
  const o = (over: Partial<CodeOptions> = {}): CodeOptions => ({ lens: "all", fold: false, foldAt: 9, weakOnly: false, weakAt: 8, shown: new Map(), ...over });
  const files = [file("a.ts", null, 9), file("b.ts", null, 4), file("gone.ts", "deleted", null), file("yarn.lock", "generated", null)];

  it("hides deleted and generated files by default, and shows what the reader asks", () => {
    expect(hiddenByDefault(files[2]!.file)).toBe(true);
    expect(visibleFiles(files, o()).map((f) => f.file.path)).toEqual(["a.ts", "b.ts"]);
    expect(visibleFiles(files, o({ shown: new Map([["gone.ts", true], ["a.ts", false]]) })).map((f) => f.file.path)).toEqual(["b.ts", "gone.ts"]);
  });

  it("keeps only the files below a score when asked", () => {
    expect(visibleFiles(files, o({ weakOnly: true, weakAt: 8 })).map((f) => f.file.path)).toEqual(["b.ts"]);
  });
});
