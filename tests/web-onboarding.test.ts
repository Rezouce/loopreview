import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ATTENTION_LEVELS, type Actor, type Comment, type ThreadStatus, type ThreadView, type Verdict } from "../src/core/model.ts";
import {
  autoSince, decisionNote, decisionNoteHTML, setWelcomeSeen, sinceBannerHTML, sinceText, welcomeHTML, welcomeKey, welcomeSeen, type DecisionInput,
} from "../web/onboarding.ts";
import { ATTENTION_LABEL } from "../src/core/manifest.ts";
import { HELP_TERMS, KIND_TERM, LEVEL_TERM, STATUS_TERM, TERMS, termAttrs, termText, VERDICT_TERM } from "../web/terms.ts";
import { STATUS_LABEL, VERDICT_LABEL } from "../web/ui.ts";

const root = join(fileURLToPath(import.meta.url), "../..");
const me: Actor = { name: "Human", agent: false };
const owner: Actor = { name: "owner", agent: true, pid: "oooooooooo" };
const participants: DecisionInput["participants"] = [{ pid: "oooooooooo", role: "owner", name: "owner", agent: true, joinedAt: "2026-11-20T10:00:00.000Z" }];

let nextId = 1;
const comment = (author: Actor, o: Partial<Comment> = {}): Comment => ({ id: nextId++, uid: "cccccccccc", author, body: "x", at: "2026-11-20T10:00:00.000Z", draft: false, ...o });
function thread(status: ThreadStatus, comments: Comment[], author: Actor = me): ThreadView {
  return {
    id: nextId++, uid: "tttttttttt", path: "a.ts", side: "new", start: 1, end: 1, revision: 1, sha: "s", snippet: [], kind: "fix", status, draft: false, author,
    comments: comments.length ? comments : [comment(author)], createdAt: "2026-11-20T10:00:00.000Z",
    pos: { path: "a.ts", side: "new", start: 1, end: 1, outdated: false, missing: false },
  };
}
const input = (o: Partial<DecisionInput>): DecisionInput => ({ me, author: false, verdict: "approve", architecture: false, files: [], threads: [], participants, ...o });
const files = (viewed: boolean[]) => viewed.map((v) => ({ viewed: v }));

describe("the decision note", () => {
  it("says how many files the viewer has not marked viewed, in the words of the decision", () => {
    expect(decisionNote(input({ files: files([true, false, false]) }))).toEqual(["You are approving with 2 of 3 files not marked viewed."]);
    expect(decisionNote(input({ verdict: "changes", files: files([false, false]) }))).toEqual(["You are requesting changes without marking any of the 2 files viewed."]);
    expect(decisionNote(input({ verdict: "comment", files: files([false, true]) }))).toEqual(["You are sending your round with 1 of 2 files not marked viewed."]);
  });

  it("says nothing once every file is viewed, for an architecture round, or for the owner's reply", () => {
    expect(decisionNote(input({ files: files([true, true]) }))).toEqual([]);
    expect(decisionNote(input({ files: [] }))).toEqual([]);
    expect(decisionNote(input({ architecture: true, files: files([false]) }))).toEqual([]);
    expect(decisionNote(input({ author: true, files: files([false]) }))).toEqual([]);
  });

  it("counts the viewer's threads that wait for them, unless they already drafted an answer", () => {
    const fixed = thread("fixed", [comment(me), comment(owner, { action: "fixed" })]);
    const answered = thread("open", [comment(me), comment(owner)]);
    const handled = thread("fixed", [comment(me), comment(owner, { action: "fixed" }), comment(me, { draft: true, action: "resolve" })]);
    const waitingOwner = thread("open", [comment(me)]);
    const someoneElse = thread("fixed", [comment({ name: "bot", agent: true, pid: "bbbbbbbbbb" }), comment(owner)], { name: "bot", agent: true, pid: "bbbbbbbbbb" });
    const threads = [fixed, answered, handled, waitingOwner, someoneElse];
    expect(decisionNote(input({ threads }))).toEqual(["2 threads are still waiting for you."]);
    expect(decisionNote(input({ threads: [fixed] }))).toEqual(["1 thread is still waiting for you."]);
  });

  it("renders as a non-blocking popover, escaped, and as nothing when there is nothing to say", () => {
    expect(decisionNoteHTML([])).toBe("");
    const html = decisionNoteHTML(["You are <approving>."]);
    expect(html).toContain('id="dnote"');
    expect(html).toContain("You are &lt;approving&gt;.");
    expect(html).not.toContain("<approving>");
  });
});

