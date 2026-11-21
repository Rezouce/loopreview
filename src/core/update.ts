import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./projects.ts";

/*
 * Update check: only `lr serve` queries the npm registry, at most once every 24 h (result kept in
 * ~/.loopreview/update.json). Agent commands never mention it. A network error shows nothing and
 * breaks nothing.
 */

export const PACKAGE = "loopreview";
export const DEFAULT_REGISTRY = "https://registry.npmjs.org";
/** Delay between two registry queries. */
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** Timeout of one query. */
export const FETCH_TIMEOUT_MS = 5000;

type Env = Record<string, string | undefined>;

/* ---------- versions (semver, pre-releases included) ---------- */

interface Semver {
  core: [number, number, number];
  pre: string[];
}

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseVersion(v: string): Semver | null {
  const m = SEMVER.exec(v.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

/** Semver order: < 0 if a is older than b. Build metadata (+…) is ignored. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Invalid version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  // A version without a pre-release comes after its pre-releases (1.0.0-rc.1 < 1.0.0).
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    // Numeric identifiers come before the others, which are compared in ASCII.
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** Is `latest` newer than `current`? False if either one is not a version. */
export function isNewer(latest: string, current: string): boolean {
  return parseVersion(latest) !== null && parseVersion(current) !== null && compareVersions(latest, current) > 0;
}

/* ---------- registry ---------- */

/** LR_NO_UPDATE_CHECK=1 turns the check off (any value except empty and 0). */
export function updateCheckDisabled(env: Env): boolean {
  const v = env.LR_NO_UPDATE_CHECK?.trim();
  return !!v && v !== "0";
}

/** Registry URL: LR_REGISTRY_URL (tests, mirror), otherwise the public npm registry. */
export function registryUrl(env: Env): string {
  return (env.LR_REGISTRY_URL?.trim() || DEFAULT_REGISTRY).replace(/\/+$/, "");
}

/**
 * Latest published version (dist-tag `latest`). Nothing is sent besides the request itself, with a
 * generic User-Agent.
 */
export async function fetchLatest(opts: { env: Env; current: string; timeoutMs?: number }): Promise<string> {
  const url = `${registryUrl(opts.env)}/${PACKAGE}/latest`;
  const ms = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  const timedOut = (e: unknown) => (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json", "user-agent": `${PACKAGE}/${opts.current}` }, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new Error(timedOut(e) ? `registry: no response within ${ms / 1000} s` : `registry unreachable (${(e as Error).message})`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`registry: HTTP ${res.status}`);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(timedOut(e) ? `registry: no response within ${ms / 1000} s` : "registry: unreadable response");
  }
  const version = (data as { version?: unknown } | null)?.version;
  if (typeof version !== "string" || !parseVersion(version)) throw new Error("registry: missing or invalid version");
  return version;
}

/* ---------- cache (~/.loopreview/update.json) ---------- */

export interface UpdateCache {
  checkedAt: string;
  latest: string | null;
  error?: string;
}

export function cacheFile(env: Env): string {
  return join(configDir(env), "update.json");
}

export function readCache(env: Env): UpdateCache | null {
  try {
    const d = JSON.parse(readFileSync(cacheFile(env), "utf8")) as Partial<UpdateCache>;
    if (typeof d.checkedAt !== "string" || Number.isNaN(Date.parse(d.checkedAt))) return null;
    const latest = typeof d.latest === "string" && parseVersion(d.latest) ? d.latest : null;
    return { checkedAt: d.checkedAt, latest, ...(typeof d.error === "string" ? { error: d.error } : {}) };
  } catch {
    return null;
  }
}

/** Writes the cache; a read-only folder stops nothing. */
export function writeCache(env: Env, cache: UpdateCache): void {
  try {
    const file = cacheFile(env);
    mkdirSync(configDir(env), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache, null, 1));
    renameSync(tmp, file);
  } catch {}
}

/* ---------- check ---------- */

export interface UpdateStatus {
  current: string;
  /** Latest version known from the registry (null: never obtained). */
  latest: string | null;
  available: boolean;
  checkedAt: string;
}

export interface CheckOptions {
  env: Env;
  current: string;
  /** Clock (tests move it forward). */
  now?: () => number;
  timeoutMs?: number;
  /** Queries the registry (default: fetchLatest). */
  fetchLatest?: (opts: { env: Env; current: string; timeoutMs?: number }) => Promise<string>;
}

/**
 * Compares the current version with the latest published one. The registry is only queried if the
 * cache is older than 24 h (or dated in the future). A failure is recorded in the cache, without
 * throwing: the latest known version stays, and the next attempt waits 24 h. null: check turned off.
 */
export async function checkForUpdate(opts: CheckOptions): Promise<UpdateStatus | null> {
  if (updateCheckDisabled(opts.env)) return null;
  const now = (opts.now ?? Date.now)();
  let cache = readCache(opts.env);
  const age = cache ? now - Date.parse(cache.checkedAt) : -1;
  if (!cache || age < 0 || age >= CHECK_EVERY_MS) {
    const checkedAt = new Date(now).toISOString();
    try {
      const latest = await (opts.fetchLatest ?? fetchLatest)({ env: opts.env, current: opts.current, timeoutMs: opts.timeoutMs });
      cache = { checkedAt, latest };
    } catch (e) {
      cache = { checkedAt, latest: cache?.latest ?? null, error: (e as Error).message || String(e) };
    }
    writeCache(opts.env, cache);
  }
  return { current: opts.current, latest: cache.latest, available: cache.latest !== null && isNewer(cache.latest, opts.current), checkedAt: cache.checkedAt };
}

/* ---------- watching while lr serve runs ---------- */

export interface WatcherOptions extends CheckOptions {
  /** A new version is available: announced once per version. */
  announce?: (status: UpdateStatus) => void;
  /** Interval between two cache reads (the registry is only queried once every 24 h). */
  tickMs?: number;
}

/**
 * Checks at startup, then regularly while the server runs (`unref` timer: it does not keep the
 * process alive). Subscribers (the server) are notified when the state changes.
 */
export class UpdateWatcher {
  private current: UpdateStatus | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private announced: string | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly opts: WatcherOptions) {}

  status(): UpdateStatus | null {
    return this.current;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** First check, then the following ones. The promise resolves after the first. */
  start(): Promise<void> {
    if (!this.timer) {
      this.timer = setInterval(() => void this.check(), this.opts.tickMs ?? 60 * 60 * 1000);
      this.timer.unref();
    }
    return this.check();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  check(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  private async run() {
    let next: UpdateStatus | null;
    try {
      next = await checkForUpdate(this.opts);
    } catch {
      return;
    }
    if (!next) return;
    const changed = !this.current || this.current.latest !== next.latest || this.current.available !== next.available;
    this.current = next;
    if (next.available && next.latest !== this.announced) {
      this.announced = next.latest;
      try {
        this.opts.announce?.(next);
      } catch {}
    }
    if (changed) for (const fn of this.listeners) fn();
  }
}
