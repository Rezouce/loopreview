import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Review } from "../src/core/model.ts";
import { Store } from "../src/core/store.ts";

let dir: string;
let store: Store;
const file = (id: number) => join(store.reviewsDir, `${id}.json`);

function oldReview(id: number) {
  const author = { name: "codex", agent: true };
  const at = "2026-01-02T03:04:05.000Z";
  return {
    id,
    title: "Old review",
    description: "",
    base: "main",
    head: "feat",
    author,
    state: "open",
    maxRounds: 5,
    createdAt: at,
    updatedAt: at,
    revisions: [{ n: 1, head: "1".repeat(40), base: "0".repeat(40), at }],
    threads: [
      {
        id: 1, path: "a.ts", side: "new", start: 1, end: 1, revision: 1, sha: "1".repeat(40), snippet: [], kind: "fix", status: "open", draft: false, author,
        comments: [{ id: 1, author, body: "x", at, draft: false }],
        createdAt: at,
      },
    ],
    rounds: [{ id: 2, author, role: "reviewer", verdict: "comment", body: "", at, revision: 1, threadIds: [1], commentRefs: [] }],
    viewed: {},
    nextId: 3,
  };
}

const uids = (r: Review) => [r.uid, r.threads[0]!.uid, r.threads[0]!.comments[0]!.uid, r.rounds[0]!.uid];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lr-store-"));
  store = new Store(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Store", () => {
  it("reads a review saved before sharing without writing, and saves the same uids on the next write", () => {
    writeFileSync(file(1), JSON.stringify(oldReview(1)));
    const before = readFileSync(file(1), "utf8");
    const first = store.get(1)!;
    for (const u of uids(first)) expect(u).toMatch(/^[a-z2-7]{10}$/);
    expect(new Set(uids(first)).size).toBe(4);
    expect(first.shared).toEqual({ head: "feat", base: "main" });
    expect(uids(store.list()[0]!)).toEqual(uids(first));
    expect(uids(new Store(dir).get(1)!)).toEqual(uids(first));
    expect(readFileSync(file(1), "utf8")).toBe(before);

    store.update(1, (r) => (r.title = "Renamed"));
    const saved = JSON.parse(readFileSync(file(1), "utf8")) as Review;
    expect(uids(saved)).toEqual(uids(first));
    expect(uids(store.get(1)!)).toEqual(uids(first));
  });

  it("gives two old reviews different uids", () => {
    writeFileSync(file(1), JSON.stringify(oldReview(1)));
    writeFileSync(file(2), JSON.stringify(oldReview(2)));
    expect(store.get(1)!.uid).not.toBe(store.get(2)!.uid);
  });

  it("reads while another process holds the lock", () => {
    writeFileSync(file(1), JSON.stringify(oldReview(1)));
    mkdirSync(join(dir, ".lock"));
    const started = Date.now();
    expect(store.get(1)!.uid).toMatch(/^[a-z2-7]{10}$/);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("tells its own last write from a write of the same size by another process", () => {
    writeFileSync(file(1), JSON.stringify(oldReview(1)));
    expect(store.isOwnWrite(1)).toBe(false);
    store.update(1, (r) => (r.title = "Title A"));
    expect(store.isOwnWrite(1)).toBe(true);
    const size = statSync(file(1)).size;
    new Store(dir).update(1, (r) => (r.title = "Title B"));
    expect(statSync(file(1)).size).toBe(size);
    expect(store.isOwnWrite(1)).toBe(false);
    store.update(1, (r) => (r.title = "Title C"));
    expect(store.isOwnWrite(1)).toBe(true);
    expect(store.isOwnWrite(2)).toBe(false);
  });
});