describe("Since my last round on arrival", () => {
  const since = { revision: 2, commits: 3 };
  it("turns on only after one's own round, when a file has something new", () => {
    expect(autoSince({ since, files: [{ hasFresh: false }, { hasFresh: true }] as never })).toBe(true);
    expect(autoSince({ since, files: [{ hasFresh: false }] as never })).toBe(false);
    expect(autoSince({ since: null, files: [{ hasFresh: true }] as never })).toBe(false);
  });

  it("says so, with a way back to the whole diff", () => {
    expect(sinceText(since)).toBe("Showing only what changed since your round on revision 2 (3 commits).");
    const html = sinceBannerHTML(since);
    expect(html).toContain('data-act="since"');
    expect(html).toContain("Show the whole diff");
  });
});

describe("the welcome card", () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };

  it("is remembered per viewer", () => {
    const store = memory();
    expect(welcomeSeen(() => store, "Ana")).toBe(false);
    setWelcomeSeen(() => store, "Ana", true);
    expect(welcomeSeen(() => store, "Ana")).toBe(true);
    expect(welcomeSeen(() => store, "Bo")).toBe(false);
    setWelcomeSeen(() => store, "Ana", false);
    expect(welcomeSeen(() => store, "Ana")).toBe(false);
    expect(welcomeKey("Ana")).toBe("lr:welcome-seen:Ana");
  });

  it("shows again when the storage is missing or throws", () => {
    const broken = () => {
      throw new Error("SecurityError");
    };
    expect(welcomeSeen(broken, "Ana")).toBe(false);
    expect(() => setWelcomeSeen(broken, "Ana", true)).not.toThrow();
  });

  it("names the three things to do and can be dismissed", () => {
    const html = welcomeHTML();
    for (const s of ["Read the summary", "Read the code", "Decide", 'data-act="welcome-close"']) expect(html).toContain(s);
  });
});

function glossary(): Map<string, string> {
  const text = readFileSync(join(root, "GLOSSARY.md"), "utf8").replace(/\r\n/g, "\n");
  const out = new Map<string, string>();
  for (const block of text.split(/\n{2,}/)) {
    const m = /^\*\*(.+?)\*\*:\n([\s\S]+)$/.exec(block.trim());
    if (m) out.set(m[1]!, m[2]!.split("\n_Avoid_")[0]!.replace(/\s+/g, " ").trim());
  }
  return out;
}

describe("term definitions", () => {
  it("use the glossary's definition word for word", () => {
    const g = glossary();
    for (const [key, t] of Object.entries(TERMS)) {
      if (!("glossary" in t)) continue;
      expect(g.get(t.label), `${key}: "${t.label}" is not in GLOSSARY.md`).toBe(t.text);
    }
  });

  it("define every term the UI uses", () => {
    const dir = join(root, "web");
    const used = new Set<string>();
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const m of src.matchAll(/termAttrs\("([^"]+)"/g)) used.add(m[1]!);
      for (const m of src.matchAll(/data-term="([a-z-]+)"/g)) used.add(m[1]!);
    }
    for (const map of [STATUS_TERM, VERDICT_TERM, KIND_TERM, LEVEL_TERM]) for (const k of Object.values(map)) used.add(k);
    for (const k of HELP_TERMS) used.add(k);
    expect(used.size).toBeGreaterThan(15);
    for (const k of used) expect(termText(k), `no definition for "${k}"`).toBeTruthy();
  });

  it("cover every thread status, verdict and attention level under the label the UI shows", () => {
    for (const [s, label] of Object.entries(STATUS_LABEL)) expect(TERMS[STATUS_TERM[s as ThreadStatus]].label).toBe(label);
    for (const [v, label] of Object.entries(VERDICT_LABEL)) expect(TERMS[VERDICT_TERM[v as Verdict]].label).toBe(label);
    for (const l of ATTENTION_LEVELS) expect(TERMS[LEVEL_TERM[l]].label.toLowerCase()).toBe(ATTENTION_LABEL[l]);
  });

  it("make a plain element focusable and a button only described", () => {
    expect(termAttrs("round")).toBe(' data-term="round" tabindex="0" aria-describedby="lr-tip"');
    expect(termAttrs("round", false)).toBe(' data-term="round" aria-describedby="lr-tip"');
    expect(termAttrs(undefined)).toBe("");
    expect(termText("ephemeral")).not.toContain("`");
    expect(termText("nope")).toBeNull();
  });
});
