import { describe, expect, it } from "vitest";
import type { Actor, Participant, Round } from "../src/core/model.ts";
import { checkedRows, checksCardHTML, checksFoldKey, type ChecksView } from "../web/checks.ts";

const me: Actor = { name: "alice", agent: false };
const owner: Actor = { name: "codex", agent: true, pid: "ownerpid00" };
const tester: Actor = { name: "tester", agent: true, pid: "testpid000" };
const reader: Actor = { name: "reader", agent: true, pid: "readpid000" };
const bob: Actor = { name: "bob", agent: false };

let id = 1;
const round = (author: Actor, o: Partial<Round> = {}): Round => ({
  id: id++,
  uid: `r${id}`,
  author,
  role: author === owner ? "author" : "reviewer",
  verdict: "approve",
  body: "",
  at: "2026-11-20T10:00:00Z",
  revision: 1,
  threadIds: [],
  commentRefs: [],
  ...o,
});

const participant = (a: Actor, o: Partial<Participant> = {}): Participant =>
  ({ pid: a.pid!, name: a.name, role: a === owner ? "owner" : "reviewer", agent: true, joinedAt: "2026-11-20T09:00:00Z", ...o }) as Participant;

function view(rounds: Round[], participants: Participant[] = [participant(owner), participant(tester), participant(reader)], revision = 2, viewer = me): ChecksView {
  return {
    me: viewer,
    review: { id: 1, uid: "rrrrrrrrrr", participants, rounds } as unknown as ChecksView["review"],
    summary: { revision } as ChecksView["summary"],
  };
}

const checks = [
  { how: "ran" as const, what: "npm test", result: "12 pass" },
  { how: "browser" as const, what: "the export at 390px" },
];

describe("checkedRows", () => {
  it("gives each reviewer their latest round, with the checks, and their earlier rounds newest first", () => {
    const rows = checkedRows(
      view([
        round(owner, { revision: 1 }),
        round(tester, { verdict: "changes", revision: 1, body: "Found a bug.", checks: [{ how: "read", what: "the diff" }] }),
        round(owner, { revision: 2 }),
        round(tester, { revision: 2, body: "The fix works.", checks, scope: "architecture" }),
      ]),
    );
    expect(rows.map((r) => r.name)).toEqual(["tester", "reader"]);
    const [t, r] = rows;
    expect(t!.latest).toMatchObject({ verdict: "approve", revision: 2, older: false, architecture: true, checks, lead: "", body: "The fix works.", more: true });
    expect(t!.earlier.map((e) => [e.verdict, e.revision, e.older])).toEqual([["changes", 1, true]]);
    // A reviewer who joined and sent nothing yet still has a row.
    expect(r).toMatchObject({ name: "reader", latest: null, earlier: [] });
  });

  it("leads with the body's first sentences for a round without checks, and marks a round on older code", () => {
    const body = "Read the whole diff. Ran typecheck and 399 tests: all pass. " + "Then many more details about every file. ".repeat(10);
    const [row] = checkedRows(view([round(reader, { verdict: "comment", revision: 1, body })], [participant(reader)]));
    expect(row!.latest).toMatchObject({ older: true, checks: [], lead: "Read the whole diff. Ran typecheck and 399 tests: all pass. Then many more details about every file. Then many more details about every file. Then many more details about every file.", more: true });
    const [short] = checkedRows(view([round(reader, { revision: 2, body: "Ran the tests." })], [participant(reader)]));
    expect(short!.latest).toMatchObject({ older: false, lead: "Ran the tests.", more: false });
    const [checked] = checkedRows(view([round(reader, { revision: 2, checks })], [participant(reader)]));
    expect(checked!.latest!.more).toBe(false);
  });

  it("leaves out the viewer, the owner, and reviewers who stopped without sending a round", () => {
    const parts = [participant(owner), participant(tester, { mission: "Test the UI.", stopped: { at: "x", reason: "relaunched" } }), participant(reader, { stopped: { at: "x", reason: "stopped" } })];
    const rows = checkedRows(view([round(me, { body: "Mine." }), round(bob, { body: "Bob checked it." }), round(tester, { body: "Done." })], parts));
    expect(rows.map((r) => [r.name, r.stopped, r.mission])).toEqual([
      ["bob", null, null],
      ["tester", "relaunched", "Test the UI."],
    ]);
    // The row names the state as the header and History do (STATE_LABEL), not a plain "stopped".
    expect(checksCardHTML(checkedRows(view([round(tester, { body: "Done." })], parts)))).toContain('<span class="mut">relaunched</span>');
    // A reviewer agent viewing the page does not see their own row.
    expect(checkedRows(view([round(tester, { body: "x" })], [participant(tester)], 2, tester))).toEqual([]);
  });

  it("names a reviewer by their current participant name", () => {
    const [row] = checkedRows(view([round({ ...tester, name: "old name" })], [participant(tester, { name: "ui" })]));
    expect(row!.name).toBe("ui");
  });
});

