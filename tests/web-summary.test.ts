import { describe, expect, it } from "vitest";
import type { Actor, AttentionKind, Comment, FileView, ManifestView, ReviewSummary, Round, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { decisionOptions } from "../web/attention.ts";
import {
  attentionRows, decisionPending, forYou, forYouHTML, humanVerdict, keepVisit, openVisit, pointFoldKey, statePills, unaskedText, riskState, riskStateText, viewerOf, parseVisit, publishedAt, sinceAnchor, sinceChanges, sinceText, startVisit, summaryHTML,
  type SummaryCtx, type SummaryView, VISIT_GAP_MS, type VisitRecord,
} from "../web/summary.ts";

const me: Actor = { name: "alice", agent: false };
const owner: Actor = { name: "codex", agent: true, pid: "ownerpid00" };
const bot: Actor = { name: "claude", agent: true, pid: "revpid0000" };

let nextId = 1;
function thread(o: Omit<Partial<ThreadView>, "comments"> & { comments?: Partial<Comment>[] } = {}): ThreadView {
  const id = o.id ?? nextId++;
  const author = o.author ?? me;
  return {
    id,
    uid: `t${id}`,
    path: "",
    side: "new",
    start: 0,
    end: 0,
    revision: 1,
    sha: "",
    snippet: [],
    kind: "fix",
    status: "open",
    draft: false,
    createdAt: "2026-11-20T10:00:00Z",
    pos: { path: "", start: 0, end: 0, outdated: false },
    ...o,
    author,
    comments: (o.comments ?? [{}]).map((c, i) => ({ id: i + 1, uid: `c${id}-${i}`, author, body: "x", at: o.createdAt ?? "2026-11-20T10:00:00Z", draft: false, ...c })),
  } as ThreadView;
}

const manifest = (o: Partial<ManifestView["current"]["data"]> = {}): ManifestView => ({
  current: { n: 1, uid: "mmmmmmmmmm", revision: 1, at: "2026-11-20T10:00:00Z", author: owner, data: { version: 1, ...o } },
  versions: 1,
  behind: 0,
  newFiles: [],
  symbols: [],
  changedComponents: [],
});

const file = (path: string, viewed = false) => ({ path, viewed, status: "modified", additions: 1, deletions: 1 }) as FileView;

function view(o: Omit<Partial<SummaryView>, "summary"> & { summary?: Partial<ReviewSummary>; rounds?: Round[]; state?: "open" | "closed" } = {}): SummaryView {
  return {
    me,
    review: {
      id: 1,
      uid: "rrrrrrrrrr",
      title: "Export CSV",
      description: "Why: users asked.",
      base: "main",
      head: "feat/csv",
      author: owner,
      state: o.state ?? "open",
      participants: [{ pid: owner.pid!, name: owner.name, role: "owner" }],
      rounds: o.rounds ?? [],
      revisions: [],
    } as unknown as SummaryView["review"],
    summary: { revision: 2, needsHuman: null, readyForPr: false, ...o.summary } as ReviewSummary,
    files: o.files ?? [],
    threads: o.threads ?? [],
    commits: o.commits ?? [],
    drafts: o.drafts ?? 0,
    manifest: o.manifest ?? null,
    codeGroups: o.codeGroups ?? null,
    attention: o.attention,
  };
}

const attention = [
  { level: "breaking" as const, text: "Sessions move", refs: ["deps"] },
  { level: "unsure" as const, text: "Not run under PHP 8.4" },
];
const components = [
  { id: "deps", name: "Dependencies", status: "modified" as const, files: ["composer.*"] },
  { id: "docs", name: "Docs", status: "added" as const, files: ["docs/**"] },
];

const ctx = (v: SummaryView, o: Partial<SummaryCtx> = {}): SummaryCtx & { seen: string[] } => {
  const seen: string[] = [];
  return {
    view: v,
    block: (t: ThreadTarget) => (seen.push(JSON.stringify(t)), ""),
    missing: () => "",
    mediaUrl: (m) => `/m/${m}`,
    anchor: null,
    hasDiagrams: false,
    seen,
    ...o,
  };
};

describe("UI: Summary attention points", () => {
  it("lists each point with its level, its linked threads and no answer yet", () => {
    const t = thread({ target: { type: "attention", index: 0 }, status: "resolved" });
    const draft = thread({ target: { type: "attention", index: 1 }, draft: true });
    const rows = attentionRows(view({ manifest: manifest({ attention }), threads: [t, draft] }));
    expect(rows.map((r) => [r.level, r.threads, r.answer])).toEqual([
      ["breaking", [{ id: t.id, status: "resolved" }], null],
      ["unsure", [], null],
    ]);
    expect(rows[0]!.refs).toEqual(["deps"]);
  });

  it("shows on a card only what the risk line does not say: its threads and the reviewers' answer", () => {
    const threads = [{ id: 3, status: "resolved" as const }, { id: 5, status: "disputed" as const }];
    expect(statePills({ kind: "risk", threads: [], answer: null })).toEqual([]);
    expect(statePills({ kind: "risk", threads, answer: "verified" })).toEqual([
      { text: "T3 · resolved", cls: "k-ok", tid: 3 },
      { text: "T5 · disputed", cls: expect.any(String), tid: 5 },
      { text: "verified", cls: "k-ok" },
    ]);
    expect(statePills({ kind: "decision", threads: [], answer: "not-verified" })).toEqual([{ text: "doubts the choice", cls: "k-warn" }]);
  });

  it("leads each point with its title and folds the rest, its refs and its answers until the viewer opens it", () => {
    const att = [{ level: "risk" as const, text: "Sessions move to var/share. Users are logged out once.", refs: ["deps"] }, { level: "unsure" as const, text: "Not run on PHP 8.4." }];
    const v = view({ manifest: manifest({ attention: att, components }), threads: [thread({ target: { type: "attention", index: 0 } })] });
    // The first point lives in its component: it is read there once the component is expanded.
    const html = summaryHTML(ctx(v, { expanded: "deps" }));
    expect(html).toContain('<button class="atitle" data-act="fold" data-key="att-0" aria-expanded="false" title="Show more">');
    expect(html).toContain('<span class="attl">Sessions move to var/share</span>');
    expect(html).not.toContain("Users are logged out once.");
    expect(html).not.toContain('class="afold"');
    // Nothing to fold: the title is plain text.
    expect(html).toContain('<div class="atitle"><span class="attl">Not run on PHP 8.4</span></div>');
    const open = summaryHTML(ctx(v, { folds: { "att-0": true }, expanded: "deps" }));
    expect(open).toContain('aria-expanded="true" aria-controls="af-0"');
    expect(open).toContain('<div class="afold" id="af-0"><div class="desc">Users are logged out once.</div><div class="refs">');
    expect(pointFoldKey(0)).toBe("att-0");
  });

  it("has no attention rows without a manifest", () => {
    expect(attentionRows(view())).toEqual([]);
  });

  it("sums up the reviewers' answers for a viewer who is not a reviewer, and shows a reviewer their own", () => {
    const answer = (pid: string, a: "verified" | "not-verified" | "out-of-scope") => ({ pid, name: pid, answer: a, note: null, at: "", revision: 2 });
    const point = (index: number, answers: ReturnType<typeof answer>[]) => ({ index, kind: "risk" as const, level: "unsure" as const, text: "t", options: [], choice: null, refs: [], since: null, answers, missing: [], unasked: [] });
    const points = [
      point(0, [answer("a", "verified"), answer("b", "not-verified")]),
      point(1, [answer("a", "out-of-scope"), answer("b", "verified")]),
      point(2, [answer("a", "out-of-scope")]),
      point(3, []),
    ];
    const four = [...attention, ...attention];
    const human = view({ manifest: manifest({ attention: four }), attention: points });
    expect(attentionRows(human).map((r) => r.answer)).toEqual(["not-verified", "verified", "out-of-scope", null]);
    const reviewerA = { ...human, me: { name: "a", agent: true, pid: "a" } };
    expect(attentionRows(reviewerA).map((r) => r.answer)).toEqual(["verified", "out-of-scope", "out-of-scope", null]);
    // The risks are the agents' work: an agent reviewer is told about its own, a human only reads their state.
    expect(forYou(reviewerA).map((x) => x.text)).toContain("1 attention point not verified");
    expect(forYou(human).map((x) => x.text)).not.toContain("2 attention points not verified");
    expect(riskStateText(riskState(human)!)).toBe("Risks: 1 verified by reviewers, 1 not verified, 1 out of scope, 1 with no answer yet.");
  });

  it("says a risk nobody answered was judged before answers were required, in the state line and in its fold", () => {
    const unasked = [{ pid: "revpid0000", name: "claude" }];
    const base = { kind: "risk" as const, level: "unsure" as const, text: "t", options: [], choice: null, refs: [], since: null, missing: [] };
    const points = [
      { ...base, index: 0, answers: [], unasked },
      { ...base, index: 1, answers: [], unasked },
      { ...base, index: 2, answers: [], unasked: [] },
    ];
    const v = view({ manifest: manifest({ attention: [...attention, attention[0]!] }), attention: points });
    expect(riskState(v)).toEqual({ verified: 0, notVerified: 0, outOfScope: 0, none: 1, unasked: 2 });
    expect(riskStateText(riskState(v)!)).toBe("Risks: 1 with no answer yet, 2 with no answer (sent before answers were required).");
    const rows = attentionRows(v);
    expect(rows.map((r) => r.unasked)).toEqual([["claude"], ["claude"], []]);
    expect(unaskedText(rows[0]!)).toBe("Not asked: claude judged this point before reviewers had to answer attention points.");
    expect(unaskedText(rows[2]!)).toBe("");
    expect(unaskedText({ ...rows[0]!, answer: "verified" })).toBe("");
    const html = summaryHTML(ctx(v));
    expect(html).toContain('<p class="mut sline srisks">Risks: 1 with no answer yet, 2 with no answer (sent before answers were required).</p>');
    // The risk line counts them: no card repeats it in a pill.
    expect(html).not.toContain("not asked</span>");
    expect(html).not.toContain(">no answer<");
    const opened = summaryHTML(ctx(v, { folds: { [pointFoldKey(0)]: true } }));
    expect(opened).toContain('<div class="aunask mut">Not asked: claude judged this point before reviewers had to answer attention points.</div>');
    expect(opened.match(/aunask/g)).toHaveLength(1);
    expect(riskState(view())).toBeNull();
  });

  it("leaves an old note out, and counts not the agents' answers to a decision in For you: the decision waits for the human", () => {
    const att = [
      { kind: "decision" as const, text: "Threshold?", options: ["a", "b"], choice: "a" },
      { kind: "note" as const, text: "Parallel branch." },
      { level: "risk" as const, text: "Lockfile." },
    ];
    const verified = (index: number) => ({
      index, kind: (att[index]!.kind ?? "risk") as AttentionKind, level: null, text: "", options: [], choice: null, refs: [], since: null,
      answers: [{ pid: "revpid0000", name: "claude", answer: "verified" as const, note: null, at: "", revision: 2 }], missing: [], unasked: [],
    });
    const v = view({ manifest: manifest({ attention: att }), attention: [verified(0), { ...verified(1), answers: [] }, verified(2)] });
    const rows = attentionRows(v);
    expect(rows.map((r) => [r.index, r.kind, r.answer])).toEqual([[0, "decision", "verified"], [2, "risk", "verified"]]);
    expect(forYou(v).map((x) => x.text)).toEqual(["1 decision to make"]);
    expect(decisionPending(v, rows[0]!)).toBe(true);
    // A thread of the viewer's on it, or a round of theirs after the manifest, settles it.
    expect(decisionPending({ ...v, threads: [thread({ target: { type: "attention", index: 0 } })] }, rows[0]!)).toBe(false);
    const round = { author: me, at: "2026-11-21T10:00:00Z", revision: 2 } as Round;
    expect(decisionPending(view({ manifest: manifest({ attention: att }), rounds: [round] }), rows[0]!)).toBe(false);
    expect(decisionPending(view({ manifest: manifest({ attention: att }), rounds: [{ ...round, at: "2026-11-19T10:00:00Z" }] }), rows[0]!)).toBe(true);
    // A later manifest version that leaves the decision as it was does not ask the human again.
    const later = manifest({ attention: att });
    later.current = { ...later.current, n: 2, at: "2026-11-23T10:00:00Z" };
    const since = (at: string) => [{ ...verified(0), since: at }, { ...verified(1), answers: [] }, verified(2)];
    expect(decisionPending(view({ manifest: later, attention: since("2026-11-20T10:00:00Z"), rounds: [round] }), rows[0]!)).toBe(false);
    expect(decisionPending(view({ manifest: later, attention: since("2026-11-22T10:00:00Z"), rounds: [round] }), rows[0]!)).toBe(true);
  });

  it("lists a decision's options with the owner's choice marked, and a choice outside them last", () => {
    expect(decisionOptions({ options: ["a", "b"], choice: "b" })).toEqual([{ text: "a", chosen: false }, { text: "b", chosen: true }]);
    expect(decisionOptions({ options: [], choice: "c" })).toEqual([{ text: "c", chosen: true }]);
    expect(decisionOptions({ options: ["a", "b"], choice: null })).toEqual([{ text: "a", chosen: false }, { text: "b", chosen: false }]);
  });
});

describe("UI: Summary visits", () => {
  const at = (min: number) => new Date(Date.parse("2026-11-20T10:00:00Z") + min * 60_000).toISOString();

  it("starts a new visit after a long absence and keeps the anchor across quick reloads", () => {
    const first = startVisit(null, { at: at(0), revision: 1 });
    expect(first).toEqual({ last: { at: at(0), revision: 1 }, anchor: null });
    const later = startVisit({ ...first, last: { at: at(10), revision: 1 } }, { at: at(10 + VISIT_GAP_MS / 60_000 + 1), revision: 2 });
    expect(later.anchor).toEqual({ at: at(10), revision: 1 });
    const reload = startVisit(later, { at: at(45), revision: 2 });
    expect(reload.anchor).toEqual({ at: at(10), revision: 1 });
    expect(reload.last.at).toBe(at(45));
  });

  it("ignores a stored visit it cannot read", () => {
    expect(parseVisit(null)).toBeNull();
    expect(parseVisit("{")).toBeNull();
    expect(parseVisit(JSON.stringify({ last: { at: "nope", revision: 1 }, anchor: null }))).toBeNull();
    expect(parseVisit(JSON.stringify({ last: { at: at(0), revision: 1 }, anchor: { at: at(0) } }))).toBeNull();
    const ok: VisitRecord = { last: { at: at(0), revision: 1 }, anchor: null };
    expect(parseVisit(JSON.stringify(ok))).toEqual(ok);
  });

  it("stores visits and works without storage", () => {
    const data = new Map<string, string>();
    const storage = () => ({ getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }) as Storage;
    expect(openVisit("k", { at: at(0), revision: 1 }, storage)).toBeNull();
    keepVisit("k", { at: at(5), revision: 1 }, storage);
    expect(openVisit("k", { at: at(120), revision: 2 }, storage)).toEqual({ at: at(5), revision: 1 });
    const broken = () => {
      throw new Error("denied");
    };
    expect(openVisit("k", { at: at(0), revision: 1 }, broken)).toBeNull();
    expect(() => keepVisit("k", { at: at(0), revision: 1 }, broken)).not.toThrow();
  });

  it("compares with the later of the last visit and the viewer's last round", () => {
    const round = (author: Actor, t: string, revision: number) => ({ author, at: t, revision });
    const rounds = [round(me, at(0), 1), round(bot, at(50), 2)];
    expect(sinceAnchor(null, rounds, me)).toEqual({ at: at(0), revision: 1 });
    expect(sinceAnchor({ at: at(30), revision: 2 }, rounds, me)).toEqual({ at: at(30), revision: 2 });
    expect(sinceAnchor({ at: at(-30), revision: 1 }, rounds, me)).toEqual({ at: at(0), revision: 1 });
    expect(sinceAnchor(null, [], me)).toBeNull();
  });

  it("lists what changed since: a new revision, commits, new threads and threads that changed state", () => {
    const anchor = { at: at(0), revision: 1 };
    const fixed = thread({ status: "fixed", createdAt: at(-60), comments: [{}, { author: owner, action: "fixed", at: at(5) }] });
    const fresh = thread({ author: bot, createdAt: at(10) });
    const mine = thread({ createdAt: at(10) });
    const old = thread({ createdAt: at(-60) });
    const resolvedByMe = thread({ status: "resolved", createdAt: at(-60), comments: [{}, { action: "resolve", at: at(5) }] });
    const v = view({
      threads: [fixed, fresh, mine, old, resolvedByMe, thread({ draft: true, author: bot, createdAt: at(10) })],
      commits: [{ sha: "a", subject: "", author: "", at: at(-5) }, { sha: "b", subject: "", author: "", at: at(5) }],
    });
    const c = sinceChanges(v, anchor)!;
    expect(c).toEqual({ revision: 2, commits: 1, threads: [{ id: fixed.id, status: "fixed", isNew: false }, { id: fresh.id, status: "open", isNew: true }] });
    expect(sinceText(c)).toBe(`version 2, 1 commit, 1 new thread (T${fresh.id}), T${fixed.id} fixed, to verify`);
    expect(sinceText({ revision: null, commits: 0, threads: [{ id: 1, status: "resolved", isNew: true }, { id: 2, status: "resolved", isNew: false }, { id: 3, status: "open", isNew: false }] })).toBe(
      "T1, T2 resolved, T3 reopened",
    );
    expect(sinceChanges(v, null)).toBeNull();
    expect(sinceChanges(view({ threads: [old, mine], commits: [{ sha: "a", subject: "", author: "", at: at(-5) }] }), { at: at(0), revision: 2 })).toBeNull();
  });
});

describe("UI: Summary for you", () => {
  it("tells a human only what they can act on: threads to verify and drafts, never the files viewed or the risks' answers", () => {
    const fixed = thread({ status: "fixed", comments: [{}, { author: owner, action: "fixed" }] });
    const other = thread({ author: bot, status: "fixed" });
    const v = view({
      manifest: manifest({ attention }),
      files: [file("a.ts", true), file("b.ts"), file("c.ts")],
      threads: [fixed, other],
      drafts: 2,
    });
    expect(viewerOf(v)).toBe("human");
    expect(forYou(v)).toEqual([
      { text: `1 thread to verify (T${fixed.id})`, act: { jump: fixed.id } },
      { text: "2 drafts not submitted yet" },
    ]);
  });

  it("asks the human to verify a fix whose author no longer reviews", () => {
    const orphan = thread({ author: bot, kind: "suggest", status: "fixed" });
    const v = view({ threads: [orphan] });
    v.review.participants = [
      { pid: owner.pid!, name: owner.name, role: "owner", agent: true, joinedAt: "2026-11-20T10:00:00Z" },
      { pid: bot.pid!, name: bot.name, role: "reviewer", agent: true, joinedAt: "2026-11-20T10:00:00Z", stopped: { at: "2026-11-20T11:00:00Z", reason: "stopped" } },
    ];
    expect(forYou(v)).toEqual([{ text: `1 fix to verify that no reviewer will check (T${orphan.id})`, act: { jump: orphan.id } }]);
    v.review.participants[1]!.stopped = undefined;
    expect(forYou(v).map((x) => x.text)).toEqual(["approve or request changes"]);
  });

  it("keeps the risks not verified for an agent reviewer", () => {
    const v = view({ manifest: manifest({ attention }), files: [file("b.ts")] });
    v.me = bot;
    expect(viewerOf(v)).toBe("agent");
    expect(forYou(v)).toEqual([{ text: "2 attention points not verified" }]);
  });

  it("offers the human their verdict once nothing else is left, until they gave it on the publication on screen", () => {
    const publication = { uid: "pubpub0000", n: 2, revision: 2, review: "code" as const, at: "2026-11-21T10:00:00Z" };
    const v = view({ manifest: manifest({ attention }), files: [file("a.ts", true)] });
    expect(forYou(v)).toEqual([{ text: "approve or request changes", final: true }]);
    expect(forYou({ ...v, publication })).toEqual([{ text: "approve or request changes", final: true }]);
    const round = (verdict: Round["verdict"], at: string) => ({ author: me, verdict, at, revision: 2 }) as Round;
    const sent = (r: Round) => ({ ...view({ files: [file("a.ts", true)], rounds: [r] }), publication });
    expect(humanVerdict(sent(round("approve", "2026-11-22T10:00:00Z")))).toBe("approve");
    expect(forYou(sent(round("approve", "2026-11-22T10:00:00Z")))).toEqual([]);
    expect(forYou(sent(round("changes", "2026-11-22T10:00:00Z")))).toEqual([]);
    // A verdict on an earlier publication, or a comment round, does not decide the code on screen.
    expect(humanVerdict(sent(round("approve", "2026-11-20T10:00:00Z")))).toBeNull();
    expect(humanVerdict(sent(round("comment", "2026-11-22T10:00:00Z")))).toBeNull();
    // No verdict to give on an architecture publication, and none for the owner or an agent reviewer.
    expect(forYou({ ...v, publication: { ...publication, review: "architecture" } })).toEqual([]);
    expect(forYou({ ...v, me: owner })).toEqual([]);
    expect(forYou({ ...v, me: bot })).toEqual([{ text: "2 attention points not verified" }]);
  });

  it("agrees with a review the reviewers made ready: nothing blocks the PR, the decisions and the verdict are left", () => {
    const att = [...attention, { kind: "decision" as const, text: "Threshold?", options: ["a", "b"], choice: "a" }];
    const v = view({ summary: { readyForPr: true }, manifest: manifest({ attention: att }), files: Array.from({ length: 8 }, (_, i) => file(`f${i}.ts`)) });
    const html = forYouHTML(v, attentionRows(v), null);
    expect(html).toContain("--kc:var(--success)");
    expect(html).toContain('Nothing blocks the <button class="lnk" data-act="tab" data-tab="history">PR</button>:</b> <span>1 decision to make</span>, ');
    expect(html).toContain("<span>1 decision to make</span>, then approve or request changes.");
    expect(html).not.toContain("not viewed");
    expect(html).not.toContain("not verified");
    const viewed = view({ summary: { readyForPr: true }, files: [file("a.ts", true)] });
    expect(forYouHTML(viewed, [], null)).toContain("PR</button>:</b> <span>approve or request changes</span>.");
    // Once the human approved, nothing is left to them.
    const approved = { ...viewed, review: { ...viewed.review, rounds: [{ author: me, verdict: "approve", at: "2026-11-22T10:00:00Z", revision: 2 } as Round] } };
    // Nothing left to do: no callout says so (the header shows where the review stands).
    expect(forYouHTML(approved, [], null)).toBe("");
    expect(forYouHTML({ ...viewed, me: owner }, [], null)).toBe("");
  });

  it("tells a human it is their turn once the agents approved and only their approval is missing", () => {
    const waiting = view({ summary: { awaitingUser: true }, files: [file("a.ts", true)] });
    const html = forYouHTML(waiting, [], null);
    expect(html).toContain('<b>Your turn:</b> the agents approved, the <button class="lnk" data-act="tab" data-tab="history">PR</button> waits for you: <span>approve or request changes</span>.');
    expect(html).toContain("--kc:var(--success)");
    const left = view({ summary: { awaitingUser: true }, files: [file("a.ts")], drafts: 1 });
    expect(forYouHTML(left, [], null)).toContain("<span>1 draft not submitted yet</span>, then approve or request changes.");
    expect(forYouHTML({ ...waiting, me: owner }, [], null)).not.toContain("Your turn");
  });

  it("tells the owner about threads waiting for an answer, not about files", () => {
    const open = thread({ author: bot });
    const v = view({ files: [file("a.ts")], threads: [open], manifest: manifest({ attention }) });
    v.me = owner;
    expect(forYou(v)).toEqual([{ text: `1 thread waiting for your answer (T${open.id})`, act: { jump: open.id } }]);
  });

  it("puts a needed human decision first and says nothing on a closed review", () => {
    expect(forYou(view({ summary: { needsHuman: "T3 is disputed" } }))[0]).toEqual({ text: "a human decision is needed", act: { tab: "history" } });
    expect(forYou(view({ state: "closed", files: [file("a.ts")] }))).toEqual([]);
  });

  it("renders the callout with its links and the since line", () => {
    const fixed = thread({ status: "fixed", comments: [{}, { author: owner, action: "fixed" }] });
    const v = view({ files: [file("a.ts")], threads: [fixed] });
    const html = forYouHTML(v, [], { at: "2026-11-19T10:00:00Z", revision: 1 });
    expect(html).toContain("<b>For you:</b>");
    expect(html).toContain(`data-act="jump" data-tid="${fixed.id}">1 thread to verify (T${fixed.id})</button>`);
    expect(html).toContain("Since your last visit");
    expect(html).toContain("version 2");
    const done = forYouHTML({ ...view({ summary: { readyForPr: true } }), me: owner }, [], null);
    expect(done).toBe("");
    // The since line still shows alone when nothing is left to do.
    const sinceOnly = forYouHTML({ ...view({ summary: { readyForPr: true } }), me: owner }, [], { at: "2026-11-19T10:00:00Z", revision: 1 });
    expect(sinceOnly).toContain("Since your last visit");
    expect(sinceOnly).not.toContain("<b>");
    const quiet = forYouHTML(view({ files: [file("a.ts")] }), [], { at: "2099-01-01T00:00:00Z", revision: 2 });
    expect(quiet).toContain("<b>For you:</b>");
    expect(quiet).not.toContain("Since your last visit");
    expect(forYouHTML({ ...view(), me: owner }, [], null)).toBe("");
    expect(forYouHTML(view({ state: "closed" }), [], null)).toContain("The review is closed.");
  });
});

describe("UI: Summary screen", () => {

  it("shows the description, the manifest summary, the attention points and the components", () => {
    const v = view({
      manifest: manifest({ summary: "Bumps **Symfony**.", attention, components }),
      files: [file("composer.json"), file("docs/a.md", true)],
      threads: [thread({ target: { type: "attention", index: 0 } })],
    });
    const c = ctx(v, { folds: { "att-0": true }, expanded: "deps" });
    const html = summaryHTML(c);
    expect(html).toContain("<b>Symfony</b>");
    expect(html).toContain("Why: users asked.");
    expect(html).toContain('id="b-attention-0"');
    expect(html).toContain("· open</button>");
    expect(html).not.toContain("no thread");
    expect(html).not.toContain(">no answer<");
    expect(html).toContain('class="ccard open" id="comp-deps"');
    expect(html).toContain('id="comp-docs" data-act="comp-open" data-id="docs"');
    expect(html).not.toContain("viewed");
    // The point that cites a component lives there, not in the Summary's own cards.
    expect(html.indexOf('id="b-attention-0"')).toBeGreaterThan(html.indexOf('id="comp-deps"'));
    expect(html.indexOf('id="b-attention-1"')).toBeLessThan(html.indexOf('id="comp-deps"'));
    expect(html).not.toContain('id="b-review"');
    expect(html).not.toContain("Architecture</button> tab");
    expect(c.seen).toContain(JSON.stringify({ type: "component", id: "deps" }));
    expect(html).toContain('aria-label="Comment on Dependencies"');
    expect(html).toContain(`title="Open the component">◇ Dependencies`);
  });

  it("lists the decisions then the risks in the For you block, and shows an old owner's note nowhere", () => {
    const kinds = [
      { level: "risk" as const, text: "composer.lock updates 59 packages." },
      { kind: "note" as const, text: "Other agents edit web/review.ts at the same time." },
      { kind: "decision" as const, text: "Two readable columns from 1000px?", options: ["1000px", "1200px"], choice: "1000px" },
      { kind: "decision" as const, level: "breaking" as const, text: "Label a 0.x minor bump as minor?" },
    ];
    const html = summaryHTML(ctx(view({ manifest: manifest({ attention: kinds, components }), files: [file("composer.json")] })));
    const at = (s: string) => html.indexOf(s);
    expect(html).not.toContain("To decide");
    expect(at('id="b-foryou"')).toBeGreaterThan(-1);
    expect(html).toContain('<span class="mut">2 decisions · 1 risk</span>');
    expect(at('id="b-foryou"')).toBeLessThan(at('id="b-attention-2"'));
    expect(at('id="b-attention-2"')).toBeLessThan(at('id="b-attention-3"'));
    expect(html).not.toContain("Owner's notes");
    expect(html).not.toContain("Other agents");
    expect(html).not.toContain('id="b-attention-1"');
    expect(at('id="b-attention-2"')).toBeLessThan(at('id="b-attention-0"'));
    // Anchored to no component: the options are choices here, the owner's selected, then "Other…".
    expect(html).toContain('<button class="dopt2 sel" role="radio" aria-checked="true" data-act="att-pick" data-i="2" data-o="0"><span class="ddot" aria-hidden="true"></span><span class="dtext">1000px</span><span class="dtag">owner\'s choice</span></button>');
    expect(html).toContain('data-act="att-pick" data-i="2" data-o="1"><span class="ddot" aria-hidden="true"></span><span class="dtext">1200px</span></button>');
    expect(html).toContain('data-act="att-other" data-i="2"');
    expect(html).toContain("No choice from the owner: you decide.");
    expect(html).not.toContain("no answer");
    expect(html).toContain(`data-target="${JSON.stringify({ type: "attention", index: 2 }).replace(/"/g, "&quot;")}"`);
  });

  it("gives a point at its home in a component its actions: the options with Other…, Comment and a link to the code", () => {
    const att = [
      { kind: "decision" as const, text: "Threshold?", options: ["a", "b"], choice: "a", refs: ["deps"] },
      { level: "breaking" as const, text: "Lock changes.", refs: ["composer.json:42"] },
      { level: "risk" as const, text: "Stays in the Summary." },
    ];
    const v = view({ manifest: manifest({ attention: att, components }), files: [file("composer.json")] });
    const shut = summaryHTML(ctx(v));
    expect(shut).not.toContain('id="b-attention-0"');
    expect(shut).not.toContain("To decide");
    expect(shut).toContain('id="b-attention-2"');
    expect(shut).toContain('data-act="comp-point" data-id="deps" data-i="0"');
    // The For you block lists it too, as a link to its component, with no actions.
    const away = shut.slice(shut.indexOf('id="fy-attention-0"'));
    expect(away).toContain('<button class="lnk fyhome" data-act="comp-point" data-id="deps" data-i="0" title="Answer it in the component">in Dependencies →</button>');
    expect(away.slice(0, away.indexOf("</div></div>"))).not.toContain("att-pick");
    // The whole card leads to the point, and carries no point number.
    expect(shut).toContain('id="fy-attention-0" data-act="comp-point" data-id="deps" data-i="0" title="Answer it in Dependencies"');
    expect(shut).not.toContain("of the manifest");
    expect(shut).not.toContain("of the owner's description");
    // The decision to make is in the list: the callout above does not count it again.
    expect(shut).not.toContain("decision to make");
    expect(forYou(v).map((x) => x.text)).toContain("1 decision to make");
    const html = summaryHTML(ctx(v, { expanded: "deps" }));
    const decision = html.slice(html.indexOf('id="b-attention-0"'), html.indexOf('id="b-attention-1"'));
    expect(decision).toContain('data-act="att-pick" data-i="0" data-o="1"');
    expect(decision).toContain('data-act="att-other" data-i="0"');
    expect(decision).toContain('aria-label="Comment on point 1"');
    const risk = html.slice(html.indexOf('id="b-attention-1"'));
    expect(risk).toContain('data-act="ref-file" data-path="composer.json" data-line="42">See in composer.json:42 →</button>');
  });

  it("selects the viewer's pick from their choice draft, and says they answered", () => {
    const att = [{ kind: "decision" as const, text: "Who may switch it?", options: ["Agent", "User"], choice: "Agent" }, { level: "risk" as const, text: "Lockfile." }];
    const pick = thread({ target: { type: "attention", index: 0 }, draft: true, comments: [{ body: "I choose: User", draft: true }] });
    const html = summaryHTML(ctx(view({ manifest: manifest({ attention: att }), threads: [pick] })));
    expect(html).toContain('<button class="dopt2 sel" role="radio" aria-checked="true" data-act="att-pick" data-i="0" data-o="1">');
    expect(html).toContain('<span class="pill k-warn" title="Your choice is saved and goes to the owner with your next round (the main button at the top)">picked, not sent yet</span>');
    expect(html).toContain("Your choice is saved: it goes to the owner with your next round.");
    // A pick answers the decision: it is no longer one to make.
    expect(forYou(view({ manifest: manifest({ attention: att }), threads: [pick] })).map((x) => x.text)).not.toContain("1 decision to make");
    const free = thread({ target: { type: "attention", index: 0 }, draft: true, comments: [{ body: "I choose: Nobody", draft: true }] });
    const other = summaryHTML(ctx(view({ manifest: manifest({ attention: att }), threads: [free] })));
    expect(other).toContain('<div class="dopt2 dother sel" data-act="att-other" data-i="0" role="radio" aria-checked="true">');
    expect(other).toContain('value="Nobody"');
    const said = thread({ target: { type: "attention", index: 1 } });
    expect(summaryHTML(ctx(view({ manifest: manifest({ attention: att }), threads: [said] })))).toContain('<span class="pill k-ok">answered</span>');
    // A draft comment is not an answer until sent, nor a thread left on an earlier form of the point.
    const unsent = thread({ target: { type: "attention", index: 1 }, draft: true, comments: [{ draft: true }] });
    const stale = thread({ target: { type: "attention", index: 1 }, pos: { path: "", start: 0, end: 0, outdated: false, missing: true } as ThreadView["pos"] });
    expect(summaryHTML(ctx(view({ manifest: manifest({ attention: att }), threads: [unsent, stale] })))).not.toContain(">answered<");
    // A pick on a point that changed since is no pick on the new point.
    const old = thread({ target: { type: "attention", index: 0 }, draft: true, comments: [{ body: "I choose: User", draft: true }], pos: { path: "", start: 0, end: 0, outdated: false, missing: true } as ThreadView["pos"] });
    const moved = summaryHTML(ctx(view({ manifest: manifest({ attention: att }), threads: [old] })));
    expect(moved).toContain('<button class="dopt2 sel" role="radio" aria-checked="true" data-act="att-pick" data-i="0" data-o="0">');
    expect(moved).not.toContain("picked, not sent yet");
    // The owner sees the choices, but does not pick against its own choice.
    expect(summaryHTML(ctx({ ...view({ manifest: manifest({ attention: att }) }), me: owner }))).toContain('data-o="1" disabled>');
  });

  it("shows an old owner's note nowhere among the points, even with a thread on it", () => {
    const v = view({ manifest: manifest({ attention: [{ kind: "note", text: "Machine load." }] }), threads: [thread({ target: { type: "attention", index: 0 } })] });
    expect(attentionRows(v)).toEqual([]);
    const html = summaryHTML(ctx(v));
    expect(html).not.toContain("Machine load.");
    expect(html).not.toContain("snotes");
  });

  it("words an agent's answer to a decision as an opinion on the choice, and keeps verified for a risk", () => {
    const att = [{ kind: "decision" as const, text: "Threshold?", options: ["a", "b"], choice: "a" }, { level: "risk" as const, text: "Lockfile." }];
    const answer = { pid: "revpid0000", name: "claude", answer: "verified" as const, note: null, at: "", revision: 2 };
    const point = (index: number, kind: AttentionKind) => ({ index, kind, level: null, text: "", options: [], choice: null, refs: [], since: null, answers: [answer], missing: [], unasked: [] });
    const html = summaryHTML(ctx(view({ manifest: manifest({ attention: att }), attention: [point(0, "decision"), point(1, "risk")] })));
    const decision = html.slice(html.indexOf('id="b-attention-0"'), html.indexOf('id="b-attention-1"'));
    // The card says it once, and next to the owner's choice for each reviewer who agrees; the answers, one by one, are in the fold.
    expect(decision.match(/agrees with the choice/g)).toHaveLength(2);
    expect(decision).toContain('<span class="av s dav" title="claude: agrees with the choice">c</span>');
    const opened = summaryHTML(ctx(view({ manifest: manifest({ attention: att }), attention: [point(0, "decision"), point(1, "risk")] }), { folds: { [pointFoldKey(0)]: true } }));
    expect(opened.slice(opened.indexOf('id="b-attention-0"'), opened.indexOf('id="b-attention-1"')).match(/agrees with the choice/g)).toHaveLength(3);
    expect(decision).not.toContain(">verified<");
    expect(html.slice(html.indexOf('id="b-attention-1"'))).toContain('<span class="pill k-ok">verified</span>');
  });

  it("opens on the Subject card: the title, where the branch goes, the summary and one Comment button", () => {
    const v = view({ manifest: manifest({ summary: "Exports the list.", details: "Built on a **stream**." }) });
    const html = summaryHTML(ctx(v));
    const card = html.slice(html.indexOf('id="b-summary"'), html.indexOf("</section>"));
    expect(html.indexOf('id="b-summary"')).toBeLessThan(html.indexOf("<b>For you:</b>"));
    expect(card).toContain(`<h1>${v.review.title}</h1>`);
    expect(card).toContain(`<code class="mono">${v.review.head} → ${v.review.base}</code> · by ${v.review.author.name}`);
    expect(card).toContain(" · updated ");
    expect(card).toContain('<div class="desc slead">Exports the list.</div>');
    expect(card.match(/data-act="t-comment"/g)).toHaveLength(1);
    expect(card).toContain(`data-target="${JSON.stringify({ type: "summary" }).replace(/"/g, "&quot;")}"`);
    expect(card).not.toContain("edit-review");
    expect(card).not.toContain("Comment on the whole review");
    expect(html).not.toContain("What changes");
    expect(html).not.toMatch(/revision \d|manifest version/);
    // The retired details of an older manifest are shown nowhere: the components say how it is built.
    expect(html).not.toContain("How it's built");
    expect(html).not.toContain("sbuilt");
    expect(html).not.toContain("stream");
  });

  it("dates the Subject card by the last publication, not by the viewer's own writes", () => {
    const v = view({ manifest: manifest({ summary: "Exports the list." }) });
    v.review = { ...v.review, createdAt: "2026-01-01T00:00:00Z", updatedAt: new Date().toISOString(), revisions: [{ n: 1, head: "h", base: "b", at: "2026-01-02T00:00:00Z" }] };
    expect(publishedAt(v)).toBe("2026-11-20T10:00:00Z");
    expect(publishedAt({ ...v, manifest: null })).toBe("2026-01-02T00:00:00Z");
    expect(publishedAt({ manifest: null, review: { ...v.review, revisions: [] } })).toBe("2026-01-01T00:00:00Z");
    expect(summaryHTML(ctx(v))).not.toContain("updated just now");
  });

  it("folds the description under Why?, closed by default and kept by the page", () => {
    const v = view({ manifest: manifest({ summary: "Exports the list." }) });
    v.review = { ...v.review, description: "Support copies the table **by hand**." };
    const html = summaryHTML(ctx(v));
    expect(html).toContain('<details class="swhy" data-keep="why"><summary>Why?</summary><div class="desc">Support copies the table <b>by hand</b>.</div></details>');
    expect(html.indexOf("slead")).toBeLessThan(html.indexOf("swhy"));
    // Without a summary the description is all there is: it is shown, not folded.
    const bare = view();
    bare.review = { ...bare.review, description: "Support copies the table." };
    const plain = summaryHTML(ctx(bare));
    expect(plain).not.toContain("swhy");
    expect(plain).toContain('<div class="desc slead">Support copies the table.</div>');
    expect(plain).toContain(`data-target="${JSON.stringify({ type: "review" }).replace(/"/g, "&quot;")}"`);
    bare.review = { ...bare.review, description: "" };
    expect(summaryHTML(ctx(bare))).toContain("No description.");
  });

  it("shows only the lead of a long summary written before the rules", () => {
    const long = `Exports the list. The writer streams rows to the file as it goes${", row after row".repeat(20)}.`;
    const html = summaryHTML(ctx(view({ manifest: manifest({ summary: long }) })));
    expect(html).toContain('<div class="desc slead">Exports the list.</div>');
    expect(html).not.toContain("How it's built");
    expect(html).not.toContain("The writer streams rows");
  });

  it("leaves component threads to the Architecture tab when there are diagrams", () => {
    const v = view({ manifest: manifest({ components, diagrams: [{ id: "d", title: "D", nodes: [], edges: [] }] }) });
    const c = ctx(v, { hasDiagrams: true });
    summaryHTML(c);
    expect(c.seen).not.toContain(JSON.stringify({ type: "component", id: "deps" }));
    const opened = ctx({ ...v, manifest: manifest({ components, attention, diagrams: [{ id: "d", title: "D", nodes: [], edges: [] }] }) }, { hasDiagrams: true, folds: { "att-0": true }, expanded: "deps" });
    expect(summaryHTML(opened)).toContain('title="Open the component">◇ Dependencies');
    expect(opened.seen).not.toContain(JSON.stringify({ type: "component", id: "deps" }));
  });

  it("stacks Subject, For you, Verification and Components in one column, the stale banner under the Subject", () => {
    const mv = { ...manifest({ summary: "Exports the list.", attention, components, media: [{ id: "shot", title: "Screen", after: "a.png" }] }), behind: 2 };
    const html = summaryHTML(ctx(view({ manifest: mv, files: [file("composer.json")] }), { hasDiagrams: true }));
    const at = (s: string) => html.indexOf(s);
    const blocks = [...html.matchAll(/data-block="([a-z-]+)"/g)].map((x) => x[1]);
    expect(blocks).toEqual(["subject", "for-you", "verification", "components"]);
    expect(at('id="b-summary"')).toBeLessThan(at("<h1>Export CSV</h1>"));
    expect(at('id="b-summary"')).toBeLessThan(at("The description may be out of date"));
    expect(at("The description may be out of date")).toBeLessThan(at('data-block="for-you"'));
    expect(at("<b>For you:</b>")).toBeGreaterThan(at('data-block="for-you"'));
    expect(at('id="b-attention-0"')).toBeLessThan(at('data-block="verification"'));
    expect(at("Screen")).toBeGreaterThan(at('data-block="verification"'));
    expect(at('data-block="components"')).toBeGreaterThan(at("Screen"));
    expect(html).not.toContain("sgrid");
  });

  it("stays useful without a manifest", () => {
    const v = view({ files: [file("a.ts"), file("b.ts", true)], threads: [thread({ target: { type: "review" } })] });
    const html = summaryHTML(ctx(v));
    expect(html).toContain("<b>For you:</b>");
    expect(html).toContain("Why: users asked.");
    expect(html).toContain("The owner has not described this branch yet.");
    expect(html).not.toContain("viewed");
    expect(html).toContain("No components described");
  });

  it("shows no Whole review section, whatever the threads on the whole review", () => {
    const block = (t: ThreadTarget) => (t.type === "review" ? '<div class="tblock">T1</div>' : "");
    for (const status of ["open", "resolved"] as const) {
      const v = view({ threads: [thread({ target: { type: "review" }, status })] });
      for (const m of [undefined, manifest({ components, attention })]) {
        const html = summaryHTML(ctx(m ? { ...v, manifest: m } : v, { block }));
        expect(html).not.toContain('id="b-review"');
        expect(html).not.toContain("<h2>Whole review</h2>");
        expect(html).not.toContain('<div class="tblock">T1</div>');
        // A thread on the whole review is started from the History tab's Review card, or from the Subject card
        // when there is no summary to comment on.
        expect(html).not.toContain("Comment on the whole review");
      }
    }
  });
});
