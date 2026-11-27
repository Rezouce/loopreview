import type { FileView, ManifestMedia, ManifestView, ThreadTarget } from "../src/core/model.ts";
import { extOf } from "../src/core/manifest.ts";
import { commentBtn } from "./targets.ts";
import { esc, md, plural } from "./util.ts";

export type RefTarget =
  | { kind: "component"; id: string; name: string }
  | { kind: "file"; path: string; line?: number; symbol?: string }
  | { kind: "text" };

export function classifyRef(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]): RefTarget {
  const comp = mv.current.data.components?.find((c) => c.id === ref);
  if (comp) return { kind: "component", id: comp.id, name: comp.name };
  const hash = ref.indexOf("#");
  const path = hash >= 0 ? ref.slice(0, hash) : ref;
  const symbol = hash >= 0 ? ref.slice(hash + 1) : undefined;
  const symbols = mv.current.data.symbols ?? [];
  const k = symbol ? symbols.findIndex((s) => s.path === path && s.name === symbol) : -1;
  const pos = k >= 0 ? mv.symbols[k] : undefined;
  const current = pos?.path ?? path;
  if (!files.some((f) => f.path === current)) return { kind: "text" };
  return { kind: "file", path: current, ...(pos ? { line: pos.start } : {}), ...(symbol ? { symbol } : {}) };
}

export function refHTML(ref: string, mv: ManifestView, files: Pick<FileView, "path">[], hasDiagrams: boolean) {
  const r = classifyRef(ref, mv, files);
  if (r.kind === "component") {
    const where = hasDiagrams ? "See the component in the architecture" : "See the component in the summary's reading path";
    return `<button class="ref rc" data-act="ref-comp" data-id="${esc(r.id)}" title="${where}">◇ ${esc(r.name)}</button>`;
  }
  if (r.kind === "file") {
    return `<button class="ref rf" data-act="ref-file" data-path="${esc(r.path)}"${r.line ? ` data-line="${r.line}"` : ""} title="Open in the code">${esc(ref)}</button>`;
  }
  return `<code class="ref" title="Missing from the current diff">${esc(ref)}</code>`;
}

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

export function lightboxShots(m: ManifestMedia, mediaUrl: (mediaId: string) => string): LightboxShot[] {
  return (["before", "after"] as const).flatMap((side) => {
    const mid = m[side];
    return mid && !isVideo(mid) ? [{ side, label: sideLabel(side), src: mediaUrl(mid), alt: sideAlt(m, side) }] : [];
  });
}

function mediaSide(mediaUrl: (mediaId: string) => string, m: ManifestMedia, side: MediaSide) {
  const mid = m[side];
  if (!mid) return "";
  const url = mediaUrl(mid);
  const alt = sideAlt(m, side);
  const el = isVideo(mid)
    ? `<video controls preload="metadata" src="${esc(url)}" aria-label="${esc(alt)}"></video>`
    : `<button class="mimg" data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}" title="Enlarge"><img src="${esc(url)}" alt="${esc(alt)}" loading="lazy"></button>`;
  return `<div class="mside"><div class="mlab">${sideLabel(side)}</div>${el}</div>`;
}

export function mediaCardHTML(media: ManifestMedia[], block: (target: ThreadTarget) => string, mediaUrl: (mediaId: string) => string): string {
  return `<section class="card"><h2>Screenshots and videos <span class="c">${media.length}</span></h2>${media
    .map((x) => {
      const target = { type: "media" as const, id: x.id };
      const two = x.before && x.after;
      return `<figure class="media" id="b-media-${esc(x.id)}"><div class="bh"><h3>${esc(x.title)}</h3><span class="sp"></span>${commentBtn(target)}</div>
        <div class="mpair${two ? " two" : ""}">${mediaSide(mediaUrl, x, "before")}${mediaSide(mediaUrl, x, "after")}</div>
        ${x.caption ? `<figcaption class="desc">${md(x.caption)}</figcaption>` : ""}${block(target)}</figure>`;
    })
    .join("")}</section>`;
}
