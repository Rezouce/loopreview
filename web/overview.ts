import type { FileView, ManifestMedia, ManifestView, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { ATTENTION_LABEL, extOf } from "../src/core/manifest.ts";
import { commentBtn, REVIEW_TARGET, unresolvedOn, type BlockCtx } from "./targets.ts";
import { ago, esc, md, plural } from "./util.ts";

/** Overview tab: general threads (the whole review), summary, attention points, screenshots and videos. */

/**
 * "General" block, at the top of the Overview tab, manifest or not: threads on the whole review
 * (a finding with no code line: a bug seen while testing the UI, a performance measure).
 */
export function generalHTML(threads: ThreadView[], block: (target: ThreadTarget) => string): string {
  const open = unresolvedOn(threads, REVIEW_TARGET);
  const list = block(REVIEW_TARGET);
  return `<section class="card blk" id="b-review"><div class="bh"><h2>General${open ? ` <span class="c">${open}</span>` : ""}</h2><span class="sp"></span>${commentBtn(REVIEW_TARGET, "Comment on the whole review")}</div>
    ${list || '<div class="desc mut">Findings with no code line: a bug seen while testing the UI, a performance measure…</div>'}</section>`;
}

export type RefTarget =
  | { kind: "component"; id: string; name: string }
  | { kind: "file"; path: string; line?: number; symbol?: string }
  | { kind: "text" };

/**
 * Where a reference of an attention point leads: a manifest component (Architecture),
 * a diff file, possibly a declared symbol (Code), otherwise nowhere.
 */
export function classifyRef(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]): RefTarget {
  const comp = mv.current.data.components?.find((c) => c.id === ref);
  if (comp) return { kind: "component", id: comp.id, name: comp.name };
  const hash = ref.indexOf("#");
  const path = hash >= 0 ? ref.slice(0, hash) : ref;
  const symbol = hash >= 0 ? ref.slice(hash + 1) : undefined;
  const symbols = mv.current.data.symbols ?? [];
  const k = symbol ? symbols.findIndex((s) => s.path === path && s.name === symbol) : -1;
  // The symbol's lines are mapped onto the current revision, and so is the path (rename).
  const pos = k >= 0 ? mv.symbols[k] : undefined;
  const current = pos?.path ?? path;
  if (!files.some((f) => f.path === current)) return { kind: "text" };
  return { kind: "file", path: current, ...(pos ? { line: pos.start } : {}), ...(symbol ? { symbol } : {}) };
}

export function refHTML(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]) {
  const r = classifyRef(ref, mv, files);
  if (r.kind === "component") return `<button class="ref rc" data-act="ref-comp" data-id="${esc(r.id)}" title="See the component in the architecture">◇ ${esc(r.name)}</button>`;
  if (r.kind === "file") {
    return `<button class="ref rf" data-act="ref-file" data-path="${esc(r.path)}"${r.line ? ` data-line="${r.line}"` : ""} title="Open in the code">${esc(ref)}</button>`;
  }
  return `<code class="ref" title="Missing from the current diff">${esc(ref)}</code>`;
}

/** Staleness banner: the manifest describes an older revision. */
export function staleBanner(mv: ManifestView) {
  if (mv.behind <= 0) return "";
  return `<div class="banner" style="--kc:var(--warning)"><b>Described at revision ${mv.current.revision}</b><span>${plural(mv.behind, "commit")} since. The content may no longer match the code.</span></div>`;
}

const isVideo = (mediaId: string) => ["mp4", "webm"].includes(extOf(mediaId));

const sideLabel = (side: MediaSide) => (side === "before" ? "Before" : "After");
const sideAlt = (m: ManifestMedia, side: MediaSide) => `${m.title} (${sideLabel(side).toLowerCase()})`;

export type MediaSide = "before" | "after";
export interface LightboxShot {
  side: MediaSide;
  label: string;
  src: string;
  alt: string;
}

