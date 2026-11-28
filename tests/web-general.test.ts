import { describe, expect, it } from "vitest";
import type { ThreadTarget, ThreadView } from "../src/core/model.ts";
import { generalCardHTML, sameTarget, threadsOn } from "../web/targets.ts";
import { threadHTML, type ThreadUi } from "../web/threads.ts";

const author = { name: "reviewer", agent: true, pid: "rrrrrrrrrr" };
const thread = (id: number, status: ThreadView["status"], target: ThreadTarget = { type: "review" }): ThreadView =>
  ({
    id,
    kind: "fix",
    status,
    draft: false,
    author,
    target,
    pos: { path: "", side: "new", start: 0, end: 0, outdated: false, missing: false },
    snippet: [],
    comments: [{ id: 1, author, body: `Body of T${id}.`, at: "2026-11-27T10:00:00.000Z", draft: false }],
    createdAt: "2026-11-27T10:00:00.000Z",
  }) as unknown as ThreadView;

const ui: ThreadUi = { me: { name: "Human", agent: false }, isAuthor: false, reviewOpen: true, reply: null, shown: new Set(), manifest: null, composer: () => "" };
const COMPOSER = '<div data-composer="1"></div>';

/** The History tab's block renderer, as in the web UI: the threads on a target, then the composer if it is on it. */
const blockOf = (threads: ThreadView[], composing: ThreadTarget | null) => (target: ThreadTarget) => {
  const list = threadsOn(threads, target);
  const c = composing && sameTarget(composing, target);
  return list.length || c ? `<div class="tblock">${list.map((t) => threadHTML(t, ui)).join("")}${c ? COMPOSER : ""}</div>` : "";
};

describe("the Whole review card of the History tab", () => {
  it("shows an open thread on the whole review in full, with its reply and resolve actions", () => {
    const html = generalCardHTML(blockOf([thread(9, "open"), thread(3, "open", { type: "summary" })], null));
    expect(html).toContain('id="b-review"');
    expect(html).toContain("<h2>Whole review</h2>");
    expect(html).toContain('id="t9"');
    expect(html).toContain("Body of T9.");
    expect(html).toContain('data-act="reply"');
    expect(html).not.toContain('id="t3"');
  });

  it("folds a resolved thread to one line", () => {
    const html = generalCardHTML(blockOf([thread(4, "resolved")], null));
    expect(html).toContain("T4 resolved");
    expect(html).toContain('data-act="expand-thread"');
  });

  it("is absent with no thread on the whole review", () => {
    expect(generalCardHTML(blockOf([thread(3, "open", { type: "summary" })], null))).toBe("");
    expect(generalCardHTML(blockOf([], { type: "summary" }))).toBe("");
  });

  it("holds the composer of a new thread on the whole review", () => {
    const html = generalCardHTML(blockOf([], { type: "review" }));
    expect(html).toContain("<h2>Whole review</h2>");
    expect(html).toContain(COMPOSER);
  });
});
