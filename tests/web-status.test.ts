import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_NAMES, COMMAND_OPTIONS, COMMON_OPTIONS } from "../src/cli/main.ts";
import { decide, prBlocked, reasonsText, shownReady } from "../src/core/approval.ts";
import type { Actor, ParticipantView, ReadinessReason, ReviewSummary, ThreadView } from "../src/core/model.ts";
import {
  alertPillsHTML, approveEffect, bannersHTML, createPrBoxHTML, decisionHTML, otherReasons, readinessPillHTML, participantChipsHTML, participantLine, participantsHTML, participantTone, sendPlan, verifyLeftHTML,
  type StatusView,
} from "../web/status.ts";
import { join as joinReview, publish, review, verdict } from "./review-fixture.ts";

function coreReasons(o: { approved?: string[]; waiting?: string[]; unpublished?: number; headLost?: boolean }): ReadinessReason[] {
  const r = review();
  publish(r);
  for (const name of o.approved ?? []) verdict(r, joinReview(r, name), "approve");
  for (const name of o.waiting ?? []) joinReview(r, name);
  return decide(r, { blocking: 0, disputed: 0, unpublished: o.unpublished ?? 0, headLost: o.headLost }).reasons;
}

function summary(o: Partial<ReviewSummary> = {}): ReviewSummary {
  const s: ReviewSummary = {
  id: 1,
  uid: "aaaaaaaaaa",
  title: "Export CSV",
  base: "main",
  head: "feat/csv",
  author: { name: "owner", agent: true, pid: "pppppppppp" },
  state: "open",
  revision: 2,
  published: 1,
  unpublishedCommits: 0,
  publishedHeadLost: false,
  branchBehind: false,
  round: 1,
  maxRounds: 5,
  counts: { open: 0, fixed: 0, disputed: 0, resolved: 0 },
  blocking: 0,
  toVerify: 0,
  approvedBy: [],
  humanApprover: null,
  createPrWhenReady: false,
  needsHuman: null,
  readyForPr: false,
  awaitingUser: false,
  autoApprove: false,
  pr: null,
  notReady: null,
  notReadyReasons: [],
  owner: { pid: "pppppppppp", name: "owner" },
  ownerUnreachable: null,
  reviewers: [],
  architecture: { state: "none", by: [] },
  updatedAt: "2026-11-20T10:00:00.000Z",
  lastActivity: null,
  branchMissing: false,
  ...o,
  };
  const reasons =
    o.notReadyReasons ??
    (s.readyForPr ? [] : coreReasons({ waiting: ["reviewer 1"], unpublished: s.unpublishedCommits, headLost: s.publishedHeadLost }));
  return { ...s, notReadyReasons: reasons, notReady: o.notReady !== undefined ? o.notReady : reasonsText(reasons) };
}

const participant = (o: Partial<ParticipantView>): ParticipantView => ({
  pid: "rrrrrrrrrr",
  role: "reviewer",
  name: "reviewer 1",
  joinedAt: "2026-11-20T10:00:00.000Z",
  state: "active",
  stoppedAt: null,
  counted: true,
  verdict: null,
  rounds: 0,
  mission: null,
  here: true,
  relayed: false,
  lastError: null,
  ...o,
});

const view = (o: { summary?: Partial<ReviewSummary>; participants?: ParticipantView[]; drafts?: number; architecture?: boolean; state?: "open" | "closed" } = {}): StatusView => ({
  me: { name: "Human Test", agent: false },
  summary: summary({ state: o.state ?? "open", ...o.summary }),
  participants: o.participants ?? [participant({ role: "owner", name: "owner", pid: "pppppppppp" }), participant({})],
  publication: { uid: "pubpubpub1", n: 1, revision: 1, review: o.architecture ? "architecture" : "code", at: "2026-11-20T10:00:00.000Z" },
  drafts: o.drafts ?? 0,
  review: {
    id: 1,
    state: o.state ?? "open",
    head: "feat/csv",
    base: "main",
    revisions: [
      { n: 1, head: "1111111111aaaaaaaaaa", base: "0000", at: "" },
      { n: 2, head: "2222222222bbbbbbbbbb", base: "0000", at: "" },
    ],
  },
});