/** Images of a screenshot that the zoom lets you browse: before then after, without the videos. */
export function lightboxShots(m: ManifestMedia, mediaUrl: (mediaId: string) => string): LightboxShot[] {
  return (["before", "after"] as const).flatMap((side) => {
    const mid = m[side];
    return mid && !isVideo(mid) ? [{ side, label: sideLabel(side), src: mediaUrl(mid), alt: sideAlt(m, side) }] : [];
  });
}

function mediaSide(ctx: BlockCtx, m: ManifestMedia, side: MediaSide) {
  const mid = m[side];
  if (!mid) return "";
  const url = ctx.mediaUrl(mid);
  const alt = sideAlt(m, side);
  const el = isVideo(mid)
    ? `<video controls preload="metadata" src="${esc(url)}" aria-label="${esc(alt)}"></video>`
    : `<button class="mimg" data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}" title="Enlarge"><img src="${esc(url)}" alt="${esc(alt)}" loading="lazy"></button>`;
  return `<div class="mside"><div class="mlab">${sideLabel(side)}</div>${el}</div>`;
}

export function overviewHTML(ctx: BlockCtx): string {
  const mv = ctx.manifest;
  const m = mv.current.data;
  const d = ctx.view;
  const parts: string[] = [];
  parts.push(`<div class="ovh"><h1>${esc(d.review.title)}</h1>
    <div class="facts"><span>Manifest ${mv.versions > 1 ? `version ${mv.current.n} of ${mv.versions}` : "version 1"}</span><span>by ${esc(mv.current.author.name)}</span>
      <span>${ago(mv.current.at)}</span><span>revision ${mv.current.revision}</span></div></div>`);
  parts.push(staleBanner(mv));
  parts.push(generalHTML(d.threads, ctx.block));

  parts.push(`<section class="card blk" id="b-summary"><div class="bh"><h2>Summary</h2><span class="sp"></span>${m.summary?.trim() ? commentBtn({ type: "summary" }) : ""}</div>
    <div class="desc">${m.summary?.trim() ? md(m.summary) : '<span class="mut">The manifest has no summary.</span>'}</div>${ctx.block({ type: "summary" })}</section>`);

  const att = m.attention ?? [];
  if (att.length) {
    parts.push(`<section class="card"><h2>Attention points <span class="c">${att.length}</span></h2><div class="atts">${att
      .map((a, i) => {
        const target = { type: "attention" as const, index: i };
        const refs = (a.refs ?? []).map((r) => refHTML(r, mv, d.files)).join("");
        return `<div class="att lv-${a.level}" id="b-attention-${i}"><div class="ahd"><span class="pill">${ATTENTION_LABEL[a.level]}</span><span class="mut">${i + 1}</span>
          <span class="sp"></span>${commentBtn(target)}</div><div class="desc">${md(a.text)}</div>${refs ? `<div class="refs">${refs}</div>` : ""}${ctx.block(target)}</div>`;
      })
      .join("")}</div></section>`);
  }

  const media = m.media ?? [];
  if (media.length) {
    parts.push(`<section class="card"><h2>Screenshots and videos <span class="c">${media.length}</span></h2>${media
      .map((x) => {
        const target = { type: "media" as const, id: x.id };
        const two = x.before && x.after;
        return `<figure class="media" id="b-media-${esc(x.id)}"><div class="bh"><h3>${esc(x.title)}</h3><span class="sp"></span>${commentBtn(target)}</div>
          <div class="mpair${two ? " two" : ""}">${mediaSide(ctx, x, "before")}${mediaSide(ctx, x, "after")}</div>
          ${x.caption ? `<figcaption class="desc">${md(x.caption)}</figcaption>` : ""}${ctx.block(target)}</figure>`;
      })
      .join("")}</section>`);
  }

  if (!att.length && !media.length && (m.components?.length || m.diagrams?.length)) {
    parts.push(`<p class="mut" style="font-size:12px">Components and diagrams are in the <button class="lnk" data-act="tab" data-tab="architecture">Architecture</button> tab.</p>`);
  }
  parts.push(ctx.missing("overview"));
  return `<div class="inner">${parts.join("")}</div>`;
}
