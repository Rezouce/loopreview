import { prBlocked, shownReady } from "../src/core/approval.ts";
import type { Actor, ParticipantView, ReviewView, RoundScope, ThreadView, Verdict } from "../src/core/model.ts";
import type { LinkCandidates } from "./api.ts";
import { avatar, VERDICT_CLASS, VERDICT_LABEL } from "./ui.ts";
import { ago, esc, plural } from "./util.ts";

/**
 * State of the review on the agents' side, as pure functions: participants panel, its compact summary,
 * banners (branch, unpublished commits, owner unreachable, ready for PR) and human decision.
 * The texts only cite commands that exist (lr publish, lr resume --key, lr create-pr --key).
 */

export type StatusView = Pick<ReviewView, "me" | "summary" | "participants" | "publication" | "drafts"> & {
  review: Pick<ReviewView["review"], "id" | "state" | "head" | "base" | "revisions">;
};

const short = (sha: string) => sha.slice(0, 8);

const STATE_LABEL: Record<ParticipantView["state"], string> = {
  active: "active",
  stopped: "stopped",
  unreachable: "unreachable",
  relaunched: "relaunched",
};
const STATE_CLASS: Record<ParticipantView["state"], string> = { active: "k-ok", stopped: "", unreachable: "k-fix", relaunched: "k-warn" };

/** Shown state: an owner whose last notification failed is unreachable (it never stops). */
export const shownState = (p: ParticipantView): ParticipantView["state"] => (p.role === "owner" && p.lastError ? "unreachable" : p.state);

/** Color of a participant's dot in the compact summary: its verdict, otherwise its state. */
export function participantTone(p: ParticipantView): "ok" | "fix" | "info" | "off" {
  if (shownState(p) === "unreachable") return "fix";
  if (p.state !== "active" || !p.counted) return "off";
  if (p.role === "owner") return "info";
  if (p.verdict === "approve") return "ok";
  if (p.verdict === "changes") return "fix";
  return "info";
}

/** One line of text per participant (tooltip of the compact summary, screen readers). */
export function participantLine(p: ParticipantView): string {
  const bits = [p.role === "owner" ? "owner" : "reviewer", STATE_LABEL[shownState(p)]];
  if (p.role === "reviewer") bits.push(p.verdict ? VERDICT_LABEL[p.verdict].toLowerCase() : "no verdict on the last publication");
  if (p.role === "reviewer" && !p.counted && p.state !== "relaunched") bits.push("no longer counts");
  if (!p.here) bits.push("its key is on another machine");
  if (p.mission) bits.push(`mission: ${p.mission.replace(/\s+/g, " ").trim()}`);
  return `${p.name}: ${bits.join(", ")}`;
}

/** Compact summary, visible from every tab: one avatar per participant, in the color of its verdict. */
export function participantChipsHTML(v: StatusView): string {
  if (!v.participants.length) return "";
  const title = v.participants.map(participantLine).join("\n");
  return `<button class="pchips" data-act="tab" data-tab="activity" title="${esc(title)}" aria-label="Participants: ${esc(v.participants.map(participantLine).join("; "))}">${v.participants
    .map((p) => `<span class="pchip t-${participantTone(p)}">${avatar({ name: p.name, agent: true }, true)}</span>`)
    .join("")}</button>`;
}

/** Alert pills of the top bar: they lead to the Activity tab, where the full banners are. */
export function alertPillsHTML(v: StatusView): string {
  const s = v.summary;
  if (v.review.state !== "open") return "";
  const pill = (cls: string, text: string, title: string) =>
    `<button class="pill ${cls}" data-act="tab" data-tab="activity" title="${esc(title)}">${esc(text)}</button>`;
  return [
    s.branchMissing ? pill("k-fix", "branch not found", `Branch ${v.review.head} no longer exists here: attach the review to a local branch.`) : "",
    s.publishedHeadLost ? pill("k-fix", "published head lost", "The branch no longer contains what was reviewed.") : "",
    !s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits > 0
      ? pill("k-info", `${s.unpublishedCommits} unpublished`, unpublishedText(s.unpublishedCommits))
      : "",
  ].join("");
}

const unpublishedText = (n: number) => `${plural(n, "commit not yet published", "commits not yet published")} by the owner`;