const noLink = { link: null, linkError: null, busy: false };
const titles = (list: string[]) => list.map((h) => /<b>(.*?)<\/b>/.exec(h)?.[1]);

describe("UI: review state banners", () => {
  it('keeps a stable order and does not repeat in "Approved" what a banner already says', () => {
    const v = view({
      summary: {
        unpublishedCommits: 2,
        ownerUnreachable: { at: "", error: "HTTP response 503" },
        approvedBy: ["reviewer 1"],
        notReadyReasons: coreReasons({ approved: ["reviewer 1"], waiting: ["reviewer 2"], unpublished: 2 }),
      },
    });
    const b = bannersHTML(v, noLink);
    expect(titles(b)).toEqual(["2 commits not yet published by the owner", "The owner could not be notified", "Approved"]);
    expect(b[0]).toContain("lr publish");
    expect(b[2]).toContain("but not ready yet: waiting for approval from reviewer 2.");
    expect(b[2]).not.toContain("commits not yet");
    expect(otherReasons(v)).toEqual(["waiting for approval from reviewer 2"]);
  });

  it("explains a lost published head without counting unpublished commits, and a branch behind", () => {
    const lost = bannersHTML(view({ summary: { publishedHeadLost: true, unpublishedCommits: 3 } }), noLink);
    expect(titles(lost)).toEqual(["The branch no longer contains what was reviewed"]);
    expect(lost[0]).toContain("reset or rebase");
    expect(lost[0]).toContain("11111111");
    const behind = bannersHTML(view({ summary: { branchBehind: true } }), noLink);
    expect(titles(behind)).toEqual(["Local branch behind"]);
    expect(behind[0]).toContain("git merge --ff-only 11111111");
  });

  it("tells the user it is their turn once the agents approved, and says when the PR did not need them", () => {
    const user = [{ code: "user" as const, text: "no approval from the user yet" }];
    const turn = bannersHTML(view({ summary: { approvedBy: ["reviewer 1"], awaitingUser: true, notReadyReasons: user } }), noLink);
    expect(titles(turn)).toEqual(["Your turn"]);
    expect(turn[0]).toContain("The agents approved (reviewer 1). The PR now waits for your approval");
    const auto = bannersHTML(view({ summary: { readyForPr: true, notReady: null, approvedBy: ["reviewer 1"], autoApprove: true } }), noLink);
    expect(auto[0]).toContain("Approved by reviewer 1 (auto-approved: the user's approval was not required).");
  });

  it('offers "Create PR" when the review is ready', () => {
    const b = bannersHTML(view({ summary: { readyForPr: true, notReady: null, approvedBy: ["Human Test"] } }), noLink);
    expect(titles(b)).toEqual(["Ready for PR"]);
    expect(b[0]).toContain('data-act="pr-open"');
    expect(b[0]).toContain("lr create-pr --key &lt;key&gt;");
  });

  it("offers nothing more once the PR exists", () => {
    const pr = { url: "https://github.com/acme/app/pull/72", at: "2026-11-28T10:00:00Z" };
    const b = bannersHTML(view({ summary: { readyForPr: true, notReady: null, approvedBy: ["Human Test"], pr } }), noLink);
    expect(b.join("")).not.toContain('data-act="pr-open"');
    expect(titles(b)).toEqual([]);
  });

  it("does not show as ready a review whose branch is not found or behind", () => {
    const ready = { readyForPr: true, notReady: null, approvedBy: ["Human Test"] };
    for (const [extra, first, why] of [
      [{ branchMissing: true }, "Branch not found", "branch not found, reattach it"],
      [{ branchBehind: true }, "Local branch behind", "the local branch is behind the published head"],
    ] as const) {
      const v = view({ summary: { ...ready, ...extra } });
      const b = bannersHTML(v, noLink);
      expect(titles(b)).toEqual([first, "Approved"]);
      expect(b.join("")).not.toContain('data-act="pr-open"');
      expect(b[1]).toContain("the PR cannot be created from here");
      expect(b[1]).toContain(why);
      expect(shownReady(v.summary)).toBe(false);
      expect(approveEffect(v).text).toContain("will be approved, but the PR cannot be created from here");
    }
    expect(shownReady(view({ summary: ready }).summary)).toBe(true);
    expect(prBlocked(summary())).toBeNull();
  });

  it("offers the local branches of a review whose branch disappeared, except those already tracked", () => {
    const v = view({ summary: { branchMissing: true, unpublishedCommits: 1 } });
    expect(bannersHTML(v, noLink)).toHaveLength(1);
    expect(bannersHTML(v, noLink)[0]).toContain("Loading branches");
    const html = bannersHTML(v, {
      link: { branches: [{ name: "feat/csv-v2", contains: true, takenBy: null }, { name: "other", contains: false, takenBy: 4 }], current: "main" },
      linkError: null,
      busy: false,
    })[0]!;
    expect(html).toContain('<option value="feat/csv-v2">feat/csv-v2 · contains the reviewed commit</option>');
    expect(html).toContain('<option value="other" disabled>other · followed by #4</option>');
    expect(html).toContain('data-act="link"');
    const none = bannersHTML(v, { link: { branches: [], current: null }, linkError: null, busy: false })[0]!;
    expect(none).toContain("No local branch available");
    expect(bannersHTML(view({ summary: { branchMissing: true }, state: "closed" }), noLink)).toEqual([]);
  });

  it("shows alert pills that lead to the History tab", () => {
    expect(alertPillsHTML(view({ summary: { unpublishedCommits: 2 } }))).toContain(">2 unpublished</button>");
    expect(alertPillsHTML(view({ summary: { unpublishedCommits: 2, branchMissing: true } }))).toMatch(/^<button[^>]*>branch not found<\/button>$/);
    expect(alertPillsHTML(view())).toBe("");
  });
});

