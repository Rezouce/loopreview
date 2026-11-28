import type { Actor, Participant, ReviewView, Round, RoundCheck, Verdict } from "../src/core/model.ts";
import { actorKey, sameActor } from "../src/core/approval.ts";
import { CHECK_HOW_HINT, CHECK_HOW_LABEL } from "../src/core/checks.ts";
import { roundLead } from "../src/core/lead.ts";
import { STATE_LABEL } from "./status.ts";
import { termAttrs, VERDICT_TERM } from "./terms.ts";
import { avatar, VERDICT_CLASS, VERDICT_LABEL } from "./ui.ts";
import { ago, esc, md, plural } from "./util.ts";

// "Checked by reviewers" on the Summary tab (ADR 0025): for each reviewer, their latest round and what they checked
// in it, so a human sees whether anyone ran the code, the tests or the UI without reading the History. Pure.

export type ChecksView = Pick<ReviewView, "me" | "review" | "summary"> & Partial<Pick<ReviewView, "manifest">>;

/** How many earlier rounds a row shows inline under a latest round without checks. */
export const RECENT_MAX = 3;

export interface CheckedRound {
  id: number;
  verdict: Verdict;
  revision: number;
  /** The round is on an earlier revision than the one the Summary shows. */
  older: boolean;
  at: string;
  architecture: boolean;
  /** What the reviewer listed in `checks`; empty for a round sent without them. */
  checks: RoundCheck[];
  /** The body's first sentences, shown when the round has no checks. */
  lead: string;
  /** The whole body, behind "more". */
  body: string;
  /** Whether the body says more than what the row shows. */
  more: boolean;
}

export interface CheckedRow {
  key: string;
  actor: Actor;
  name: string;
  mission: string | null;
  /** Why the reviewer no longer reviews (stopped, unreachable, relaunched, removed), null while it reviews. */
  stopped: NonNullable<Participant["stopped"]>["reason"] | null;
  /** Null for a reviewer who joined but has not sent a round yet. */
  latest: CheckedRound | null;
  /** Their earlier rounds, newest first. */
  earlier: CheckedRound[];
  /**
   * The first of `earlier` shown inline, one line each, when the latest round has no checks: a short follow-up
   * ("the two fixes answer the threads") often says nothing of the verification its first round did. Only rounds on
   * the current manifest, at most RECENT_MAX.
   */
  recent: CheckedRound[];
}

function checkedRound(x: Round, shown: number): CheckedRound {
  const checks = x.checks ?? [];
  const body = x.body.trim();
  const cut = roundLead(body);
  return {
    id: x.id,
    verdict: x.verdict,
    revision: x.revision,
    older: x.revision < shown,
    at: x.at,
    architecture: x.scope === "architecture",
    checks,
    lead: checks.length ? "" : cut.lead,
    body,
    more: checks.length ? !!body : cut.more,
  };
}

/**
 * One row per reviewer other than the viewer, in the order they first sent a round, then those still to send one.
 * The viewer's own rounds are left out: the card tells them what the others checked.
 */
export function checkedRows(v: ChecksView): CheckedRow[] {
  const shown = v.summary.revision;
  const participants = v.review.participants ?? [];
  const rows = new Map<string, CheckedRow>();
  const rowOf = (a: Actor): CheckedRow => {
    const key = actorKey(a);
    let row = rows.get(key);
    if (!row) {
      const p = a.pid ? participants.find((x) => x.pid === a.pid) : undefined;
      row = { key, actor: a, name: p?.name ?? a.name, mission: p?.mission ?? null, stopped: p?.stopped?.reason ?? null, latest: null, earlier: [], recent: [] };
      rows.set(key, row);
    }
    return row;
  };
  for (const x of v.review.rounds) {
    if (x.role !== "reviewer" || sameActor(x.author, v.me)) continue;
    const row = rowOf(x.author);
    if (row.latest) row.earlier.unshift(row.latest);
    row.latest = checkedRound(x, shown);
  }
  for (const p of participants) {
    if (p.role !== "reviewer" || p.stopped || p.pid === v.me.pid) continue;
    rowOf({ name: p.name, agent: p.agent, pid: p.pid });
  }
  const since = v.manifest?.current.at;
  for (const row of rows.values()) {
    if (!row.latest || row.latest.checks.length) continue;
    const onManifest = row.earlier.findIndex((e) => !!since && Date.parse(e.at) < Date.parse(since));
    row.recent = row.earlier.slice(0, Math.min(RECENT_MAX, onManifest < 0 ? row.earlier.length : onManifest));
  }
  return [...rows.values()];
}

// ---- Rendering ----

export const checksFoldKey = (row: Pick<CheckedRow, "key">) => `checks:${row.key}`;

