import { describe, expect, it } from "vitest";
import type { Actor, ThreadView } from "../src/core/model.ts";
import { choiceBody, choiceDraft, choicePlan, parseChoice } from "../src/core/choice.ts";

describe("A decision chosen by the human", () => {
  const me: Actor = { name: "alice", agent: false };
  const draft = (id: number, body: string, o: Partial<ThreadView> = {}) =>
    ({ id, draft: true, author: me, target: { type: "attention", index: 0 }, comments: [{ body }], ...o }) as unknown as ThreadView;

  it("reads the pick back from the draft's body", () => {
    expect(choiceBody(" User ")).toBe("I choose: User");
    expect(parseChoice("I choose: User")).toBe("User");
    expect(parseChoice("I choose:   ")).toBeNull();
    expect(parseChoice("Why not User?")).toBeNull();
    expect(parseChoice(undefined)).toBeNull();
  });

  it("finds only the viewer's own choice draft on that point", () => {
    const threads = [
      draft(1, "A plain comment"),
      draft(2, "I choose: User", { draft: false }),
      draft(3, "I choose: User", { author: { name: "bob", agent: false } }),
      draft(4, "I choose: User", { target: { type: "attention", index: 1 } }),
      draft(5, "I choose: Nobody"),
    ];
    expect(choiceDraft(threads, 0, me)).toEqual({ tid: 5, text: "Nobody" });
    expect(choiceDraft(threads, 2, me)).toBeNull();
  });

  it("writes a draft for another pick, rewrites it, and removes it when the human goes back to the owner's choice", () => {
    expect(choicePlan(null, "User", "Agent")).toEqual({ op: "create", body: "I choose: User" });
    expect(choicePlan(null, "Agent", "Agent")).toEqual({ op: "none" });
    expect(choicePlan({ tid: 7, text: "User" }, "Nobody", "Agent")).toEqual({ op: "edit", tid: 7, body: "I choose: Nobody" });
    expect(choicePlan({ tid: 7, text: "User" }, "User", "Agent")).toEqual({ op: "none" });
    expect(choicePlan({ tid: 7, text: "User" }, "Agent", "Agent")).toEqual({ op: "delete", tid: 7 });
    expect(choicePlan({ tid: 7, text: "User" }, "   ", "Agent")).toEqual({ op: "none" });
    // No choice from the owner: any pick is the human's.
    expect(choicePlan(null, "Agent", null)).toEqual({ op: "create", body: "I choose: Agent" });
  });
});