/** Participants panel (Activity tab). */
export function participantsHTML(v: StatusView): string {
  if (!v.participants.length) return "";
  const rows = v.participants.map((p) => {
    // Already escaped: each note is HTML.
    const notes: string[] = [];
    if (p.role === "owner" && v.publication) {
      notes.push(esc(`publication ${v.publication.n} (${v.publication.review} review) · revision ${v.publication.revision} · ${ago(v.publication.at)}`));
    }
    if (p.role === "reviewer" && !p.counted && p.state !== "relaunched") notes.push("joined before the relaunch: no longer counts");
    if (p.state !== "active" && p.stoppedAt) notes.push(esc(`${STATE_LABEL[p.state]} ${ago(p.stoppedAt)}`));
    if (p.relayed) notes.push("subagent: its notifications go through the owner");
    if (!p.here) notes.push("its key is on another machine: it is notified there by lr sync");
    if (p.lastError) notes.push(`<span class="minus">contact unreachable: ${esc(p.lastError.error)}${p.lastError.at ? ` · ${ago(p.lastError.at)}` : ""}</span>`);
    const verdict =
      p.role === "owner"
        ? ""
        : p.verdict
          ? `<span class="pill ${VERDICT_CLASS[p.verdict]}">${VERDICT_LABEL[p.verdict]}</span>`
          : '<span class="mut">no verdict on the last publication</span>';
    return `<div class="part"><div class="pl1">${avatar({ name: p.name, agent: true }, true)}<b>${esc(p.name)}</b><span class="tag">${p.role}</span>
      <span class="pill ${STATE_CLASS[shownState(p)]}">${STATE_LABEL[shownState(p)]}</span>${verdict}</div>
      ${p.mission ? `<div class="pl2 pmis">Mission: ${esc(p.mission)}</div>` : ""}
      ${notes.length ? `<div class="pl2">${notes.join(" · ")}</div>` : ""}</div>`;
  });
  const n = v.publication?.n;
  return `<div class="card"><h2>Participants${n ? ` <span class="c">verdicts on publication ${n}</span>` : ""}</h2><div class="parts">${rows.join("")}</div></div>`;
}

/**
 * Reasons in `notReady` that are not already in a banner (unpublished commits, published head
 * lost, review closed): the "Approved, but not ready" banner does not repeat them.
 */
export function otherReasons(v: StatusView): string[] {
  const s = v.summary;
  return (s.notReady ?? "")
    .split("; ")
    .filter(Boolean)
    .filter((x) => !/commits? not yet published by the owner$/.test(x))
    .filter((x) => !x.startsWith("the branch no longer contains the published head"))
    .filter((x) => x !== "the review is closed");
}

/** Same rule as the server ("ready" counter of the project list). */
export { prBlocked, shownReady };

/** Published head (that of the owner's last publication). */
const publishedHead = (v: StatusView) => v.review.revisions.find((x) => x.n === v.summary.published)?.head ?? "";

export interface BannerOptions {
  /** Branches offered to reattach a review whose branch disappeared (null: loading). */
  link: LinkCandidates | null;
  linkError: string | null;
  busy: boolean;
}

/**
 * Banners of the Activity tab, in a stable order: branch not found, published head lost,
 * branch behind, unpublished commits (irrelevant when the branch disappeared: counted on its
 * last known revision), owner unreachable, then ready for PR (or approved but not
 * ready). The human decision has its own card (`decisionHTML`).
 */
