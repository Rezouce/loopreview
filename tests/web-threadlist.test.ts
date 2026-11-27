import { describe, expect, it } from "vitest";
import type { Actor, Participant, ThreadView } from "../src/core/model.ts";
import { orderThreads, readThreadFilter, saveThreadFilter, threadListHTML, threadTitle, waitsForViewer } from "../web/threadlist.ts";

const owner: Actor = { name: "owner", agent: true, pid: "oooooooooo" };
const reviewer: Actor = { name: "reviewer", agent: true, pid: "rrrrrrrrrr" };
const human: Actor = { name: "Human", agent: false };
const participants = [
  { pid: owner.pid, role: "owner", name: "owner", agent: true, joinedAt: "" },
  { pid: reviewer.pid, role: "reviewer", name: "reviewer", agent: true, joinedAt: "" },
] as Participant[];

let at = 0;
const c = (author: Actor, body = "", draft = false) => ({ id: ++at, author, body, at: "2026-11-27T10:00:00.000Z", draft });
const thread = (id: number, status: ThreadView["status"], author: Actor, comments = [c(author, `Body of ${id}.`)], extra: Partial<ThreadView> = {}) =>
  ({
    id,
    kind: "fix",
    status,
    draft: false,
    author,
    pos: { path: "src/a.ts", side: "new", start: 10 + id, end: 10 + id, outdated: false, missing: false },
    snippet: [],
    comments,
    createdAt: "2026-11-27T10:00:00.000Z",
    ...extra,
  }) as unknown as ThreadView;

describe("orderThreads", () => {
  it("puts disputed, open, fixed then resolved, by id within a status, and leaves drafts out", () => {
    const list = [
      thread(1, "resolved", reviewer),
      thread(2, "open", reviewer),
      thread(3, "fixed", reviewer),
      thread(4, "disputed", reviewer),
      thread(5, "open", reviewer, undefined, { draft: true }),
      thread(6, "open", human),
    ];
    expect(orderThreads(list).map((t) => t.id)).toEqual([4, 2, 6, 3, 1]);
  });
});

describe("threadTitle", () => {
  it("keeps the first sentence", () => {
    expect(threadTitle("Document `var/share` in the deployment. It is needed by the cache.")).toBe("Document var/share in the deployment");
  });
  it("strips markdown and skips code blocks and blank lines", () => {
    expect(threadTitle("\n```php\n$x = 1;\n```\n## **Alternative**: use [PHP_INI_SCAN_DIR](https://php.net) instead")).toBe(
      "Alternative: use PHP_INI_SCAN_DIR instead",
    );
    expect(threadTitle("- *Why* not __cache__ it?\nSecond line")).toBe("Why not cache it?");
  });
  it("skips tilde fences and fences longer than three characters", () => {
    expect(threadTitle("~~~\ncode\n~~~\nReal text.")).toBe("Real text");
    expect(threadTitle("````md\n```\ninner\n```\n````\nAfter the block.")).toBe("After the block");
    expect(threadTitle("```\nnever closed\nstill code")).toBe("");
  });
  it("reads Windows line endings and takes inline triple backticks as code, not a fence", () => {
    expect(threadTitle("```\r\ncode\r\n```\r\nWin text.")).toBe("Win text");
    expect(threadTitle("```ts x``` is wrong. More.")).toBe("ts x is wrong");
  });
  it("does not cut on a common abbreviation", () => {
    expect(threadTitle("Use e.g. foo here. Then more.")).toBe("Use e.g. foo here");
    expect(threadTitle("Cache, logs, etc. are kept. Second.")).toBe("Cache, logs, etc. are kept");
  });
  it("does not cut on a dot inside a word or a path", () => {
    expect(threadTitle("README.md says v1.2 but the code uses v2")).toBe("README.md says v1.2 but the code uses v2");
  });
  it("shortens a long sentence with an ellipsis", () => {
    const t = threadTitle("word ".repeat(40), 20);
    expect(t.length).toBe(20);
    expect(t.endsWith("…")).toBe(true);
  });
  it("is empty when there is no text", () => {
    expect(threadTitle("```\ncode only\n```")).toBe("");
  });
});

