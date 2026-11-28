import { describe, expect, it } from "vitest";
import type { ThreadView } from "../src/core/model.ts";
import { threadHTML, type ThreadUi } from "../web/threads.ts";

const author = { name: "reviewer", agent: true, pid: "rrrrrrrrrr" };
const resolved = {
  id: 2,
  kind: "suggestion",
  status: "resolved",
  draft: false,
  author,
  pos: { path: "tasks/README.md", side: "new", start: 71, end: 73, outdated: false, missing: false },
  snippet: [],
  comments: [{ id: 1, author, body: "Use PHP_INI_SCAN_DIR instead.", at: "2026-11-27T10:00:00.000Z", draft: false }],
  createdAt: "2026-11-27T10:00:00.000Z",
} as unknown as ThreadView;

const ui = (shown: number[]): ThreadUi => ({
  me: { name: "Human", agent: false },
  isAuthor: false,
  reviewOpen: true,
  reply: null,
  shown: new Set(shown),
  manifest: null,
  composer: () => "",
});

describe("threadHTML of a resolved thread", () => {
  it("shows a resolve that only repeats the owner's reply as its label alone", () => {
    const owner = { name: "owner", agent: true, pid: "oooooooooo" };
    const t = { ...resolved, comments: [...resolved.comments, { id: 2, author: owner, body: "Now uses PHP_INI_SCAN_DIR.", at: "2026-11-27T11:00:00.000Z", draft: false, action: "fixed" }, { id: 3, author, body: "Now uses PHP_INI_SCAN_DIR.", at: "2026-11-27T12:00:00.000Z", draft: false, action: "resolve" }, { id: 4, author, body: "Checked on PHP 8.5 too.", at: "2026-11-27T13:00:00.000Z", draft: false, action: "resolve" }] } as unknown as ThreadView;
    const html = threadHTML(t, ui([2]));
    expect(html.match(/Now uses PHP_INI_SCAN_DIR./g)).toHaveLength(1);
    expect(html).toContain("Checked on PHP 8.5 too.");
  });


  it("is folded to one line by default", () => {
    const html = threadHTML(resolved, ui([]));
    expect(html).toContain("T2 resolved");
    expect(html).toContain('data-act="expand-thread"');
  });

  it("is shown in full once its id is in shown (what a jump to the thread does)", () => {
    const html = threadHTML(resolved, ui([2]));
    expect(html).not.toContain('data-act="expand-thread"');
    expect(html).toContain("PHP_INI_SCAN_DIR");
  });
});
