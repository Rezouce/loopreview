import { alreadyApprovedText, approvalRefusal, atRoundLimit, pendingReviewers, prBlocked, shownReady, toVerifyText, unpublishedText } from "../src/core/approval.ts";
import { shortSha } from "../src/core/text.ts";
import { defaultVerdict, draftsOf, hasComments } from "../src/core/turn.ts";
import type { Actor, ParticipantView, ReadinessCode, ReviewView, RoundScope, ThreadView, Verdict } from "../src/core/model.ts";
import type { LinkCandidates } from "./api.ts";
import { avatar, VERDICT_CLASS, VERDICT_LABEL } from "./ui.ts";
import { ago, esc } from "./util.ts";
import { termAttrs, VERDICT_TERM } from "./terms.ts";

export type StatusView = Pick<ReviewView, "me" | "summary" | "participants" | "publication" | "drafts"> & {
  review: Pick<ReviewView["review"], "id" | "state" | "head" | "base" | "revisions">;
};

/** A participant's state, worded the same wherever it appears: header, Summary, History. */
const STATE_LABEL: Record<ParticipantView["state"], string> = {
  active: "active",
  stopped: "stopped",
  unreachable: "unreachable",
  relaunched: "relaunched",
  removed: "removed",
};
const STATE_CLASS: Record<ParticipantView["state"], string> = { active: "k-ok", stopped: "", unreachable: "k-fix", relaunched: "k-warn", removed: "" };

const shownState = (p: ParticipantView): ParticipantView["state"] => (p.role === "owner" && p.lastError ? "unreachable" : p.state);

export function participantTone(p: ParticipantView): "ok" | "fix" | "info" | "off" {
  if (shownState(p) === "unreachable") return "fix";
  if (p.state !== "active" || !p.counted) return "off";
  if (p.role === "owner") return "info";
  if (p.verdict === "approve") return "ok";
  if (p.verdict === "changes") return "fix";
  return "info";
}

export function participantLine(p: ParticipantView): string {
  const bits = [p.role === "owner" ? "owner" : "reviewer", STATE_LABEL[shownState(p)]];
  if (p.role === "reviewer") bits.push(p.verdict ? VERDICT_LABEL[p.verdict].toLowerCase() : "has not reviewed the published version");
  if (p.role === "reviewer" && !p.counted && p.state !== "relaunched" && p.state !== "removed") bits.push("no longer counts");
  if (!p.here) bits.push("runs on another machine");
  if (p.mission) bits.push(`mission: ${p.mission.replace(/\s+/g, " ").trim()}`);
  return `${p.name}: ${bits.join(", ")}`;
}

export function participantChipsHTML(v: StatusView): string {
  if (!v.participants.length) return "";
  const title = v.participants.map(participantLine).join("\n");
  return `<button class="pchips" data-act="tab" data-tab="history" title="${esc(title)}" aria-label="Participants: ${esc(v.participants.map(participantLine).join("; "))}">${v.participants
    .map((p) => `<span class="pchip t-${participantTone(p)}">${avatar({ name: p.name, agent: true }, true)}</span>`)
    .join("")}</button>`;
}

export function alertPillsHTML(v: StatusView): string {
  const s = v.summary;
  if (v.review.state !== "open") return "";
  const pill = (cls: string, text: string, title: string) =>
    `<button class="pill ${cls}" data-act="tab" data-tab="history" title="${esc(title)}">${esc(text)}</button>`;
  return [
    s.branchMissing ? pill("k-fix", "branch not found", `Branch ${v.review.head} no longer exists here: attach the review to a local branch.`) : "",
    s.publishedHeadLost ? pill("k-fix", "reviewed code lost", "The branch no longer contains what was reviewed.") : "",
    !s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits > 0
      ? pill("k-info", `${s.unpublishedCommits} unpublished`, unpublishedText(s.unpublishedCommits))
      : "",
  ].join("");
}

/**
 * After the human approved: the fixes no reviewer will verify (ADR 0005), which keep the PR waiting on them. Each
 * one links to its thread; "Resolve all" resolves them and sends the round with the approval again. Nothing when
 * no such fix is left.
 */