describe("waitsForViewer", () => {
  const answered = thread(1, "open", human, [c(human, "Why?"), c(owner, "Because.")]);
  const fixed = thread(2, "fixed", reviewer);
  const open = thread(3, "open", reviewer);
  const disputed = thread(4, "disputed", reviewer);
  const resolved = thread(5, "resolved", human);
  const threads = [answered, fixed, open, disputed, resolved];
  const ids = (me: Actor) => threads.filter(waitsForViewer({ participants, threads }, me)).map((t) => t.id);

  it("for a human: their threads the owner answered, and every disputed thread", () => {
    expect(ids(human)).toEqual([1, 4]);
  });
  it("for the owner: the open threads it has not answered", () => {
    expect(ids(owner)).toEqual([3]);
  });
  it("for a reviewer agent: its threads marked fixed, not the disputed ones", () => {
    expect(ids(reviewer)).toEqual([2]);
  });
});

describe("the remembered filter", () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
  };
  it("is kept per viewer", () => {
    const s = store();
    saveThreadFilter(human, "waiting", () => s);
    expect(readThreadFilter(human, () => s)).toBe("waiting");
    expect(readThreadFilter({ name: "Other", agent: false }, () => s)).toBe("all");
  });
  it("falls back to all when storage throws or holds junk", () => {
    const broken = () => {
      throw new Error("blocked");
    };
    expect(readThreadFilter(human, broken)).toBe("all");
    expect(() => saveThreadFilter(human, "open", broken)).not.toThrow();
    const s = store();
    s.setItem("loopreview.threadFilter.Human", "nope");
    expect(readThreadFilter(human, () => s)).toBe("all");
  });
});

describe("threadListHTML", () => {
  const base = { participants, me: human, manifest: null, filter: "all" as const, showResolved: false };
  const rows = (html: string) => [...html.matchAll(/data-act="jump" data-tid="(\d+)"/g)].map((m) => Number(m[1]));

  it("shows one jump row per thread, with its place and replies, and no chip for an empty status", () => {
    const html = threadListHTML({ ...base, threads: [thread(2, "resolved", reviewer, [c(reviewer, "Use X."), c(owner, "Done")]), thread(1, "resolved", reviewer, undefined, { target: { type: "attention", index: 0 } })] });
    expect(rows(html)).toEqual([1, 2]);
    expect(html).toContain("Attention point 1");
    expect(html).toContain("src/a.ts:12");
    expect(html).toContain("↩ 1");
    expect(html).not.toContain('data-filter="open"');
    expect(html).not.toContain('class="tfold"');
  });

  it("folds resolved threads past a few, and unfolds them", () => {
    const threads = [1, 2, 3, 4].map((id) => thread(id, "resolved", reviewer)).concat(thread(9, "open", reviewer));
    const folded = threadListHTML({ ...base, threads });
    expect(rows(folded)).toEqual([9]);
    expect(folded).toContain("4 resolved");
    expect(rows(threadListHTML({ ...base, threads, showResolved: true }))).toEqual([9, 1, 2, 3, 4]);
    expect(rows(threadListHTML({ ...base, threads, filter: "resolved" }))).toEqual([1, 2, 3, 4]);
  });

  it("filters to what waits for the viewer, and marks those rows", () => {
    const threads = [thread(1, "open", reviewer), thread(2, "disputed", reviewer)];
    const html = threadListHTML({ ...base, threads, filter: "waiting" });
    expect(rows(html)).toEqual([2]);
    expect(html).toContain("waiting for you");
    expect(threadListHTML({ ...base, threads: [thread(1, "open", reviewer)], filter: "waiting" })).toContain("Nothing waits for you.");
  });

  it("escapes the title", () => {
    expect(threadListHTML({ ...base, threads: [thread(1, "open", reviewer, [c(reviewer, "<img src=x>")])] })).not.toContain("<img");
  });
});