describe("earlier rounds shown inline", () => {
  const at = (h: number) => `2026-11-20T${String(h).padStart(2, "0")}:00:00Z`;
  const withManifest = (rounds: Round[], manifestAt: string): ChecksView => ({
    ...view(rounds, [participant(reader)], 5),
    manifest: { current: { at: manifestAt } } as ChecksView["manifest"] & object,
  });
  // Five prose rounds: the first, before the current manifest, ran everything; the last is a short follow-up.
  const rounds = () => [
    round(reader, { at: at(1), revision: 1, verdict: "changes", body: "Ran the suite and drove the UI in Chrome. Found a bug." }),
    round(reader, { at: at(3), revision: 2, verdict: "changes", body: "Ran the tests again: 2 fail." }),
    round(reader, { at: at(4), revision: 3, body: "Re-ran the failing tests.", checks: [{ how: "ran", what: "npm test", result: "2 fail" }, { how: "read", what: "the fix" }] }),
    round(reader, { at: at(5), revision: 4, body: "Read the diff since revision 3." }),
    round(reader, { at: at(6), revision: 5, body: "The two fixes answer the threads." }),
  ];

  it("lists, under a latest round without checks, the earlier rounds on the current manifest, newest first, at most three", () => {
    const [row] = checkedRows(withManifest(rounds(), at(2)));
    expect(row!.recent.map((e) => e.revision)).toEqual([4, 3, 2]);
    expect(row!.earlier.map((e) => e.revision)).toEqual([4, 3, 2, 1]);
    // Without a manifest every earlier round counts, still at most three.
    const [all] = checkedRows(view(rounds(), [participant(reader)], 5));
    expect(all!.recent.map((e) => e.revision)).toEqual([4, 3, 2]);
    // A round before the current manifest stays under "more".
    const [later] = checkedRows(withManifest(rounds(), at(4)));
    expect(later!.recent.map((e) => e.revision)).toEqual([4, 3]);
  });

  it("shows none when the latest round lists its checks", () => {
    const list = rounds();
    list.at(-1)!.checks = [{ how: "ran", what: "npm test" }];
    expect(checkedRows(withManifest(list, at(2)))[0]!.recent).toEqual([]);
  });

  it("renders one line per earlier round labelled with its revision, and counts only the rest under more", () => {
    const rows = checkedRows(withManifest(rounds(), at(2)));
    const html = checksCardHTML(rows);
    expect(html.match(/class="crec"/g)).toHaveLength(3);
    expect(html).toContain('<span class="crev">revision 4</span><div class="crl">Read the diff since revision 3.</div>');
    // Each check keeps its result, so a failure does not read like a pass.
    expect(html).toContain('<span class="crev">revision 3</span><div class="crl">npm test → 2 fail; the fix</div>');
    // A round that requested changes is marked on its line, and only that one.
    expect(html).toMatch(/<span class="crev">revision 2<\/span><span class="pill k-fix crv"[^>]*>changes<\/span><div class="crl">Ran the tests again: 2 fail\.<\/div>/);
    expect(html.match(/class="pill k-fix crv"/g)).toHaveLength(1);
    expect(html).toContain(">more · 1 older round</button>");
    expect(html).not.toContain("Ran the suite and drove the UI");
    // Opened, every earlier round is shown whole and the one-line versions go away.
    const open = checksCardHTML(rows, { [checksFoldKey(rows[0]!)]: true });
    expect(open).not.toContain('class="crec"');
    expect(open).toContain("Ran the suite and drove the UI");
    // With every earlier round inline, "more" names nothing hidden.
    const [two] = checkedRows(withManifest(rounds().slice(3), at(2)));
    expect(checksCardHTML([two!])).toContain('aria-expanded="false">more</button>');
  });
});

describe("checksCardHTML", () => {
  it("says in one line when no reviewer has sent a round", () => {
    expect(checksCardHTML([])).toContain("No reviewer has sent a round yet.");
  });

  it("lists the checks, the verdict, the revision and older code, with the details folded", () => {
    const rows = checkedRows(
      view([
        round(tester, { revision: 1, verdict: "changes", body: "Bug.", checks: [{ how: "read", what: "the <diff>" }] }),
        round(tester, { revision: 2, body: "Fixed.", checks }),
        round(reader, { revision: 1, verdict: "comment", body: "I read the code. " + "More. ".repeat(60) }),
      ]),
    );
    const html = checksCardHTML(rows);
    expect(html).toContain('id="b-checks"');
    expect(html).toContain('<span class="chow h-ran" title="ran a command, a script or the tests">ran</span><span class="cwhat">npm test<span class="cres"> → 12 pass</span></span>');
    expect(html).toContain("Approved</span><span class=\"mut\">revision 2");
    expect(html.match(/older code/g)).toHaveLength(1);
    expect(html).toContain(`data-key="${checksFoldKey(rows[0]!)}" aria-expanded="false">more · 1 earlier round</button>`);
    expect(html).toContain('<div class="desc clead">');
    // Folded: the earlier round and the full bodies are not rendered.
    expect(html).not.toContain("the &lt;diff&gt;");
    expect(html).not.toContain("Fixed.");

    const open = checksCardHTML(rows, { [checksFoldKey(rows[0]!)]: true, [checksFoldKey(rows[1]!)]: true });
    expect(open).toContain("the &lt;diff&gt;");
    expect(open).toContain("Fixed.");
    expect(open).toContain('aria-expanded="true">less</button>');
    // Opened, a round without checks shows its body once, in place of its lead.
    expect(open).not.toContain('class="desc clead"');
    expect(open.match(/I read the code\./g)).toHaveLength(1);
  });

  it("shows a reviewer with no round yet in one line, without a toggle", () => {
    const html = checksCardHTML(checkedRows(view([], [participant(reader)])));
    expect(html).toContain("no round yet");
    expect(html).not.toContain('data-act="fold"');
  });
});
