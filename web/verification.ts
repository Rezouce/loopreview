import type { ManifestCheck, ProofRun, ReviewView, ThreadTarget } from "../src/core/model.ts";
import { checkLabel, missingMediaProof, type ProofItem, proofsOf, proofState, type ProofState } from "../src/core/proofs.ts";
import { isOwner } from "../src/core/turn.ts";
import { type MediaState, mediaBodyBox, NO_MEDIA_STATE } from "./overview.ts";
import { commentBtn } from "./targets.ts";
import { esc, md, plural } from "./util.ts";

// The Summary's Verification block (ADR 0032): the proofs that the change works first (before/after, a test red on the
// base and green on the branch, a command run end to end), each with who reproduced it and a Comment button; then the
// project checks on one discreet line, their output folded. Pure: review.ts passes the view and the thread blocks.

export type VerificationView = Pick<ReviewView, "me" | "review" | "files" | "threads" | "manifest"> & Partial<Pick<ReviewView, "publication">>;

export interface VerificationCtx {
  view: VerificationView;
  block(target: ThreadTarget): string;
  mediaUrl(mediaId: string): string;
  media?: MediaState;
  /** The folds the viewer opened on this page ("vchecks": the checks' output). */
  folds?: Record<string, boolean>;
}

export interface VerificationModel {
  proofs: { proof: ProofItem; state: ProofState }[];
  checks: ManifestCheck[];
  /** The revision the manifest (and so its checks) was sent at. */
  checksRevision: number | null;
  /** The UI files of the diff, when no proof shows the UI; empty otherwise. */
  uiWithoutMedia: string[];
}

export function verificationModel(v: VerificationView): VerificationModel {
  const m = v.manifest?.current.data;
  const proofs = proofsOf(m).map((proof) => ({ proof, state: proofState(proof, v.review.rounds, v.threads, v.review.participants) }));
  // An architecture review is read before the code: there is no UI to show yet.
  const code = (v.publication?.review ?? m?.review ?? "code") !== "architecture";
  return {
    proofs,
    checks: m?.checks ?? [],
    checksRevision: v.manifest?.current.revision ?? null,
    uiWithoutMedia: code ? missingMediaProof(v.files.map((f) => f.path), proofs.map((x) => x.proof)) : [],
  };
}

export const VCHECKS_FOLD = "vchecks";

/** The alert of a branch that changes UI files without a screenshot, worded for who reads it. */
export function missingProofText(owner: boolean): string {
  return owner
    ? "The branch changes the web UI but has no screenshot: add a before/after to the manifest's media."
    : "The branch changes the web UI but has no screenshot. Ask the owner for one.";
}

/** The badges of a proof: who reproduced it (or "not reproduced"), who could not, and whether a thread challenges it. */
export function proofBadges(s: ProofState): { text: string; cls: string; title?: string; tid?: number }[] {
  const out: { text: string; cls: string; title?: string; tid?: number }[] = [];
  if (s.reproducedBy.length) {
    out.push({ text: `✓ reproduced by ${s.reproducedBy.map((x) => x.name).join(", ")}`, cls: "k-ok", title: s.reproducedBy.map((x) => `${x.name} on version ${x.revision}`).join("; ") });
  }
  for (const x of s.failedBy) out.push({ text: `✗ not reproduced by ${x.name}`, cls: "k-fix", title: x.note ?? undefined });
  if (!s.reproducedBy.length && !s.failedBy.length) out.push({ text: "not reproduced", cls: "k-none", title: "No reviewer said they reproduced it yet" });
  if (s.challenged.length) {
    out.push({ text: `challenged · ${s.challenged.map((t) => `T${t}`).join(", ")}`, cls: "k-warn", title: "A thread on this proof is not resolved", tid: s.challenged[0] });
  }
  return out;
}

const badgeHTML = (b: ReturnType<typeof proofBadges>[number]) =>
  b.tid !== undefined
    ? `<button class="pill ${b.cls}" data-act="jump" data-tid="${b.tid}"${b.title ? ` title="${esc(b.title)}"` : ""}>${esc(b.text)}</button>`
    : `<span class="pill ${b.cls}"${b.title ? ` title="${esc(b.title)}"` : ""}>${esc(b.text)}</span>`;

function runHTML(side: "base" | "head", run: ProofRun | undefined, branch: string): string {
  if (!run) return "";
  const ok = run.result === "pass";
  const where = side === "base" ? esc(branch) : "this branch";
  return `<div class="vrun ${ok ? "pass" : "fail"}"><div class="vrh">${ok ? "✓" : "✗"} ${where} · ${ok ? "passes" : "fails"}</div>${
    run.output ? `<pre class="vout">${esc(run.output)}</pre>` : ""
  }</div>`;
}

