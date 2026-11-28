import type { FileView, ManifestMedia, ManifestView, ThreadTarget } from "../src/core/model.ts";
import { extOf, LINE_REF } from "../src/core/manifest.ts";
import { commentBtn } from "./targets.ts";
import { esc, md, plural } from "./util.ts";

export type RefTarget =
  | { kind: "component"; id: string; name: string }
  | { kind: "file"; path: string; line?: number; symbol?: string }
  | { kind: "text" };

export function classifyRef(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]): RefTarget {
  const comp = mv.current.data.components?.find((c) => c.id === ref);
  if (comp) return { kind: "component", id: comp.id, name: comp.name };
  // "path:42" cites one line, moved with the code when commits came after the manifest.
  const lineRef = LINE_REF.exec(ref);
  if (lineRef) {
    const pos = mv.lines?.[ref];
    const at = pos && !pos.outdated ? pos : null;
    const path = pos?.path ?? lineRef[1]!;
    if (files.some((f) => f.path === path)) return { kind: "file", path, ...(at ? { line: at.start } : pos ? {} : { line: Number(lineRef[2]) }) };
  }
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

export function refHTML(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]) {
  const r = classifyRef(ref, mv, files);
  if (r.kind === "component") {
    return `<button class="ref rc" data-act="ref-comp" data-id="${esc(r.id)}" title="Open the component">◇ ${esc(r.name)}</button>`;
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

// ---- Media: one large view per item (ADR 0026) ----

/** What the page learnt from a loaded image: its natural size, and whether it is one uniform color. */
export interface MediaInfo {
  w: number;
  h: number;
  blank: boolean;
}

/** How an item with an image on both sides is shown: one side at a time, or both split by a slider. */
export type CompareMode = "before" | "after" | "slide";

export interface MediaState {
  /** What a loaded image told the page, by its URL; undefined until it loads. */
  info(url: string): MediaInfo | undefined;
  /** The mode the viewer picked for this media item. */
  mode(mediaId: string): CompareMode | undefined;
  /** Where the slider splits before (left) and after (right), in percent. */
  split(mediaId: string): number;
}

export const NO_MEDIA_STATE: MediaState = { info: () => undefined, mode: () => undefined, split: () => 50 };

/**
 * "compare": two images, shown in one large view. "sides": a pair with a video, side by side as
 * before. "single": one side only.
 */
export function mediaLayout(m: ManifestMedia): "compare" | "sides" | "single" {
  if (!m.before || !m.after) return "single";
  return isVideo(m.before) || isVideo(m.after) ? "sides" : "compare";
}

/**
 * The slider only makes sense when the two images line up pixel for pixel: same natural size (one
 * pixel of rounding allowed), and neither is empty. A different viewport or crop gets the toggle only.
 */
export function canSlide(before: MediaInfo | undefined, after: MediaInfo | undefined): boolean {
  if (!before || !after || before.blank || after.blank) return false;
  return Math.abs(before.w - after.w) <= 1 && Math.abs(before.h - after.h) <= 1;
}

export function compareModes(before: MediaInfo | undefined, after: MediaInfo | undefined): CompareMode[] {
  return canSlide(before, after) ? ["before", "after", "slide"] : ["before", "after"];
}

/** The viewer's pick while it is still offered, else "after": the change is what they came to see. */
export const shownMode = (wanted: CompareMode | undefined, modes: CompareMode[]): CompareMode =>
  wanted && modes.includes(wanted) ? wanted : "after";

/**
 * The widest the view may grow, in CSS pixels: the larger natural width of its images, so that a
 * phone screenshot keeps its size instead of being stretched to the card. Null while no image has
 * loaded (each image then caps itself at its natural width).
 */
export function frameWidth(infos: (MediaInfo | undefined)[]): number | null {
  const ws = infos.filter((i): i is MediaInfo => !!i && i.w > 0).map((i) => i.w);
  return ws.length ? Math.max(...ws) : null;
}

const SIDES = ["before", "after"] as const;
const ZOOM = "⤢";

function shotHTML(m: ManifestMedia, side: MediaSide, url: string, info: MediaInfo | undefined, shown = true) {
  const alt = sideAlt(m, side);
  const hide = shown ? "" : ` aria-hidden="true"`;
  if (info?.blank) {
    return `<div class="mshot mblank" data-side="${side}"${hide} role="img" aria-label="${esc(alt)}: empty screenshot"><b>Empty screenshot</b><span>The image is one uniform color, probably captured before the page drew.</span>
      <button class="lnk" data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}"${shown ? "" : ' tabindex="-1"'}>Show it anyway</button></div>`;
  }
  return `<img class="mshot" data-side="${side}"${hide} src="${esc(url)}" alt="${esc(alt)}" data-probe="${esc(url)}" loading="lazy">`;
}

const zoomBtn = (m: ManifestMedia, side: MediaSide) =>
  `<button class="btn sm mzoom" data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}" title="Open at full size">${ZOOM} Full size</button>`;

// The frame's 1px border is inside its width (border-box): the cap adds it, so the image keeps its natural width.
const frameStyle = (w: number | null, extra = "") => {
  const s = [extra, w ? `width:min(100%,${w + 2}px)` : ""].filter(Boolean).join(";");
  return s ? ` style="${s}"` : "";
};

function compareHTML(m: ManifestMedia, mediaUrl: (mediaId: string) => string, st: MediaState) {
  const urls = { before: mediaUrl(m.before!), after: mediaUrl(m.after!) };
  const infos = { before: st.info(urls.before), after: st.info(urls.after) };
  const modes = compareModes(infos.before, infos.after);
  const mode = shownMode(st.mode(m.id), modes);
  const split = Math.max(0, Math.min(100, st.split(m.id)));
  const zoomSide: MediaSide = mode === "before" ? "before" : "after";
  const label = (k: CompareMode) => (k === "slide" ? "Slide" : `${sideLabel(k)}${infos[k]?.blank ? " (empty)" : ""}`);
  const seg = `<div class="seg" role="group" aria-label="Show before or after">${modes
    .map((k) => `<button data-act="media-mode" data-media="${esc(m.id)}" data-mode="${k}" class="${k === mode ? "on" : ""}" aria-pressed="${k === mode}">${label(k)}</button>`)
    .join("")}</div>`;
  // Both images share one grid cell, so switching sides never moves the page: the hidden one keeps its room.
  const shots = SIDES.map((side) => shotHTML(m, side, urls[side], infos[side], mode === "slide" || mode === side)).join("");
  const overlay = mode === "slide"
    ? `<span class="mtag">Before</span><span class="mtag r">After</span><span class="msplit" aria-hidden="true"></span>
      <input class="mslide" type="range" min="0" max="100" step="1" value="${split}" data-media="${esc(m.id)}" aria-label="Split: before on the left, after on the right" aria-valuetext="${split}% before">`
    : `<span class="mzbadge" aria-hidden="true">${ZOOM}</span>`;
  const act = mode === "slide" ? "" : ` data-act="lightbox" data-media="${esc(m.id)}" data-side="${zoomSide}" title="Open at full size"`;
  return `<div class="mbar">${seg}<span class="sp"></span>${zoomBtn(m, zoomSide)}</div>
    <div class="mframe mode-${mode}"${act}${frameStyle(frameWidth([infos.before, infos.after]), `--split:${split}%`)}>${shots}${overlay}</div>`;
}

const videoHTML = (m: ManifestMedia, side: MediaSide, url: string) =>
  `<video controls preload="metadata" src="${esc(url)}" aria-label="${esc(sideAlt(m, side))}"></video>`;

function singleHTML(m: ManifestMedia, mediaUrl: (mediaId: string) => string, st: MediaState) {
  const side: MediaSide = m.after ? "after" : "before";
  const mid = m[side]!;
  const url = mediaUrl(mid);
  if (isVideo(mid)) return `<div class="mbar"><span class="mlab">${sideLabel(side)} only</span></div><div class="mvid">${videoHTML(m, side, url)}</div>`;
  const info = st.info(url);
  const act = info?.blank ? "" : ` data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}" title="Open at full size"`;
  return `<div class="mbar"><span class="mlab">${sideLabel(side)} only</span><span class="sp"></span>${info?.blank ? "" : zoomBtn(m, side)}</div>
    <div class="mframe mode-${side}"${act}${frameStyle(frameWidth([info]))}>${shotHTML(m, side, url, info)}${info?.blank ? "" : `<span class="mzbadge" aria-hidden="true">${ZOOM}</span>`}</div>`;
}

/** A pair with a video stays side by side, each side at most its natural width. */
function sidesHTML(m: ManifestMedia, mediaUrl: (mediaId: string) => string, st: MediaState) {
  return `<div class="mpair two">${SIDES.map((side) => {
    const mid = m[side]!;
    const url = mediaUrl(mid);
    const info = st.info(url);
    const act = info?.blank ? "" : ` data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}" title="Open at full size"`;
    const el = isVideo(mid) ? videoHTML(m, side, url) : `<div class="mframe mode-${side}"${act}>${shotHTML(m, side, url, info)}</div>`;
    return `<div class="mside"><div class="mlab">${sideLabel(side)}</div>${el}</div>`;
  }).join("")}</div>`;
}

/** A short fingerprint of a string (FNV-1a), so the page can tell whether a media body would change. */
export function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** What a media item shows (toggle, view, slider), without its title, caption and threads. */
export function mediaBodyHTML(m: ManifestMedia, mediaUrl: (mediaId: string) => string, st: MediaState = NO_MEDIA_STATE): string {
  const layout = mediaLayout(m);
  return layout === "compare" ? compareHTML(m, mediaUrl, st) : layout === "sides" ? sidesHTML(m, mediaUrl, st) : singleHTML(m, mediaUrl, st);
}

/**
 * The body in its wrapper. The page redraws only this wrapper when an image loads or the viewer
 * switches sides, and only when the fingerprint changes: an open comment, a playing video or the
 * rest of the Summary are left alone.
 */
export function mediaBodyBox(m: ManifestMedia, mediaUrl: (mediaId: string) => string, st: MediaState = NO_MEDIA_STATE): string {
  const body = mediaBodyHTML(m, mediaUrl, st);
  return `<div class="mbody" data-mbody="${esc(m.id)}" data-fp="${fingerprint(body)}">${body}</div>`;
}

export function mediaCardHTML(
  media: ManifestMedia[],
  block: (target: ThreadTarget) => string,
  mediaUrl: (mediaId: string) => string,
  st: MediaState = NO_MEDIA_STATE,
): string {
  return `<section class="card"><h2>Screenshots and videos <span class="c">${media.length}</span></h2>${media
    .map((x) => {
      const target = { type: "media" as const, id: x.id };
      return `<figure class="media" id="b-media-${esc(x.id)}"><div class="bh"><h3>${esc(x.title)}</h3><span class="sp"></span>${commentBtn(target)}</div>
        ${mediaBodyBox(x, mediaUrl, st)}
        ${x.caption ? `<figcaption class="desc">${md(x.caption)}</figcaption>` : ""}${block(target)}</figure>`;
    })
    .join("")}</section>`;
}