export function verifyLeftHTML(fixes: number[], busy: boolean): string {
  if (!fixes.length) return "";
  const links = fixes.map((id) => `<button class="lnk" data-act="jump" data-tid="${id}">T${id}</button>`).join(", ");
  const what = fixes.length === 1 ? "1 fix only you can verify" : `${fixes.length} fixes only you can verify`;
  return `<div class="sincebar vleft" role="status" style="--kc:var(--warning)"><b>Approved, the PR waits for you</b><span>${what}: ${links}. Open them, or resolve them all if you already checked.</span><span class="sp"></span><button class="btn sm pri" data-act="resolve-all" ${busy ? "disabled" : ""}>Resolve all</button></div>`;
}

/** "PR #72 ↗": the link to the pull request created from the review. */
export function prPillHTML(url: string): string {
  const n = /\/pull\/(\d+)/.exec(url)?.[1];
  const label = `PR${n ? ` #${n}` : ""} ↗`;
  return /^https?:\/\//.test(url)
    ? `<a class="pill k-ok" href="${esc(url)}" target="_blank" rel="noreferrer noopener" title="Open the pull request created from the review">${label}</a>`
    : `<span class="pill k-ok" title="Pull request created from the review">${label}</span>`;
}

/** The readiness pill: the PR once created, "ready for PR", or the fixes nobody verified yet that keep it from being ready. */
export function readinessPillHTML(s: StatusView["summary"], open: boolean): string {
  if (s.pr) return prPillHTML(s.pr.url);
  if (!open) return "";
  if (shownReady(s)) return '<button class="pill k-ok" data-act="tab" data-tab="history" title="Create the PR from the History tab">ready for PR</button>';
  if (s.toVerify > 0) {
    return `<button class="pill k-warn" data-act="tab" data-tab="summary" title="${esc(
      "The owner says these threads are fixed, but nobody verified them yet: the review is not ready until whoever opened them (or you) resolves or reopens them.",
    )}">${esc(toVerifyText(s.toVerify))}</button>`;
  }
  return "";
}

export function participantsHTML(v: StatusView): string {
  if (!v.participants.length) return "";
  const rows = v.participants.map((p) => {
    const notes: string[] = [];
    if (p.role === "owner" && v.publication) {
      notes.push(esc(`sent version ${v.publication.revision} for ${v.publication.review === "architecture" ? "an architecture" : "a code"} review · ${ago(v.publication.at)}`));
    }
    if (p.role === "reviewer" && !p.counted && p.state !== "relaunched" && p.state !== "removed") notes.push("replaced: no longer counts");
    if (p.state === "removed") notes.push("removed by the human when the round limit was raised: no longer counts");
    if (p.role === "reviewer" && p.counted) {
      const max = v.summary.maxRounds;
      const text = esc(`${p.rounds}/${max} rounds`);
      notes.push(p.state === "active" && p.verdict !== "approve" && p.rounds >= max ? `<span class="minus">${text} · limit reached</span>` : text);
    }
    if (p.state !== "active" && p.stoppedAt) notes.push(esc(`${STATE_LABEL[p.state]} ${ago(p.stoppedAt)}`));
    if (!p.here) notes.push("runs on another machine: it is notified there");
    if (p.lastError) notes.push(`<span class="minus">contact unreachable: ${esc(p.lastError.error)}${p.lastError.at ? ` · ${ago(p.lastError.at)}` : ""}</span>`);
    const verdict =
      p.role === "owner"
        ? ""
        : p.verdict
          ? `<span class="pill ${VERDICT_CLASS[p.verdict]}"${termAttrs(VERDICT_TERM[p.verdict])}>${VERDICT_LABEL[p.verdict]}</span>`
          : `<span class="mut">${v.publication ? `has not reviewed version ${v.publication.revision}` : "has not reviewed the published version"}</span>`;
    return `<div class="part"><div class="pl1">${avatar({ name: p.name, agent: true }, true)}<b>${esc(p.name)}</b><span class="tag"${termAttrs(p.role === "owner" ? "owner" : "reviewer")}>${p.role}</span>
      <span class="pill ${STATE_CLASS[shownState(p)]}">${STATE_LABEL[shownState(p)]}</span>${verdict}</div>
      ${p.mission ? `<div class="pl2 pmis"><span class="term"${termAttrs("mission")}>Mission</span>: ${esc(p.mission)}</div>` : ""}
      ${notes.length ? `<div class="pl2">${notes.join(" · ")}</div>` : ""}</div>`;
  });
  return `<div class="card"><h2>Participants${v.publication ? ` <span class="c"><span class="term"${termAttrs("verdict")}>verdicts</span> on version ${v.publication.revision}</span>` : ""}</h2><div class="parts">${rows.join("")}</div></div>`;
}

