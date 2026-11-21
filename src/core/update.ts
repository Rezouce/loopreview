import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./projects.ts";

/*
 * Vérification des mises à jour (§12) : seul `lr serve` interroge le registre npm, au plus une fois
 * par 24 h (résultat gardé dans ~/.loopreview/update.json). Les commandes des agents n'en parlent
 * jamais. Une erreur réseau n'affiche rien et ne casse rien.
 */

export const PACKAGE = "loopreview";
export const DEFAULT_REGISTRY = "https://registry.npmjs.org";
/** Délai entre deux interrogations du registre. */
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** Délai d'une interrogation. */
export const FETCH_TIMEOUT_MS = 5000;

type Env = Record<string, string | undefined>;

/* ---------- versions (semver, pré-versions comprises) ---------- */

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

/** Ordre semver : < 0 si a est plus ancienne que b. Les métadonnées de build (+…) sont ignorées. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Version invalide : ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  // Une version sans pré-version passe après ses pré-versions (1.0.0-rc.1 < 1.0.0).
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
    // Les identifiants numériques passent avant les autres, comparés en ASCII.
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** `latest` est-elle plus récente que `current` ? Faux si l'une des deux n'est pas une version. */
export function isNewer(latest: string, current: string): boolean {
  return parseVersion(latest) !== null && parseVersion(current) !== null && compareVersions(latest, current) > 0;
}

/* ---------- registre ---------- */

/** LR_NO_UPDATE_CHECK=1 désactive la vérification (toute valeur sauf vide et 0). */
export function updateCheckDisabled(env: Env): boolean {
  const v = env.LR_NO_UPDATE_CHECK?.trim();
  return !!v && v !== "0";
}

/** Adresse du registre : LR_REGISTRY_URL (tests, miroir), sinon le registre npm public. */
export function registryUrl(env: Env): string {
  return (env.LR_REGISTRY_URL?.trim() || DEFAULT_REGISTRY).replace(/\/+$/, "");
}

/**
 * Dernière version publiée (dist-tag `latest`). Rien n'est envoyé hormis la requête elle-même,
 * avec un User-Agent générique.
 */
export async function fetchLatest(opts: { env: Env; current: string; timeoutMs?: number }): Promise<string> {
  const url = `${registryUrl(opts.env)}/${PACKAGE}/latest`;
  const ms = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  const timedOut = (e: unknown) => (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json", "user-agent": `${PACKAGE}/${opts.current}` }, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new Error(timedOut(e) ? `registre : pas de réponse en ${ms / 1000} s` : `registre injoignable (${(e as Error).message})`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`registre : HTTP ${res.status}`);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(timedOut(e) ? `registre : pas de réponse en ${ms / 1000} s` : "registre : réponse illisible");
  }
  const version = (data as { version?: unknown } | null)?.version;
  if (typeof version !== "string" || !parseVersion(version)) throw new Error("registre : version absente ou invalide");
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

/** Écrit le cache ; un dossier en lecture seule n'empêche rien. */
export function writeCache(env: Env, cache: UpdateCache): void {
  try {
    const file = cacheFile(env);
    mkdirSync(configDir(env), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache, null, 1));
    renameSync(tmp, file);
  } catch {}
}

/* ---------- vérification ---------- */

export interface UpdateStatus {
  current: string;
  /** Dernière version connue du registre (null : jamais obtenue). */
  latest: string | null;
  available: boolean;
  checkedAt: string;
}

export interface CheckOptions {
  env: Env;
  current: string;
  /** Horloge (les tests l'avancent). */
  now?: () => number;
  timeoutMs?: number;
  /** Interroge le registre (par défaut : fetchLatest). */
  fetchLatest?: (opts: { env: Env; current: string; timeoutMs?: number }) => Promise<string>;
}

/**
 * Compare la version courante à la dernière publiée. Le registre n'est interrogé que si le cache a
 * plus de 24 h (ou une date dans le futur). Un échec est noté dans le cache, sans exception : la
 * dernière version connue reste, et le prochain essai attend 24 h. null : vérification désactivée.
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

/* ---------- surveillance pendant lr serve ---------- */

export interface WatcherOptions extends CheckOptions {
  /** Une nouvelle version est disponible : annoncée une fois par version. */
  announce?: (status: UpdateStatus) => void;
  /** Intervalle entre deux consultations du cache (le registre n'est interrogé qu'une fois par 24 h). */
  tickMs?: number;
}

/**
 * Vérifie au démarrage puis régulièrement tant que le serveur tourne (minuterie `unref` : elle ne
 * retient pas le processus). Les abonnés (le serveur) sont prévenus quand l'état change.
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

  /** Première vérification, puis les suivantes. La promesse se résout après la première. */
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
