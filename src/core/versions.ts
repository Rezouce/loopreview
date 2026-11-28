// How far apart two versions of a package are, read the way package managers write them:
// "1.2.3", "v1.2.3", "1.2", "1.2.3.4", "1.2.3-beta.1", "1.2.3+build". Anything else
// (branches like "dev-main", git hashes, "3.x-dev") cannot be ranked and is "other".

export type Bump = "major" | "minor" | "patch" | "other";

export interface ParsedVersion {
  nums: number[];
  pre: string;
}

const VERSION = /^[vV]?(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(v: string): ParsedVersion | null {
  const m = VERSION.exec(v.trim());
  if (!m) return null;
  const nums = m[1]!.split(".").map(Number);
  while (nums.length < 3) nums.push(0);
  return { nums, pre: m[2] ?? "" };
}

const preParts = (pre: string) => pre.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p));

function comparePre(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const x = preParts(a);
  const y = preParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i];
    const q = y[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p - q;
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** Orders two versions; null when either cannot be read. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return Math.sign(comparePre(x.pre, y.pre));
}

/**
 * The kind of change from one version to the next: the first number that differs gives major,
 * minor or patch (a fourth number counts as a patch). A change of pre-release alone, or a version
 * that cannot be read, is "other". `down` is set when the new version is older.
 */
export function bumpOf(from: string, to: string): { bump: Bump; down: boolean } {
  const x = parseVersion(from);
  const y = parseVersion(to);
  const order = compareVersions(from, to);
  if (!x || !y || order === null) return { bump: "other", down: false };
  const down = order > 0;
  const len = Math.max(x.nums.length, y.nums.length);
  let i = 0;
  while (i < len && (x.nums[i] ?? 0) === (y.nums[i] ?? 0)) i++;
  if (i === len) i = -1;
  const bump: Bump = i === 0 ? "major" : i === 1 ? "minor" : i >= 2 ? "patch" : "other";
  return { bump, down };
}