const SHOWN_APART: ReadinessCode[] = ["unpublished", "head-lost", "closed"];

export function otherReasons(v: StatusView): string[] {
  return v.summary.notReadyReasons.filter((x) => !SHOWN_APART.includes(x.code)).map((x) => x.text);
}

const publishedHead = (v: StatusView) => v.review.revisions.find((x) => x.n === v.summary.published)?.head ?? "";

export interface BannerOptions {
  link: LinkCandidates | null;
  linkError: string | null;
  busy: boolean;
}

export function bannersHTML(v: StatusView, o: BannerOptions): string[] {
  const s = v.summary;
  const out: string[] = [];
  const open = v.review.state === "open";
  const banner = (color: string, title: string, text: string, extra = "") =>
    `<div class="banner" style="--kc:var(--${color})"><b>${title}</b><span>${text}</span>${extra}</div>`;
  if (open && s.branchMissing) out.push(linkBannerHTML(v, o));
  const head = publishedHead(v);
  if (open && s.publishedHeadLost) {
    out.push(
      banner(
        "destructive",
        "The branch no longer contains what was reviewed",
        `${esc(v.review.head)} was rewritten (reset or rebase) since it was reviewed: its commit <code class="mono">${esc(shortSha(head))}</code> is no longer there. ` +
          `The verdicts apply to code the PR would not contain: the owner must publish the current state (<code class="mono">lr publish</code>).`,
      ),
    );
  }
  if (open && s.branchBehind) {
    out.push(
      banner(
        "warning",
        "Local branch behind",
        `${esc(v.review.head)} does not have the published commit <code class="mono">${esc(shortSha(head))}</code> yet: nothing is lost, but the PR cannot be created from here. ` +
          `Update the branch: <code class="mono">git merge --ff-only ${esc(shortSha(head))}</code> (or <code class="mono">git pull</code>).`,
      ),
    );
  }
  if (open && !s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits > 0) {
    out.push(
      banner(
        "info",
        esc(unpublishedText(s.unpublishedCommits)),
        `They are neither notified nor reviewed until the owner publishes them (<code class="mono">lr publish</code>): the review cannot be ready before that.`,
      ),
    );
  }
  if (s.ownerUnreachable) {
    const when = s.ownerUnreachable.at ? ` · ${ago(s.ownerUnreachable.at)}` : "";
    out.push(
      banner(
        "destructive",
        "The owner could not be notified",
        `${esc(s.ownerUnreachable.error)}${when}. The next event will retry; the owner can also resume with <code class="mono">lr resume --key &lt;key&gt;</code>.`,
      ),
    );
  }
  const blocked = prBlocked(s);
  if (s.pr) {
    // The PR exists: its link is in the header, nothing is left to create.
  } else if (s.readyForPr && blocked) {
    out.push(banner("info", "Approved", `by ${esc(s.approvedBy.join(", "))}, but the PR cannot be created from here: ${esc(blocked)} (see above).`));
  } else if (s.readyForPr) {
    out.push(
      banner(
        "success",
        "Ready for PR",
        `Approved by ${esc(s.approvedBy.join(", "))}${s.autoApprove ? " (auto-approved: the user's approval was not required)" : ""}. ` +
          `Create it from here, or let the owner do it with <code class="mono">lr create-pr --key &lt;key&gt;</code>.`,
        `<span class="sp"></span><button class="btn sm pri" data-act="pr-open" ${o.busy ? "disabled" : ""}>Create PR…</button>`,
      ),
    );
  } else if (s.awaitingUser) {
    out.push(banner("info", "Your turn", `The agents approved (${esc(s.approvedBy.join(", "))}). The PR now waits for your approval: approve, or request changes.`));
  } else if (s.approvedBy.length) {
    const rest = otherReasons(v);
    out.push(banner("info", "Approved", `by ${esc(s.approvedBy.join(", "))}, but not ready yet${rest.length ? `: ${esc(rest.join("; "))}` : " (see above)"}.`));
  }
  return out;
}

