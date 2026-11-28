import { describe, expect, it } from "vitest";
import type { Actor, ThreadView } from "../src/core/model.ts";
import { choiceBody, choiceDraft, choicePlan, parseChoice, viewerChoices } from "../src/core/choice.ts";

describe("A decision chosen by the human", () => {
  const me: Actor = { name: "alice", agent: false };
  const pick = (id: number, body: string, o: Partial<ThreadView> = {}) =>
    ({ id, draft: true, author: me, target: { type: "attention", index: 0 }, pos: { missing: false }, comments: [{ body }], ...o }) as unknown as ThreadView;

  it("reads the pick back from the thread's body", () => {
    expect(choiceBody(" User ")).toBe("I choose: User");
    expect(parseChoice("I choose: User")).toBe("User");
    expect(parseChoice("I choose:   ")).toBeNull();
    expect(parseChoice("Why not User?")).toBeNull();
    expect(parseChoice(undefined)).toBeNull();
  });

  it("finds only the viewer's own picks on that point: the draft, and the latest one sent", () => {
    const threads = [
      pick(1, "A plain comment"),
      pick(2, "I choose: User", { draft: false }),
      pick(3, "I choose: User", { author: { name: "bob", agent: false } }),
      pick(4, "I choose: User", { target: { type: "attention", index: 1 } }),
      pick(5, "I choose: Nobody"),
      pick(6, "I choose: Agent", { draft: false }),
    ];
    expect(viewerChoices(threads, 0, me)).toEqual({ draft: { tid: 5, text: "Nobody" }, sent: { tid: 6, text: "Agent" } });
    expect(choiceDraft(threads, 0, me)).toEqual({ tid: 5, text: "Nobody" });
    expect(viewerChoices(threads, 2, me)).toEqual({ draft: null, sent: null });
  });

  it("leaves out a pick made on a point that changed since: it answered another question", () => {
    const threads = [pick(7, "I choose: User", { pos: { missing: true } as ThreadView["pos"] }), pick(8, "I choose: Old", { draft: false, pos: { missing: true } as ThreadView["pos"] })];
    expect(viewerChoices(threads, 0, me)).toEqual({ draft: null, sent: null });
  });

  it("writes a draft for another pick, rewrites it, and removes it when the human goes back to the owner's choice", () => {
    const none = { draft: null, sent: null };
    const drafted = { draft: { tid: 7, text: "User" }, sent: null };
    expect(choicePlan(none, "User", "Agent")).toEqual({ op: "create", body: "I choose: User" });
    expect(choicePlan(none, "Agent", "Agent")).toEqual({ op: "none" });
    expect(choicePlan(drafted, "Nobody", "Agent")).toEqual({ op: "edit", tid: 7, body: "I choose: Nobody" });
    expect(choicePlan(drafted, "User", "Agent")).toEqual({ op: "none" });
    expect(choicePlan(drafted, "Agent", "Agent")).toEqual({ op: "delete", tid: 7 });
    expect(choicePlan(drafted, "   ", "Agent")).toEqual({ op: "none" });
    // No choice from the owner: any pick is the human's.
    expect(choicePlan(none, "Agent", null)).toEqual({ op: "create", body: "I choose: Agent" });
  });

  it("measures a new pick against the one already sent, not the owner's choice", () => {
    const sent = { draft: null, sent: { tid: 3, text: "User" } };
    // Picking the sent pick again changes nothing: no duplicate thread.
    expect(choicePlan(sent, "User", "Agent")).toEqual({ op: "none" });
    // Going back to the owner's choice after sending another one tells the owner, in a new draft.
    expect(choicePlan(sent, "Agent", "Agent")).toEqual({ op: "create", body: "I choose: Agent" });
    // A draft that changes the sent pick goes away when the human comes back to the sent pick.
    expect(choicePlan({ draft: { tid: 9, text: "Agent" }, sent: { tid: 3, text: "User" } }, "User", "Agent")).toEqual({ op: "delete", tid: 9 });
  });
});