export function checksListHTML(checks: RoundCheck[]): string {
  return `<ul class="chks">${checks
    .map(
      (c) =>
        `<li><span class="chow h-${c.how}" title="${esc(CHECK_HOW_HINT[c.how])}">${CHECK_HOW_LABEL[c.how]}</span><span class="cwhat">${esc(c.what)}${
          c.result ? `<span class="cres"> → ${esc(c.result)}</span>` : ""
        }</span></li>`,
    )
    .join("")}</ul>`;
}

function roundHead(x: CheckedRound): string {
  return `${x.architecture ? '<span class="pill k-brand">architecture</span>' : ""}<span class="pill ${VERDICT_CLASS[x.verdict]}"${termAttrs(VERDICT_TERM[x.verdict])}>${
    VERDICT_LABEL[x.verdict]
  }</span><span class="mut">revision ${x.revision} · ${ago(x.at)}</span>${
    x.older ? '<span class="pill k-warn" title="This round is on an earlier revision than the one shown: the code changed since">older code</span>' : ""
  }`;
}

/** What the row shows of a round: its checks, or else the lead of its body. */
function roundShort(x: CheckedRound): string {
  if (x.checks.length) return checksListHTML(x.checks);
  if (x.lead) return `<div class="desc clead">${md(x.lead)}</div>`;
  return '<div class="mut cnone">No message and no checks in this round.</div>';
}

/**
 * An earlier round on one line: its revision, marked when it requested changes, then what it checked with the results,
 * or the lead of its body. A failed check must not read like a pass.
 */
function recentHTML(e: CheckedRound): string {
  const checks = e.checks.map((c) => `${esc(c.what)}${c.result ? ` → ${esc(c.result)}` : ""}`).join("; ");
  const text = checks || (e.lead ? md(e.lead) : '<span class="mut">No message.</span>');
  const mark = e.verdict === "changes" ? `<span class="pill k-fix crv"${termAttrs(VERDICT_TERM.changes)}>changes</span>` : "";
  return `<div class="crec" title="${esc(VERDICT_LABEL[e.verdict])} on revision ${e.revision}, ${ago(e.at)}"><span class="crev">revision ${e.revision}</span>${mark}<div class="crl">${text}</div></div>`;
}

function rowHTML(row: CheckedRow, open: boolean): string {
  const name = `${avatar(row.actor, true)}<b class="cname">${esc(row.name)}</b>${row.stopped ? `<span class="mut">${STATE_LABEL[row.stopped]}</span>` : ""}`;
  const x = row.latest;
  if (!x) return `<li class="crow"><div class="srh">${name}<span class="mut">no round yet</span></div></li>`;
  const hidden = row.earlier.length - row.recent.length;
  const foldable = x.more || row.earlier.length > 0 || !!row.mission;
  const label = open ? "less" : hidden ? `more · ${plural(hidden, row.recent.length ? "older round" : "earlier round")}` : "more";
  // Folded, the earlier rounds on the current manifest each take one line; opened, they are shown whole below.
  const recent = open ? "" : row.recent.map(recentHTML).join("");
  const toggle = foldable
    ? `<button class="lnk smore" data-act="fold" data-key="${esc(checksFoldKey(row))}" aria-expanded="${open}">${label}</button>`
    : "";
  const details = open
    ? `<div class="cmore">${row.mission ? `<div class="mut cmission"><span class="slab">Mission</span>${esc(row.mission)}</div>` : ""}${
        x.checks.length && x.body ? `<div class="desc cbody">${md(x.body)}</div>` : ""
      }${row.earlier
        .map((e) => `<div class="cearly"><div class="srh">${roundHead(e)}</div>${e.checks.length ? checksListHTML(e.checks) : e.body ? `<div class="desc cbody">${md(e.body)}</div>` : ""}</div>`)
        .join("")}</div>`
    : "";
  // Opened, a round without checks shows its whole body in place of its lead.
  const short = open && !x.checks.length && x.body ? `<div class="desc cbody">${md(x.body)}</div>` : roundShort(x);
  return `<li class="crow"><div class="srh">${name}${roundHead(x)}</div>${short}${recent}${details}${toggle}</li>`;
}

/** The card; `folds` holds the rows the viewer opened on this page. */
export function checksCardHTML(rows: CheckedRow[], folds: Record<string, boolean> = {}): string {
  const head = `<div class="bh"><h2><span class="term"${termAttrs("check")}>Checked by reviewers</span></h2>${rows.length ? ` <span class="c">${rows.length}</span>` : ""}</div>`;
  if (!rows.length) return `<section class="card schecks" id="b-checks">${head}<p class="mut sline">No reviewer has sent a round yet.</p></section>`;
  return `<section class="card schecks" id="b-checks">${head}<ul class="crows">${rows.map((r) => rowHTML(r, !!folds[checksFoldKey(r)])).join("")}</ul></section>`;
}
