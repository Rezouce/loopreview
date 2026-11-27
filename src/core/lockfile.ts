// Reads dependency lockfiles and lists the packages whose version changed between two versions of
// the file. Pure: the caller passes the full text of each side (null when the file does not exist on
// that side). A lockfile that is not recognized, or that does not parse, gives null, and the UI
// shows the raw diff as for any generated file.

import { type Bump, bumpOf, compareVersions } from "./versions.ts";

export type LockFormat = "composer" | "npm" | "yarn" | "pnpm" | "cargo" | "poetry" | "uv";

/** Package name → the versions it is locked at (several when a lockfile installs several copies). */
export type Packages = Map<string, string[]>;

export type ChangeKind = "added" | "removed" | Bump;

export interface LockChange {
  name: string;
  before: string[];
  after: string[];
  kind: ChangeKind;
  down: boolean;
}

export interface LockSummary {
  format: LockFormat;
  changes: LockChange[];
  counts: Record<ChangeKind, number>;
}

/** Riskiest first: what can break comes before what only adds or removes, then minor and patch. */
export const CHANGE_ORDER: ChangeKind[] = ["major", "other", "added", "removed", "minor", "patch"];

const FORMATS: [RegExp, LockFormat][] = [
  [/(^|\/)composer\.lock$/, "composer"],
  [/(^|\/)(package-lock|npm-shrinkwrap)\.json$/, "npm"],
  [/(^|\/)yarn\.lock$/, "yarn"],
  [/(^|\/)pnpm-lock\.yaml$/, "pnpm"],
  [/(^|\/)Cargo\.lock$/, "cargo"],
  [/(^|\/)poetry\.lock$/, "poetry"],
  [/(^|\/)uv\.lock$/, "uv"],
];

export const lockFormat = (path: string): LockFormat | null => FORMATS.find(([re]) => re.test(path))?.[1] ?? null;

function add(pkgs: Packages, name: string, version: string) {
  const list = pkgs.get(name);
  if (!list) pkgs.set(name, [version]);
  else if (!list.includes(version)) list.push(version);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function json(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

// A branch version ("dev-main", "2.x-dev") says nothing of the commit: the reference does.
const isDevVersion = (v: string) => v.startsWith("dev-") || v.endsWith("-dev");

function parseComposer(text: string): Packages | null {
  const doc = json(text);
  if (!doc || !Array.isArray(doc.packages)) return null;
  const pkgs: Packages = new Map();
  for (const list of [doc.packages, doc["packages-dev"] ?? []]) {
    if (!Array.isArray(list)) return null;
    for (const p of list) {
      if (!isObject(p) || typeof p.name !== "string" || typeof p.version !== "string") return null;
      const ref = isObject(p.source) && typeof p.source.reference === "string" ? p.source.reference : null;
      add(pkgs, p.name, isDevVersion(p.version) && ref ? `${p.version} (${ref.slice(0, 7)})` : p.version);
    }
  }
  return pkgs;
}

// package-lock.json v2 and v3 list every installed copy under "packages", keyed by its path.
function parseNpm(text: string): Packages | null {
  const doc = json(text);
  if (!doc || typeof doc.lockfileVersion !== "number" || doc.lockfileVersion < 2 || !isObject(doc.packages)) return null;
  const pkgs: Packages = new Map();
  for (const [path, p] of Object.entries(doc.packages)) {
    if (!path || !isObject(p) || p.link === true) continue;
    if (typeof p.version !== "string") continue;
    const at = path.lastIndexOf("node_modules/");
    const name = typeof p.name === "string" ? p.name : at >= 0 ? path.slice(at + "node_modules/".length) : path;
    add(pkgs, name, p.version);
  }
  return pkgs;
}

const nameOfSpec = (spec: string) => {
  const at = spec.indexOf("@", 1);
  return at > 0 ? spec.slice(0, at) : null;
};

// yarn.lock, classic (`version "1.2.3"`) and berry (`version: 1.2.3`): an unindented header lists
// the specs that resolve to the entry, and its `version` line follows, indented by two spaces.
function parseYarn(text: string): Packages | null {
  const pkgs: Packages = new Map();
  let names: string[] = [];
  let entries = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      if (!line.endsWith(":")) return null;
      entries++;
      const specs = line.slice(0, -1).replace(/"/g, "").split(/,\s*/);
      names = specs.includes("__metadata") || specs.some((s) => s.includes("@workspace:")) ? [] : specs.map(nameOfSpec).filter((n): n is string => !!n);
      continue;
    }
    const m = /^ {2}version:? "?([^"\s]+)"?$/.exec(line);
    if (m && names.length) {
      for (const n of new Set(names)) add(pkgs, n, m[1]!);
      names = [];
    }
  }
  return entries || !text.trim() ? pkgs : null;
}

