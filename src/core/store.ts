import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LocalData, Review } from "./model.ts";
import { ensureShareFields } from "./sync.ts";

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const digest = (content: string | Buffer) => createHash("sha256").update(content).digest("base64");

export class StoreError extends Error {}

export class Store {
  readonly reviewsDir: string;
  private readonly written = new Map<string, string>();

  constructor(readonly dir: string) {
    this.reviewsDir = join(dir, "reviews");
    mkdirSync(this.reviewsDir, { recursive: true });
  }

  static inGitDir(commonDir: string): Store {
    return new Store(join(commonDir, "loopreview"));
  }

  private file(id: number) {
    return join(this.reviewsDir, `${id}.json`);
  }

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
    if (r) ensureShareFields(r);
    return r;
  }

  isOwnWrite(id: number): boolean {
    const mine = this.written.get(this.file(id));
    if (mine === undefined) return false;
    try {
      return digest(readFileSync(this.file(id))) === mine;
    } catch {
      return false;
    }
  }

  findByUid(prefix: string): Review[] {
    return this.list().filter((r) => r.uid.startsWith(prefix));
  }

  private read(id: number): Review | null {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = JSON.parse(readFileSync(this.file(id), "utf8")) as Review;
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

  update<T>(id: number, fn: (r: Review) => T): T {
    return this.withLock(() => {
      const r = this.require(id);
      const res = fn(r);
      r.updatedAt = new Date().toISOString();
      this.write(this.file(id), r);
      return res;
    });
  }

  get localFile() {
    return join(this.dir, "local.json");
  }

  readLocal(): LocalData {
    try {
      const d = JSON.parse(readFileSync(this.localFile, "utf8")) as Partial<LocalData>;
      return { keys: d.keys && typeof d.keys === "object" ? d.keys : {} };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { keys: {} };
      throw e;
    }
  }

  updateLocal<T>(fn: (d: LocalData) => T): T {
    return this.withLock(() => {
      const d = this.readLocal();
      const res = fn(d);
      this.write(this.localFile, d);
      return res;
    });
  }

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
    const content = JSON.stringify(data, null, 1);
    writeFileSync(tmp, content);
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file);
        this.written.set(file, digest(content));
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
    try {
      return fn();
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
}