export function bannersHTML(v: StatusView, o: BannerOptions): string[] {
  const s = v.summary;
  const out: string[] = [];
  const open = v.review.state === "open";
  const banner = (color: string, title: string, text: string, extra = "") =>
    `<div class="banner" style="--kc:var(--${color})"><b>${title}</b><span>${text}</span>${extra}</div>`;
  if (open && s.branchMissing) out.push(linkBannerHTML(v, o));
  const head = publishedHead(v);
  const pub = v.publication ? `publication ${v.publication.n}` : "the last publication";
  if (open && s.publishedHeadLost) {
    out.push(
      banner(
        "destructive",
        "The branch no longer contains what was reviewed",
        `${esc(v.review.head)} was rewritten (reset or rebase) since ${pub}: its commit <code class="mono">${esc(short(head))}</code> is no longer there. ` +
          `The verdicts apply to code the PR would not contain: the owner must publish the current state (<code class="mono">lr publish</code>).`,
      ),
    );
  }
  if (open && s.branchBehind) {
    out.push(
      banner(
        "warning",
        "Local branch behind",
        `${esc(v.review.head)} does not have the published commit <code class="mono">${esc(short(head))}</code> yet: nothing is lost, but the PR cannot be created from here. ` +
          `Update the branch: <code class="mono">git merge --ff-only ${esc(short(head))}</code> (or <code class="mono">git pull</code>).`,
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
  // The last notification to the owner failed: it does not know a review is waiting for it.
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
  if (s.readyForPr && blocked) {
    // Approved, but the PR would start from a missing or outdated branch: no button.
    out.push(banner("info", "Approved", `by ${esc(s.approvedBy.join(", "))}, but the PR cannot be created from here: ${esc(blocked)} (see above).`));
  } else if (s.readyForPr) {
    out.push(
      banner(
        "success",
        "Ready for PR",
        `Approved by ${esc(s.approvedBy.join(", "))}. Create it from here, or let the owner do it with <code class="mono">lr create-pr --key &lt;key&gt;</code>.`,
        `<span class="sp"></span><button class="btn sm pri" data-act="pr-open" ${o.busy ? "disabled" : ""}>Create PR…</button>`,
      ),
    );
  } else if (s.approvedBy.length) {
    // The reason comes from the approval rule (summary.notReady), minus what a banner already says.
    const rest = otherReasons(v);
    out.push(banner("info", "Approved", `by ${esc(s.approvedBy.join(", "))}, but not ready yet${rest.length ? `: ${esc(rest.join("; "))}` : " (see above)"}.`));
  }
  return out;
}

/** Banner of a review whose branch disappeared: pick the local branch that replaces it. */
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
              `<option value="${esc(b.name)}"${b.takenBy !== null ? " disabled" : ""}>${esc(b.name)}${b.contains ? " · contains the published head" : ""}${b.takenBy !== null ? ` · followed by #${b.takenBy}` : ""}</option>`,
          )
          .join("")}</select><button class="btn sm pri" data-act="link" ${o.busy ? "disabled" : ""}>Attach</button>`
      : '<span class="mut">No local branch available: fetch it (<code class="mono">git fetch</code>, then <code class="mono">git switch &lt;branch&gt;</code>) and reload.</span>';
  }
  return `<div class="banner wrap" style="--kc:var(--destructive)"><b>Branch not found</b><span>${intro}</span><div class="lform">${form}</div></div>`;
}

/** What "Approve" would do, or why it is not possible. */
export function approveEffect(v: StatusView): { ok: boolean; text: string } {
  const s = v.summary;
  const pub = v.publication;
  if (!pub) return { ok: false, text: "No publication from the owner to approve." };
  if (pub.review === "architecture") {
    return { ok: false, text: "The last publication is an architecture review: a human approval there does not count for the code. The owner must publish the code." };
  }
  if (v.drafts) return { ok: false, text: `You have ${plural(v.drafts, "draft")}: submit them with your round or delete them before approving.` };
  const blockers = [
    ...(s.publishedHeadLost ? ["the branch no longer contains the published head"] : []),
    ...(!s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits ? [unpublishedText(s.unpublishedCommits)] : []),
  ];
  if (blockers.length) return { ok: true, text: `Your approval will count for publication ${pub.n}, but the review will not be ready: ${blockers.join("; ")}.` };
  const blocked = prBlocked(s);
  if (blocked) return { ok: true, text: `Publication ${pub.n} (revision ${pub.revision}) will be approved, but the PR cannot be created from here: ${blocked}. The owner is notified.` };
  return { ok: true, text: `Publication ${pub.n} (revision ${pub.revision}) is approved and the review becomes ready for PR, whatever threads are open. The owner is notified.` };
}

/**
 * Human decision card. Highlighted when the agents wait for the human (`needsHuman`), and also
 * offered when the review is simply not ready yet: the human can decide without waiting
 * (approve right away, or relaunch reviewers that go round in circles).
 */
export function decisionHTML(v: StatusView, busy: boolean): string {
  const s = v.summary;
  if (v.review.state !== "open" || !v.publication || s.readyForPr) return "";
  const urgent = !!s.needsHuman;
  const a = approveEffect(v);
  const title = urgent ? "Human decision needed" : "Decide without waiting for the agents";
  const why = urgent
    ? `${esc(s.needsHuman!)}. The agents stop here: it is up to you to decide.`
    : `Not ready yet: ${esc(s.notReady ?? "")}. You can decide now.`;
  return `<div class="card decide${urgent ? " urgent" : ""}" style="--kc:var(--${urgent ? "warning" : "border"})"><h2>${title}</h2>
    <p class="dwhy">${why}</p>
    <div class="dopts">
      <div class="dopt"><button class="btn${urgent ? " pri" : ""}" data-act="approve" ${a.ok && !busy ? "" : "disabled"}>Approve</button><span class="mut">${esc(a.text)}</span></div>
      <div class="dopt"><button class="btn" data-act="relaunch" ${busy ? "disabled" : ""}>Relaunch reviewers…</button><span class="mut">The current verdicts no longer count, the reviewers still reviewing stop, and the round limit starts again from zero. The owner is notified to launch new reviewers.</span></div>
    </div></div>`;
}

/** What the submit button does: its label, the verdict and scope it sends, with no confirmation dialog. */
export interface SendPlan {
  label: string;
  verdict?: Verdict;
  scope?: RoundScope;
}

/**
 * Submit button of a round. The owner (`author`) sends its replies. A reviewer with draft comments
 * (new threads, or replies other than "resolved") requests changes; with no comment, it approves
 * (sending its "resolved" replies, if any). If the owner is waiting for an opinion on the
 * architecture, the verdict applies to it.
 */
export function sendPlan(o: { author: boolean; archRequested: boolean; threads: ThreadView[]; me: Actor }): SendPlan {
  if (o.author) return { label: "Submit reply" };
  const mine = (a: Actor) => a.name === o.me.name;
  const commented = o.threads.some((t) => (t.draft && mine(t.author)) || t.comments.some((c) => c.draft && mine(c.author) && c.action !== "resolve"));
  const scope: RoundScope | undefined = o.archRequested ? "architecture" : undefined;
  if (commented) return { label: scope ? "Submit architecture round" : "Submit round", verdict: "changes", scope };
  return { label: scope ? "Approve architecture" : "Approve review", verdict: "approve", scope };
}