function proofBodyHTML(ctx: VerificationCtx, p: ProofItem): string {
  if (p.kind === "media") {
    if (!p.media) return '<div class="mut">The owner removed the media item of this proof from the description.</div>';
    return `${mediaBodyBox(p.media, ctx.mediaUrl, ctx.media ?? NO_MEDIA_STATE)}${p.media.caption ? `<div class="desc vcap">${md(p.media.caption)}</div>` : ""}`;
  }
  if (p.kind === "test") {
    const t = p.test ? `<div class="mut vtest"><span class="mono">${esc(p.test.path)}</span> › “${esc(p.test.name)}”</div>` : "";
    return `${t}<div class="vruns">${runHTML("base", p.base, ctx.view.review.base)}${runHTML("head", p.head, ctx.view.review.head)}</div>`;
  }
  return `${p.command ? `<pre class="vcmd"><span class="mut">$</span> ${esc(p.command)}</pre>` : ""}${p.output ? `<pre class="vout">${esc(p.output)}</pre>` : ""}`;
}

/** A title is one line: only `code` is formatted in it. */
const titleHTML = (t: string) => esc(t).replace(/`([^`\n]+)`/g, "<code>$1</code>");

function proofHTML(ctx: VerificationCtx, x: VerificationModel["proofs"][number]): string {
  const { proof: p, state } = x;
  const anchor = p.target.type === "media" ? `b-media-${p.id}` : `b-proof-${p.id}`;
  return `<figure class="vproof" id="${esc(anchor)}"><div class="bh vph"><h3>${titleHTML(p.title)}</h3><span class="sp"></span>${commentBtn(p.target)}</div>
    <div class="vbadges">${proofBadges(state).map(badgeHTML).join("")}</div>
    ${proofBodyHTML(ctx, p)}${p.targets.map((t) => ctx.block(t)).join("")}</figure>`;
}

function checksHTML(m: VerificationModel, open: boolean, separate: boolean): string {
  if (!m.checks.length) return "";
  const line = m.checks
    .map((c) => `<span class="vck ${c.result}" title="${esc(c.command ?? c.name)}"><i aria-hidden="true">${c.result === "pass" ? "✓" : "✗"}</i> ${esc(checkLabel(c))}</span>`)
    .join("");
  const failed = m.checks.filter((c) => c.result === "fail").length;
  const hasOutput = m.checks.some((c) => c.output || c.command);
  const toggle = hasOutput
    ? ` · <button class="lnk" data-act="fold" data-key="${VCHECKS_FOLD}" aria-expanded="${open}" aria-controls="vchecks-out">${open ? "hide output" : "output"}</button>`
    : "";
  const where = `<span class="mut vwhere">project checks${m.checksRevision ? ` on version ${m.checksRevision}` : ""}${failed ? ` · ${plural(failed, "failure")}` : ""}${toggle}</span>`;
  const out = open && hasOutput
    ? `<div class="vchout" id="vchecks-out">${m.checks
        .map((c) => `<div class="vchone"><b>${esc(c.name)}</b>${c.command ? ` <code class="mono">${esc(c.command)}</code>` : ""}${c.output ? `<pre class="vout">${esc(c.output)}</pre>` : ""}</div>`)
        .join("")}</div>`
    : "";
  return `<div class="vchecks${separate ? "" : " first"}">${line}${where}</div>${out}`;
}

/** The block, or nothing when there is no proof, no check and nothing missing. */
export function verificationHTML(ctx: VerificationCtx, model = verificationModel(ctx.view)): string {
  const v = ctx.view;
  const alert = model.uiWithoutMedia.length
    ? `<div class="vwarn" title="${esc(model.uiWithoutMedia.slice(0, 8).join("\n"))}${model.uiWithoutMedia.length > 8 ? "\n…" : ""}">⚠ ${esc(missingProofText(isOwner(v.review, v.me)))}</div>`
    : "";
  if (!model.proofs.length && !model.checks.length && !alert) return "";
  const count = model.proofs.length ? ` <span class="c">${model.proofs.length}</span>` : "";
  return `<section class="card sverify" id="b-verification"><h2>Verification${count}</h2>${alert}${model.proofs
    .map((x) => proofHTML(ctx, x))
    .join("")}${checksHTML(model, !!ctx.folds?.[VCHECKS_FOLD], model.proofs.length > 0)}</section>`;
}
