import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commonDir } from "./git.ts";
import type { LocalData, Review } from "./model.ts";
import { ensureShareFields } from "./sync.ts";

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export class StoreError extends Error {}

/**
 * Review storage in <git-common-dir>/loopreview: never versioned, never pushed, shared between
 * worktrees. Every write happens under a lock (several agents can write at the same time) and
 * then through an atomic rename.
 */
export class Store {
  readonly reviewsDir: string;
  /** True during a write under the lock (the lock is not reentrant). */
  private locked = false;

  constructor(readonly dir: string) {
    this.reviewsDir = join(dir, "reviews");
    mkdirSync(this.reviewsDir, { recursive: true });
  }

  static forRepo(cwd: string): Store {
    return new Store(join(commonDir(cwd), "loopreview"));
  }

  private file(id: number) {
    return join(this.reviewsDir, `${id}.json`);
  }

  /** Manifest media of a review, named by media id. */
  mediaDir(id: number) {
    return join(this.dir, "media", String(id));
  }

  list(): Review[] {
    const ids = readdirSync(this.reviewsDir)
      .map((f) => /^(\d+)\.json$/.exec(f)?.[1])
      .filter((x): x is string => !!x)
      .map(Number)
      .sort((a, b) => b - a);
    return ids.map((id) => this.get(id)).filter((r): r is Review => !!r);
  }

  get(id: number): Review | null {
    const r = this.read(id);
    if (!r || !ensureShareFields(r)) return r;
    // Review saved before sharing existed: its uids are drawn once and saved right away, otherwise
    // two reads would give two different uids. Under the lock, the write in progress takes care of it.
    if (this.locked) return r;
    return this.withLock(() => {
      const fresh = this.read(id);
      if (!fresh) return null;
      if (ensureShareFields(fresh)) this.write(this.file(id), fresh);
      return fresh;
    });
  }

  /** Reviews whose uid starts with `prefix`. */
  findByUid(prefix: string): Review[] {
    return this.list().filter((r) => r.uid.startsWith(prefix));
  }

  private read(id: number): Review | null {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = JSON.parse(readFileSync(this.file(id), "utf8")) as Review;
        // Reviews saved before manifests, before participants.
        r.manifests ??= [];
        r.participants ??= [];
        return r;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return null;
        if (attempt >= 5) throw e;
        sleep(20);
      }
    }
  }

  require(id: number): Review {
    const r = this.get(id);
    if (!r) throw new StoreError(`Review #${id} not found.`);
    return r;
  }

  create(make: (id: number) => Review): Review {
    return this.withLock(() => {
      const metaFile = join(this.dir, "meta.json");
      let next = 1;
      try {
        next = JSON.parse(readFileSync(metaFile, "utf8")).nextReviewId ?? 1;
      } catch {}
      const existing = this.list().map((r) => r.id);
      if (existing.length) next = Math.max(next, Math.max(...existing) + 1);
      const review = make(next);
      this.write(metaFile, { nextReviewId: next + 1 });
      this.write(this.file(next), review);
      return review;
    });
  }

  /** Reads, modifies and rewrites a review under the lock. */
  update<T>(id: number, fn: (r: Review) => T): T {
    return this.withLock(() => {
      const r = this.require(id);
      const res = fn(r);
      r.updatedAt = new Date().toISOString();
      this.write(this.file(id), r);
      return res;
    });
  }

  /* ---------- local.json: keys and contacts of this machine's participants ---------- */

  get localFile() {
    return join(this.dir, "local.json");
  }

  /** Participant keys created on this machine (never shared). */
  readLocal(): LocalData {
    try {
      const d = JSON.parse(readFileSync(this.localFile, "utf8")) as Partial<LocalData>;
      return { keys: d.keys && typeof d.keys === "object" ? d.keys : {} };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { keys: {} };
      throw e;
    }
  }

  /** Reads, modifies and rewrites local.json, under the same lock as the reviews. */
  updateLocal<T>(fn: (d: LocalData) => T): T {
    return this.withLock(() => {
      const d = this.readLocal();
      const res = fn(d);
      this.write(this.localFile, d);
      return res;
    });
  }

  /** Like update, but only writes if `fn` returns true (nothing to merge: the review stays untouched). */
  modify(id: number, fn: (r: Review) => boolean): boolean {
    return this.withLock(() => {
      const r = this.require(id);
      if (!fn(r)) return false;
      r.updatedAt = new Date().toISOString();
      this.write(this.file(id), r);
      return true;
    });
  }

  private write(file: string, data: unknown) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 1));
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file);
        return;
      } catch (e) {
        if (attempt >= 20) {
          rmSync(tmp, { force: true });
          throw e;
        }
        sleep(25);
      }
    }
  }

  private withLock<T>(fn: () => T): T {
    const lock = join(this.dir, ".lock");
    const started = Date.now();
    for (;;) {
      try {
        mkdirSync(lock);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        try {
          if (Date.now() - statSync(lock).mtimeMs > 15_000) {
            rmSync(lock, { recursive: true, force: true });
            continue;
          }
        } catch {}
        if (Date.now() - started > 10_000) throw new StoreError(`The storage is locked (${lock}).`);
        sleep(15 + Math.random() * 20);
      }
    }
    this.locked = true;
    try {
      return fn();
    } finally {
      this.locked = false;
      rmSync(lock, { recursive: true, force: true });
    }
  }
}
