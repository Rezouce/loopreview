import { CHECK_HOWS, type CheckHow, type RoundCheck } from "./model.ts";

// What a reviewer checked and how, as a short list in their round (ADR 0025). The round's body says it in prose;
// the list lets a human see at a glance whether anyone ran the tests or opened the UI. Pure: used by the CLI,
// the snapshots and the web UI (ADR 0013).

export const CHECKS_MAX = 12;
export const CHECK_TEXT_MAX = 200;

export const CHECK_HOW_LABEL: Record<CheckHow, string> = { read: "read", ran: "ran", browser: "browser", measured: "measured" };

/** What each way of checking means, for errors and help. */
export const CHECK_HOW_HINT: Record<CheckHow, string> = {
  read: "read the code or the docs",
  ran: "ran a command, a script or the tests",
  browser: "drove the UI in a browser",
  measured: "measured time, memory or size",
};

export interface CheckIssue {
  path: string;
  message: string;
}

const show = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const HOW_SYNTAX = CHECK_HOWS.join(", ");

/** Validates a round's `checks`: every error with its JSON path, and the checks when there is none. */
export function parseChecks(raw: unknown, path = "checks"): { checks: RoundCheck[]; issues: CheckIssue[] } {
  const issues: CheckIssue[] = [];
  const checks: RoundCheck[] = [];
  if (raw === undefined) return { checks, issues };
  if (!Array.isArray(raw)) return { checks, issues: [{ path, message: `expected a list of {"how", "what", "result"} (got: ${show(raw)})` }] };
  if (raw.length > CHECKS_MAX) issues.push({ path, message: `expected at most ${CHECKS_MAX} checks (got ${raw.length}): group the small ones` });
  raw.forEach((x, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(x)) return issues.push({ path: p, message: 'expected an object: {"how": "ran", "what": "…", "result": "…"}' });
    const before = issues.length;
    for (const k of Object.keys(x)) if (!["how", "what", "result"].includes(k)) issues.push({ path: `${p}.${k}`, message: "unknown field (expected: how, what, result)" });
    if (x.how === undefined) issues.push({ path: `${p}.how`, message: `required: ${HOW_SYNTAX}` });
    else if (!CHECK_HOWS.includes(x.how as CheckHow)) {
      issues.push({ path: `${p}.how`, message: `expected one of: ${CHECK_HOWS.map((h) => `${h} (${CHECK_HOW_HINT[h]})`).join(", ")} (got: ${show(x.how)})` });
    }
    const what = text(x.what, `${p}.what`, true, issues);
    const result = text(x.result, `${p}.result`, false, issues);
    if (issues.length === before) checks.push({ how: x.how as CheckHow, what: what!, ...(result ? { result } : {}) });
  });
  return { checks: issues.length ? [] : checks, issues };
}

function text(v: unknown, path: string, required: boolean, issues: CheckIssue[]): string | undefined {
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string" || (required && !v.trim())) {
    issues.push({ path, message: `expected ${required ? "a non-empty" : "a"} string (got: ${show(v)})` });
    return undefined;
  }
  const t = flat(v);
  if (t.length > CHECK_TEXT_MAX) issues.push({ path, message: `expected at most ${CHECK_TEXT_MAX} characters (got ${t.length}): one line, the details go in body` });
  return t || undefined;
}

/** Checks read from a snapshot: an entry this machine cannot read is dropped, never the round (ADR 0011). */
export const readChecks = (list: unknown[]): RoundCheck[] =>
  list.flatMap((x) => {
    if (!isObj(x) || !CHECK_HOWS.includes(x.how as CheckHow) || typeof x.what !== "string" || !x.what.trim()) return [];
    return [{ how: x.how as CheckHow, what: x.what, ...(typeof x.result === "string" && x.result.trim() ? { result: x.result } : {}) }];
  });

/** One markdown line per check, for the messages agents read. */
export const checkLine = (c: RoundCheck) => `- **${CHECK_HOW_LABEL[c.how]}**: ${c.what}${c.result ? ` → ${c.result}` : ""}`;