function linkBannerHTML(v: StatusView, o: BannerOptions): string {
  const intro = `Branch <span class="br">${esc(v.review.head)}</span> no longer exists here (deleted or renamed). Attach the review to the local branch that replaces it: the review will follow it from now on.`;
  let form: string;
  if (o.linkError) form = `<span class="minus">${esc(o.linkError)}</span>`;
  else if (!o.link) form = '<span class="mut">Loading branches…</span>';
  else {
    const usable = o.link.branches.filter((b) => b.takenBy === null);
    form = usable.length
      ? `<select class="lsel" id="link-branch" aria-label="Local branch">${o.link.branches
          .map(
            (b) =>
              `<option value="${esc(b.name)}"${b.takenBy !== null ? " disabled" : ""}>${esc(b.name)}${b.contains ? " · contains the reviewed commit" : ""}${b.takenBy !== null ? ` · followed by #${b.takenBy}` : ""}</option>`,
          )
          .join("")}</select><button class="btn sm pri" data-act="link" ${o.busy ? "disabled" : ""}>Attach</button>`
      : '<span class="mut">No local branch available: fetch it (<code class="mono">git fetch</code>, then <code class="mono">git switch &lt;branch&gt;</code>) and reload.</span>';
  }
  return `<div class="banner wrap" style="--kc:var(--destructive)"><b>Branch not found</b><span>${intro}</span><div class="lform">${form}</div></div>`;
}

export function approveEffect(v: StatusView): { ok: boolean; text: string } {
  const s = v.summary;
  const pub = v.publication;
  const refused = approvalRefusal({
    id: v.review.id,
    publications: pub?.n ?? 0,
    seen: pub?.n ?? null,
    architecture: pub?.review === "architecture",
    approver: s.humanApprover,
    me: v.me.name,
    drafts: v.drafts,
  });
  if (refused || !pub) return { ok: false, text: refused?.text ?? "" };
  const blockers = s.notReadyReasons
    .filter((x) => x.code === "head-lost" || (x.code === "unpublished" && !s.branchMissing && !s.publishedHeadLost))
    .map((x) => x.text);
  if (blockers.length) return { ok: true, text: `Your approval will count for version ${pub.revision}, but the review will not be ready: ${blockers.join("; ")}.` };
  const blocked = prBlocked(s);
  if (blocked) return { ok: true, text: `Version ${pub.revision} will be approved, but the PR cannot be created from here: ${blocked}. The owner is notified.` };
  if (s.toVerify) {
    return {
      ok: true,
      text:
        `Version ${pub.revision} will be approved, but the review is not ready while ${toVerifyText(s.toVerify)} ${s.toVerify > 1 ? "are" : "is"} left: ` +
        `whoever opened ${s.toVerify > 1 ? "them" : "it"}, or you, resolves or reopens ${s.toVerify > 1 ? "them" : "it"}. The owner is notified.`,
    };
  }
  return {
    ok: true,
    text: `Version ${pub.revision} is approved and the review becomes ready for PR: open threads no longer block it, only a fix nobody verified would. The owner is notified.`,
  };
}

function raiseRoundsHTML(v: StatusView, busy: boolean): string {
  const s = v.summary;
  const pending = pendingReviewers(s.reviewers);
  const limited = pending.filter((x) => atRoundLimit(x, s.maxRounds));
  if (!limited.length) return "";
  const who = limited.map((x) => x.name).join(", ");
  const next = s.maxRounds + 1;
  const threads = (l: number[]) => l.map((n) => `T${n}`).join(", ");
  const picks = pending
    .map(
      (x) => `<label class="dpick"><input type="checkbox" data-rr="${esc(x.pid)}" data-blocking="${esc(threads(x.blocking))}" checked ${busy ? "disabled" : ""}><b>${esc(x.name)}</b>
        <span class="mut">${esc(`${x.rounds}/${s.maxRounds} rounds · ${x.verdict === "changes" ? "requests changes" : "has not approved"}`)}</span>${
          x.blocking.length
            ? `<span class="dgone">${esc(`if removed, ${threads(x.blocking)} no longer ${x.blocking.length > 1 ? "block" : "blocks"}`)}</span>`
            : ""
        }</label>`,
    )
    .join("");
  return `<div class="dopt"><span class="draise"><input class="lsel" id="max-rounds" type="number" min="${next}" value="${next}" aria-label="New round limit per reviewer">
    <button class="btn" data-act="raise-rounds" ${busy ? "disabled" : ""}>More rounds</button></span>
    <div class="dpicks"><span class="mut">${esc(
      `Each reviewer can send ${s.maxRounds} round${s.maxRounds === 1 ? "" : "s"}; ${who} ${limited.length > 1 ? "have" : "has"} used them. ` +
        `The new limit applies to the ${pending.length > 1 ? "reviewers" : "reviewer"} that ${pending.length > 1 ? "have" : "has"} not approved: ` +
        "keep those who go on, the others are removed from the review. The owner is notified.",
    )}</span>${picks}</div></div>`;
}