describe("UI: human decision", () => {
  it("highlights the decision when the agents wait for the human", () => {
    const html = decisionHTML(view({ summary: { needsHuman: "no consensus: reviewer 1 stopped without approving" } }), false);
    expect(html).toContain("Human decision needed");
    expect(html).toContain("urgent");
    expect(html).toMatch(/data-act="approve"\s*>/);
    expect(html).toContain('data-act="relaunch"');
  });

  it("also offers it with no decision needed, but not on a review that is ready, closed or without a publication", () => {
    expect(decisionHTML(view(), false)).toContain("Decide without waiting for the agents");
    const turn = decisionHTML(view({ summary: { awaitingUser: true, approvedBy: ["reviewer 1"] } }), false);
    expect(turn).toContain("<h2>Your decision</h2>");
    expect(turn).toContain("The agents approved. Approve to make the review ready for the PR");
    expect(turn).not.toContain("Not ready yet");
    expect(decisionHTML(view({ summary: { readyForPr: true, notReady: null } }), false)).toBe("");
    expect(decisionHTML(view({ state: "closed" }), false)).toBe("");
    expect(decisionHTML({ ...view(), publication: null }, false)).toBe("");
  });

  it('says what "Approve" would do, or why it is not possible', () => {
    expect(approveEffect(view())).toMatchObject({ ok: true, text: expect.stringMatching(/^Version 1 is approved and the review becomes ready for PR/) });
    expect(approveEffect(view({ summary: { unpublishedCommits: 1 } }))).toMatchObject({ ok: true, text: expect.stringContaining("the review will not be ready: 1 commit not yet published by the owner.") });
    expect(approveEffect(view({ summary: { publishedHeadLost: true, unpublishedCommits: 2 } }))).toMatchObject({
      ok: true,
      text: expect.stringMatching(/the review will not be ready: the branch no longer contains the reviewed commit \(aaaaaaaa[^;]*\.$/),
    });
    expect(otherReasons(view({ summary: { publishedHeadLost: true, unpublishedCommits: 2 } }))).toEqual(["waiting for approval from reviewer 1"]);
    expect(approveEffect(view({ architecture: true }))).toMatchObject({ ok: false, text: expect.stringContaining("does not count for the code") });
    expect(approveEffect(view({ drafts: 2 }))).toMatchObject({ ok: false, text: expect.stringContaining("You have 2 drafts") });
    expect(decisionHTML(view({ drafts: 2 }), false)).toMatch(/data-act="approve" disabled/);
    const me = view().me.name;
    expect(approveEffect(view({ summary: { humanApprover: me } }))).toEqual({ ok: false, text: "You have already approved the published version." });
    expect(approveEffect(view({ summary: { humanApprover: "Alice" } })).text).toBe("Alice (human) has already approved the published version.");
    expect(decisionHTML(view({ summary: { humanApprover: me, unpublishedCommits: 1 } }), false)).toMatch(/data-act="approve" disabled/);
  });

  it("says that fixes nobody verified keep the review from being ready, even approved", () => {
    expect(approveEffect(view({ summary: { toVerify: 1 } })).text).toBe(
      "Version 1 will be approved, but the review is not ready while 1 fix to verify is left: whoever opened it, or you, resolves or reopens it. The owner is notified.",
    );
    expect(approveEffect(view({ summary: { toVerify: 2 } })).text).toContain("while 2 fixes to verify are left: whoever opened them, or you, resolves or reopens them.");
    expect(approveEffect(view()).text).toContain("open threads no longer block it, only a fix nobody verified would");
  });

  it('offers "Create the PR once ready" with Approve, checked as the viewer left it', () => {
    expect(decisionHTML(view(), false)).toMatch(/data-act="approve" >Approve<\/button><label class="dchk"[^>]*><input type="checkbox" data-cpr checked/);
    expect(decisionHTML(view(), false, false)).toMatch(/<input type="checkbox" data-cpr  >Create the PR once ready/);
    // No checkbox when the approval is refused.
    expect(decisionHTML(view({ drafts: 2 }), false)).not.toContain("data-cpr");
    expect(createPrBoxHTML(true, true)).toMatch(/^<label class="cprw".*data-cpr checked disabled>Create the PR once ready<\/label>$/);
  });
});

describe("UI: fixes left to the human after their approval", () => {
  it("lists them with a link each and offers to resolve them all, and says nothing once none is left", () => {
    const html = verifyLeftHTML([7, 11], false);
    expect(html).toContain("<b>Approved, the PR waits for you</b>");
    expect(html).toContain('2 fixes only you can verify: <button class="lnk" data-act="jump" data-tid="7">T7</button>, <button class="lnk" data-act="jump" data-tid="11">T11</button>.');
    expect(html).toContain('<button class="btn sm pri" data-act="resolve-all" >Resolve all</button>');
    expect(verifyLeftHTML([7], true)).toContain("1 fix only you can verify");
    expect(verifyLeftHTML([7], true)).toContain('data-act="resolve-all" disabled>');
    expect(verifyLeftHTML([], false)).toBe("");
  });
});

describe("UI: readiness pill", () => {
  it('reads "ready for PR", or the fixes to verify that keep the review from it', () => {
    expect(readinessPillHTML(summary({ readyForPr: true, notReady: null, notReadyReasons: [] }), true)).toContain(">ready for PR</button>");
    expect(readinessPillHTML(summary({ toVerify: 2 }), true)).toMatch(/class="pill k-warn"[^>]*>2 fixes to verify<\/button>$/);
    expect(readinessPillHTML(summary({ toVerify: 1 }), true)).toContain(">1 fix to verify</button>");
    expect(readinessPillHTML(summary(), true)).toBe("");
    expect(readinessPillHTML(summary({ toVerify: 1 }), false)).toBe("");
    // Ready, but the PR cannot be created from here: neither pill.
    expect(readinessPillHTML(summary({ readyForPr: true, notReady: null, notReadyReasons: [], branchBehind: true }), true)).toBe("");
  });

  it("links the PR once created, even on a closed review", () => {
    const pr = { url: "https://github.com/acme/app/pull/72", at: "2026-11-28T10:00:00Z" };
    const ready = { readyForPr: true, notReady: null, notReadyReasons: [], pr };
    expect(readinessPillHTML(summary(ready), true)).toBe(
      '<a class="pill k-ok" href="https://github.com/acme/app/pull/72" target="_blank" rel="noreferrer noopener" title="Open the pull request created from the review">PR #72 ↗</a>',
    );
    expect(readinessPillHTML(summary({ ...ready, state: "closed" }), false)).toContain("PR #72 ↗");
    expect(readinessPillHTML(summary({ ...ready, pr: { ...pr, url: "" } }), true)).toBe('<span class="pill k-ok" title="Pull request created from the review">PR ↗</span>');
  });
});

describe("UI: more rounds", () => {
  const limited = (rounds: number, verdict: "changes" | "approve" | null = "changes") =>
    view({
      summary: {
        maxRounds: 3,
        needsHuman: "round limit reached: reviewer 1 used its 3 rounds without approving",
        reviewers: [{ pid: "rrrrrrrrrr", name: "reviewer 1", state: "active", counted: true, verdict, rounds, blocking: [], mission: null }],
      },
      participants: [participant({ role: "owner", name: "owner", pid: "pppppppppp" }), participant({ verdict, rounds })],
    });

  it("offers to raise the round limit when a reviewer still reviewing has used its rounds", () => {
    const html = decisionHTML(limited(3), false);
    expect(html).toContain('data-act="raise-rounds"');
    expect(html).toMatch(/id="max-rounds" type="number" min="4" value="4"/);
    expect(html).toContain("Each reviewer can send 3 rounds; reviewer 1 has used them.");
    expect(decisionHTML(limited(3), true)).toMatch(/data-act="raise-rounds" disabled/);
    expect(decisionHTML(limited(2), false)).not.toContain("raise-rounds");
    expect(decisionHTML(limited(3, "approve"), false)).not.toContain("raise-rounds");
  });

  it("lists the reviewers that have not approved, checked, so the human picks who goes on", () => {
    const v = limited(3);
    v.summary.reviewers.push(
      { pid: "ssssssssss", name: "reviewer 2", state: "active", counted: true, verdict: null, rounds: 1, blocking: [], mission: null },
      { pid: "tttttttttt", name: "reviewer 3", state: "active", counted: true, verdict: "approve", rounds: 2, blocking: [], mission: null },
      { pid: "uuuuuuuuuu", name: "gone", state: "removed", counted: false, verdict: null, rounds: 3, blocking: [], mission: null },
    );
    const html = decisionHTML(v, false);
    expect([...html.matchAll(/data-rr="(\w+)" data-blocking="[^"]*" checked/g)].map((m) => m[1])).toEqual(["rrrrrrrrrr", "ssssssssss"]);
    expect(html).toMatch(/<b>reviewer 1<\/b>\s*<span class="mut">3\/3 rounds · requests changes<\/span>/);
    expect(html).toMatch(/<b>reviewer 2<\/b>\s*<span class="mut">1\/3 rounds · has not approved<\/span>/);
    expect(html).toContain("The new limit applies to the reviewers that have not approved: keep those who go on, the others are removed from the review.");
    expect(decisionHTML(v, true)).toMatch(/data-rr="rrrrrrrrrr" data-blocking="" checked disabled/);
    v.summary.reviewers[0]!.blocking = [2, 5];
    expect(decisionHTML(v, false)).toMatch(/data-rr="rrrrrrrrrr" data-blocking="T2, T5" checked/);
    expect(decisionHTML(v, false)).toContain('<span class="dgone">if removed, T2, T5 no longer block</span>');
  });

  it("shows a removed reviewer as removed, not as joined before a relaunch", () => {
    const v = limited(3);
    v.participants[1] = participant({ state: "removed", counted: false, rounds: 3 });
    const html = participantsHTML(v);
    expect(html).toContain("removed by the human when the round limit was raised: no longer counts");
    expect(html).not.toContain("joined before the relaunch");
    expect(html).not.toContain("limit reached");
  });

  it("shows how many rounds each reviewer has used", () => {
    expect(participantsHTML(limited(3))).toMatch(/<b>reviewer 1<\/b>.*?<span class="minus">3\/3 rounds · limit reached<\/span>/s);
    expect(participantsHTML(limited(1))).toMatch(/<b>reviewer 1<\/b>.*?1\/3 rounds/s);
    expect(participantsHTML(limited(1))).not.toContain("limit reached");
  });
});

describe("UI: participants", () => {
  it("shows the state, the verdict and what this machine knows about the contact", () => {
    const html = participantsHTML(
      view({
        participants: [
          participant({ role: "owner", name: "owner", pid: "pppppppppp", lastError: { at: "", error: "ECONNREFUSED" } }),
          participant({ name: "reviewer 1", verdict: "approve" }),
          participant({ name: "reviewer 2", state: "relaunched", counted: false, stoppedAt: "2026-11-20T10:00:00.000Z" }),
          participant({ name: "reviewer 3", state: "unreachable", here: false }),
          participant({ name: "reviewer 4", relayed: true, verdict: "changes", mission: "Test the <b>UI</b>." }),
        ],
      }),
    );
    expect(html).toMatch(/<b>reviewer 4<\/b>.*?>reviewer<\/span>.*?<div class="pl2 pmis"><span class="term" data-term="mission"[^>]*>Mission<\/span>: Test the &lt;b&gt;UI&lt;\/b&gt;\.<\/div>/s);
    const text = html.replace(/<[^>]+>/g, "");
    expect(text.match(/Mission:/g)).toHaveLength(1);
    expect(participantLine(participant({ mission: "Check\n regressions." }))).toBe("reviewer 1: reviewer, active, has not reviewed the published version, mission: Check regressions.");
    expect(text).toContain("verdicts on version 1");
    expect(text).toContain("has not reviewed version 1");
    expect(html).toMatch(/<b>owner<\/b>.*?unreachable.*?sent version 1 for a code review.*?contact unreachable: ECONNREFUSED/s);
    expect(html).toMatch(/<b>reviewer 1<\/b>.*?active.*?Approved/s);
    expect(html).toMatch(/<b>reviewer 2<\/b>.*?relaunched/s);
    expect(html).toMatch(/<b>reviewer 3<\/b>.*?runs on another machine/s);
    expect(html).toMatch(/<b>reviewer 4<\/b>.*?Changes requested/s);
    expect(html).not.toContain("subagent");
    expect(participantsHTML(view({ participants: [] }))).toBe("");
  });

  it("sums up the participants by the color of their verdict", () => {
    expect(participantTone(participant({ verdict: "approve" }))).toBe("ok");
    expect(participantTone(participant({ verdict: "changes" }))).toBe("fix");
    expect(participantTone(participant({ state: "stopped" }))).toBe("off");
    expect(participantTone(participant({ role: "owner", lastError: { at: "", error: "x" } }))).toBe("fix");
    const chips = participantChipsHTML(view());
    expect(chips).toContain('data-tab="history"');
    expect(chips.match(/class="pchip /g)).toHaveLength(2);
  });
});

describe("UI: quoted commands", () => {
  it("only quotes lr commands and options that exist", () => {
    const dir = fileURLToPath(new URL("../web/", import.meta.url));
    const uses: string[][] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const text = readFileSync(join(dir, f), "utf8");
      for (const m of text.matchAll(/\blr ([a-z][a-z-]*)((?: +--?[a-z-]+(?: +[^\s`<|#"']+)?)*)/g)) uses.push([f, m[0], m[1]!, m[2]!]);
    }
    expect(uses.length).toBeGreaterThan(5);
    for (const [f, all, cmd, rest] of uses) {
      expect(COMMAND_NAMES, `${f}: ${all}`).toContain(cmd);
      const allowed = [...Object.keys(COMMAND_OPTIONS[cmd as keyof typeof COMMAND_OPTIONS]), ...COMMON_OPTIONS];
      for (const opt of rest!.match(/--[a-z-]+/g) ?? []) expect(allowed, `${f}: ${all}`).toContain(opt.slice(2));
    }
  });
});

describe("UI: submit button", () => {
  const me = { name: "alice", agent: false };
  const other = { name: "claude", agent: true };
  const noApproval = { approver: null, publication: 1 };
  const thread = (o: { draft?: boolean; kind?: string; author?: Actor; comments?: { draft: boolean; author: Actor; action?: string }[] }) =>
    ({ draft: o.draft ?? false, kind: o.kind ?? "question", author: o.author ?? other, comments: o.comments ?? [] }) as unknown as ThreadView;

  it("approves when the reviewer has no comment", () => {
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({})], me, ...noApproval })).toEqual({ label: "Approve review", verdict: "approve", scope: undefined });
  });

  it("requests changes when a draft asks for a fix, and only comments otherwise", () => {
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, kind: "fix", author: me })], me, ...noApproval })).toMatchObject({ label: "Submit round", verdict: "changes" });
    const reopen = thread({ kind: "fix", author: me, comments: [{ draft: false, author: me }, { draft: true, author: me, action: "reopen" }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [reopen], me, ...noApproval }).verdict).toBe("changes");
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, author: me })], me, ...noApproval })).toMatchObject({ label: "Submit round", verdict: "comment" });
    const reply = thread({ kind: "fix", comments: [{ draft: true, author: me }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [reply], me, ...noApproval }).verdict).toBe("comment");
  });

  it("tells actors apart by pid, not by name", () => {
    const agent = { name: "alice", agent: true, pid: "pppppppppp" };
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, kind: "fix", author: agent })], me, ...noApproval }).verdict).toBe("approve");
  });

  it('approves while sending the "resolved" replies, which are not comments', () => {
    const resolved = thread({ comments: [{ draft: true, author: me, action: "resolve" }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [resolved], me, ...noApproval }).verdict).toBe("approve");
  });

  it("ignores the drafts of others", () => {
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, author: other })], me, ...noApproval }).verdict).toBe("approve");
  });

  it("refuses to repeat an approval with nothing else to send, but still sends drafts and architecture approvals", () => {
    const approved = { approver: "alice", publication: 2 };
    expect(sendPlan({ author: false, archRequested: false, threads: [], me, ...approved })).toEqual({
      label: "Approved ✓",
      verdict: "approve",
      refused: "You have already approved the published version.",
    });
    expect(sendPlan({ author: false, archRequested: false, threads: [], me, approver: "bob", publication: 2 }).refused).toBe("bob (human) has already approved the published version.");
    const resolved = thread({ comments: [{ draft: true, author: me, action: "resolve" }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [resolved], me, ...approved }).refused).toBeUndefined();
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, author: me })], me, ...approved }).refused).toBeUndefined();
    expect(sendPlan({ author: false, archRequested: true, threads: [], me, ...approved }).refused).toBeUndefined();
  });

  it("applies to the architecture when the owner asked for it", () => {
    expect(sendPlan({ author: false, archRequested: true, threads: [], me, ...noApproval })).toEqual({ label: "Approve architecture", verdict: "approve", scope: "architecture" });
  });

  it("becomes Create PR… once the review is ready, unless drafts are left to send", () => {
    const approved = { approver: "alice", publication: 2 };
    expect(sendPlan({ author: false, archRequested: false, threads: [], me, ...approved, ready: true })).toEqual({ label: "Create PR…", pr: true });
    expect(sendPlan({ author: false, archRequested: false, threads: [], me, ...noApproval, ready: true })).toEqual({ label: "Create PR…", pr: true });
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, author: me })], me, ...approved, ready: true }).label).toBe("Submit round");
    const resolved = thread({ comments: [{ draft: true, author: me, action: "resolve" }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [resolved], me, ...approved, ready: true }).label).toBe("Approve review");
  });

  it("lets the owner submit its reply, without a verdict", () => {
    expect(sendPlan({ author: true, archRequested: true, threads: [thread({ draft: true, author: me })], me, ...noApproval })).toEqual({ label: "Submit reply" });
  });
});