// pnpm-lock.yaml: the keys of the top-level `packages:` map. v5 writes `/name/1.2.3_peer@1.0.0`,
// v6 `/name@1.2.3(peer@1.0.0)`, v9 `name@1.2.3`.
function parsePnpm(text: string): Packages | null {
  const lines = text.split(/\r?\n/);
  const lv = /^lockfileVersion:\s*['"]?(\d+)/m.exec(text);
  if (!lv) return null;
  const slashForm = Number(lv[1]) < 6;
  const pkgs: Packages = new Map();
  let inPackages = false;
  for (const line of lines) {
    if (/^\S/.test(line)) {
      inPackages = /^packages:\s*$/.test(line);
      continue;
    }
    if (!inPackages) continue;
    const m = /^ {2}(['"]?)(.+?)\1:\s*$/.exec(line);
    if (!m) continue;
    let key = m[2]!.replace(/^\//, "");
    let name: string | null;
    let version: string;
    if (slashForm) {
      const cut = key.lastIndexOf("/");
      if (cut <= 0) continue;
      name = key.slice(0, cut);
      version = key.slice(cut + 1).split("_")[0]!;
    } else {
      key = key.replace(/\(.*$/, "");
      name = nameOfSpec(key);
      if (!name) continue;
      version = key.slice(name.length + 1);
    }
    add(pkgs, name, version);
  }
  return pkgs;
}

// Cargo.lock, poetry.lock and uv.lock: one `[[package]]` table per package with `name` and `version`.
function parseTomlPackages(text: string): Packages | null {
  const pkgs: Packages = new Map();
  let inPackage = false;
  let name: string | null = null;
  let version: string | null = null;
  const flush = () => {
    if (name && version) add(pkgs, name, version);
    name = version = null;
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      flush();
      inPackage = /^\[\[package\]\]\s*$/.test(line);
      continue;
    }
    if (!inPackage) continue;
    const m = /^(name|version)\s*=\s*"([^"]*)"\s*$/.exec(line);
    if (m) {
      if (m[1] === "name") name = m[2]!;
      else version = m[2]!;
    }
  }
  flush();
  return pkgs.size || !/\[\[package\]\]/.test(text) ? pkgs : null;
}

const PARSERS: Record<LockFormat, (text: string) => Packages | null> = {
  composer: parseComposer,
  npm: parseNpm,
  yarn: parseYarn,
  pnpm: parsePnpm,
  cargo: parseTomlPackages,
  poetry: parseTomlPackages,
  uv: parseTomlPackages,
};

export const parseLockfile = (format: LockFormat, text: string): Packages | null => PARSERS[format](text);

const byVersion = (a: string, b: string) => compareVersions(a, b) ?? a.localeCompare(b);
const highest = (list: string[]) => [...list].sort(byVersion).at(-1)!;

/** The packages whose locked versions differ, riskiest first, then by name. */
export function diffPackages(before: Packages, after: Packages): LockChange[] {
  const changes: LockChange[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const b = [...(before.get(name) ?? [])].sort(byVersion);
    const a = [...(after.get(name) ?? [])].sort(byVersion);
    const gone = b.filter((v) => !a.includes(v));
    const come = a.filter((v) => !b.includes(v));
    if (!gone.length && !come.length) continue;
    let kind: ChangeKind;
    let down = false;
    if (!b.length) kind = "added";
    else if (!a.length) kind = "removed";
    else if (!gone.length || !come.length) kind = "other";
    else ({ bump: kind, down } = bumpOf(highest(gone), highest(come)));
    changes.push({ name, before: b, after: a, kind, down });
  }
  const rank = (k: ChangeKind) => CHANGE_ORDER.indexOf(k);
  return changes.sort((x, y) => rank(x.kind) - rank(y.kind) || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

// A side committed in the middle of a merge: the line parsers would read past the markers.
const CONFLICT = /^(<{7}|={7}|>{7})( |$)/m;

/**
 * The summary of a lockfile's changes, or null when the path is not a known lockfile, or a side does
 * not parse or holds merge conflict markers.
 */
export function summarizeLock(path: string, before: string | null, after: string | null): LockSummary | null {
  const format = lockFormat(path);
  if (!format) return null;
  if ([before, after].some((t) => t !== null && CONFLICT.test(t))) return null;
  const empty: Packages = new Map();
  const b = before === null ? empty : parseLockfile(format, before);
  const a = after === null ? empty : parseLockfile(format, after);
  if (!b || !a) return null;
  const changes = diffPackages(b, a);
  const counts = Object.fromEntries(CHANGE_ORDER.map((k) => [k, 0])) as Record<ChangeKind, number>;
  for (const c of changes) counts[c.kind]++;
  return { format, changes, counts };
}