/** The checkbox that goes with every human approve: checked, the owner creates the PR once the review is ready. */
export function createPrBoxHTML(checked: boolean, busy: boolean, cls = "cprw"): string {
  return `<label class="${cls}" title="Checked, the owner is told to create the PR (with its description) as soon as the review is ready. Unchecked, you or the owner create it when you want."><input type="checkbox" data-cpr ${
    checked ? "checked" : ""
  } ${busy ? "disabled" : ""}>Create the PR once ready</label>`;
}

export function decisionHTML(v: StatusView, busy: boolean, createPr = true): string {
  const s = v.summary;
  if (v.review.state !== "open" || !v.publication || s.readyForPr) return "";
  const urgent = !!s.needsHuman;
  const a = approveEffect(v);
  const title = urgent ? "Human decision needed" : s.awaitingUser ? "Your decision" : "Decide without waiting for the agents";
  const why = urgent
    ? `${esc(s.needsHuman!)}. The agents stop here: it is up to you to decide.`
    : s.awaitingUser
      ? "The agents approved. Approve to make the review ready for the PR, or send a round that requests changes."
      : `Not ready yet: ${esc(s.notReady ?? "")}. You can decide now.`;
  return `<div class="card decide${urgent ? " urgent" : ""}" style="--kc:var(--${urgent ? "warning" : "border"})"><h2>${title}</h2>
    <p class="dwhy">${why}</p>
    <div class="dopts">
      <div class="dopt"><span class="dapp"><button class="btn${urgent ? " pri" : ""}" data-act="approve" ${a.ok && !busy ? "" : "disabled"}>Approve</button>${
        a.ok ? createPrBoxHTML(createPr, busy, "dchk") : ""
      }</span><span class="mut">${esc(a.text)}</span></div>
      ${raiseRoundsHTML(v, busy)}
      <div class="dopt"><button class="btn" data-act="relaunch" ${busy ? "disabled" : ""}>Relaunch reviewers…</button><span class="mut">The current verdicts no longer count, the reviewers still reviewing stop, and the new reviewers start with no round used. The owner is notified to launch new reviewers.</span></div>
    </div></div>`;
}

export interface SendPlan {
  label: string;
  verdict?: Verdict;
  scope?: RoundScope;
  /** Why the button is disabled: the round would only repeat an approval already given. */
  refused?: string;
  /** The button opens the "Create PR…" flow instead of sending a round. */
  pr?: true;
}

/**
 * The main button follows the viewer's state: their drafts first (Submit round), then a review ready for the PR
 * (Create PR…), then their approval already given (Approved ✓, disabled), else Approve review.
 */
export function sendPlan(o: {
  author: boolean;
  archRequested: boolean;
  threads: ThreadView[];
  me: Actor;
  approver: string | null;
  publication: number;
  ready?: boolean;
}): SendPlan {
  const drafts = draftsOf(o.threads, o.me);
  const none = !drafts.threads.length && !drafts.replies.length;
  if (o.ready && none) return { label: "Create PR…", pr: true };
  if (o.author) return { label: "Submit reply" };
  const scope: RoundScope | undefined = o.archRequested ? "architecture" : undefined;
  if (hasComments(drafts)) return { label: scope ? "Submit architecture round" : "Submit round", verdict: defaultVerdict(drafts), scope };
  if (!scope && o.approver !== null && none) {
    return { label: "Approved ✓", verdict: "approve", refused: alreadyApprovedText(o.approver, o.me.name, o.publication) };
  }
  return { label: scope ? "Approve architecture" : "Approve review", verdict: "approve", scope };
}
