// Reads a JSON document the owner wrote (a manifest, lr respond's answers) field by field: every
// issue with its path, texts checked for length and for what a reader cannot follow.

import { CONTEXT_KINDS } from "./model.ts";

export const TEXT_MAX = 4000;
export const SHORT_MAX = 300;
export const LIST_MAX = 30;

export interface ManifestIssue {
  path: string;
  message: string;
}

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** An item's id written in a sentence, as agents name them (`decision:order`). */
const ITEM_IN_TEXT = new RegExp(`\\b(${[...CONTEXT_KINDS, "media"].join("|")}):[\\w.-]+`);

/** A text with each passage in backticks (a command, a field) as one word: what the checks of a sentence read. */
export const withoutCode = (text: string) => text.replace(/`[^`]*`/g, "x");

/**
 * Why a sentence would lose a reader who has not seen the code, or "". Text in backticks (a
 * command, a field) is left alone. `files`: false where the reader sees the code beside it.
 */
export function unclearIn(text: string, sentence: boolean, files = true): string {
  const t = withoutCode(text);
  if (/(^|\s)#\d+\b/.test(t)) return "names a number, such as #12, that the reader cannot open: say what it is";
  if (/\b\d+\.a\d+\.\d+\b/.test(t) || ITEM_IN_TEXT.test(t)) return "names a finding or an item by its id: say what it is";
  if (files && /\b[\w.-]+\/[\w./-]*\.[a-z]{1,5}\b|\b[a-z][\w-]*\.(ts|tsx|js|jsx|mjs|json|md|css|html|py|go|rs|java|rb|php|sql|yml|yaml)\b/.test(t))
    return "names a file: say what the reader sees, and list the files in files";
  if (sentence && /:\s/.test(t)) return "is a heading followed by a list: write one sentence that says what the reader sees";
  return "";
}

/** The ids the owner wrote in a list. */
function writtenIds(list: unknown): Set<string> {
  return new Set((Array.isArray(list) ? list : []).flatMap((o) => (isObj(o) && typeof o.id === "string" && o.id.trim() ? [o.id.trim()] : [])));
}

/** Reads a JSON document field by field, collecting every issue with its path. */
export class Reader {
  issues: ManifestIssue[] = [];
  fail(path: string, message: string) {
    this.issues.push({ path, message });
  }
  str(o: Obj, key: string, path: string, opts: { required?: boolean; max?: number } = {}): string {
    const v = o[key];
    if (v === undefined || v === null || v === "") {
      if (opts.required) this.fail(`${path}.${key}`, "is required");
      return "";
    }
    if (typeof v !== "string") {
      this.fail(`${path}.${key}`, "must be a string");
      return "";
    }
    const max = opts.max ?? TEXT_MAX;
    if (v.length > max) this.fail(`${path}.${key}`, `is longer than ${max} characters${max <= SHORT_MAX ? ": the page is read at a glance, say it shorter" : ""}`);
    return v.trim();
  }
  /**
   * A sentence the user reads without the code: checked for what such a reader cannot follow.
   * `sentence`: one statement, not a heading followed by a list.
   */
  plain(o: Obj, key: string, path: string, opts: { required?: boolean; max: number; sentence?: boolean; files?: boolean }): string {
    const v = this.str(o, key, path, opts);
    const unclear = unclearIn(v, !!opts.sentence, opts.files ?? true);
    if (unclear) this.fail(`${path}.${key}`, `${unclear}. Write it for a user who has not seen the code`);
    return v;
  }
  oneOf<T extends string>(o: Obj, key: string, path: string, allowed: readonly T[], fallback: T | null): T | null {
    const v = o[key];
    if (v === undefined || v === null) {
      if (fallback === null && !allowed.length) return null;
      return fallback;
    }
    if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
      this.fail(`${path}.${key}`, `must be one of: ${allowed.join(", ")}`);
      return fallback;
    }
    return v as T;
  }
  bool(o: Obj, key: string, path: string): boolean {
    if (o[key] !== undefined && typeof o[key] !== "boolean") this.fail(`${path}.${key}`, "must be true or false");
    return o[key] === true;
  }
  /** Refuses the fields an object may not have; `checked` are refused elsewhere, with their own reason. */
  known(o: Obj, path: string, fields: readonly string[], checked: readonly string[] = []): void {
    for (const k of Object.keys(o)) if (!fields.includes(k) && !checked.includes(k)) this.fail(`${path}.${k}`, `unknown field (known: ${fields.join(", ")})`);
  }
  /** A list the owner states even when it is empty. */
  requiredList(o: Obj, key: string, what: string): Obj[] {
    if (o[key] === undefined || o[key] === null) this.fail(key, `is required: ${what}`);
    return this.list(o, key);
  }
  list(o: Obj, key: string, path = key, max = LIST_MAX): Obj[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      this.fail(path, "must be a list");
      return [];
    }
    if (v.length > max) this.fail(path, `has more than ${max} items`);
    const items = v.slice(0, max).flatMap((x, i) => {
      if (isObj(x)) return [x];
      this.fail(`${path}[${i}]`, "must be an object");
      return [];
    });
    this.written.set(path, writtenIds(items));
    return items;
  }
  strings(o: Obj, key: string, path: string): string[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
      this.fail(`${path}.${key}`, "must be a list of strings");
      return [];
    }
    return (v as string[]).map((x) => x.trim()).filter(Boolean);
  }
  /** The ids given so far, by list (each list has its own prefix). */
  private ids = new Map<string, Set<string>>();
  /** The ids the owner wrote in each list read, by its path: a default id takes none of them. */
  private written = new Map<string, Set<string>>();
  /**
   * The id of item `i` of `list` (read with `list`), or `<prefix><n>` when it has none. A default id
   * takes no id written anywhere in that list and none given so far.
   */
  id(o: Obj, list: string, i: number, prefix: string): string {
    const path = `${list}[${i}]`;
    const seen = this.ids.get(prefix) ?? new Set<string>();
    this.ids.set(prefix, seen);
    const written = this.written.get(list) ?? new Set<string>();
    const raw = o.id;
    let n = i + 1;
    while (written.has(`${prefix}${n}`) || seen.has(`${prefix}${n}`)) n++;
    let id = typeof raw === "string" && raw.trim() ? raw.trim() : `${prefix}${n}`;
    if (raw !== undefined && (typeof raw !== "string" || !/^[\w.-]+$/.test(id))) this.fail(`${path}.id`, "must be letters, digits, '-', '_' or '.'");
    if (seen.has(id)) this.fail(`${path}.id`, `"${id}" is used twice`);
    seen.add(id);
    return id;
  }
}
