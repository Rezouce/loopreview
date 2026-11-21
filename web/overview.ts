import type { FileView, ManifestMedia, ManifestView } from "../src/core/model.ts";
import { ATTENTION_LABEL, extOf } from "../src/core/manifest.ts";
import { commentBtn, type BlockCtx } from "./targets.ts";
import { ago, esc, md, plural } from "./util.ts";

/** Onglet Vue d'ensemble : résumé, points d'attention, captures et vidéos. */

export type RefTarget =
  | { kind: "component"; id: string; name: string }
  | { kind: "file"; path: string; line?: number; symbol?: string }
  | { kind: "text" };

/**
 * Où mène une référence d'un point d'attention : un composant du manifeste (Architecture),
 * un fichier du diff, éventuellement un symbole déclaré (Code), sinon rien.
 */
export function classifyRef(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]): RefTarget {
  const comp = mv.current.data.components?.find((c) => c.id === ref);
  if (comp) return { kind: "component", id: comp.id, name: comp.name };
  const hash = ref.indexOf("#");
  const path = hash >= 0 ? ref.slice(0, hash) : ref;
  const symbol = hash >= 0 ? ref.slice(hash + 1) : undefined;
  const symbols = mv.current.data.symbols ?? [];
  const k = symbol ? symbols.findIndex((s) => s.path === path && s.name === symbol) : -1;
  // Les lignes du symbole sont reportées sur la révision courante, le chemin aussi (renommage).
  const pos = k >= 0 ? mv.symbols[k] : undefined;
  const current = pos?.path ?? path;
  if (!files.some((f) => f.path === current)) return { kind: "text" };
  return { kind: "file", path: current, ...(pos ? { line: pos.start } : {}), ...(symbol ? { symbol } : {}) };
}

export function refHTML(ref: string, mv: ManifestView, files: Pick<FileView, "path">[]) {
  const r = classifyRef(ref, mv, files);
  if (r.kind === "component") return `<button class="ref rc" data-act="ref-comp" data-id="${esc(r.id)}" title="Voir le composant dans l'architecture">◇ ${esc(r.name)}</button>`;
  if (r.kind === "file") {
    return `<button class="ref rf" data-act="ref-file" data-path="${esc(r.path)}"${r.line ? ` data-line="${r.line}"` : ""} title="Ouvrir dans le code">${esc(ref)}</button>`;
  }
  return `<code class="ref" title="Absent du diff courant">${esc(ref)}</code>`;
}

/** Bandeau d'ancienneté : le manifeste décrit une révision plus ancienne. */
export function staleBanner(mv: ManifestView) {
  if (mv.behind <= 0) return "";
  return `<div class="banner" style="--kc:var(--warning)"><b>Décrit à la révision ${mv.current.revision}</b><span>${plural(mv.behind, "commit")} depuis. Le contenu peut ne plus correspondre au code.</span></div>`;
}

const isVideo = (mediaId: string) => ["mp4", "webm"].includes(extOf(mediaId));

const sideLabel = (side: MediaSide) => (side === "before" ? "Avant" : "Après");
const sideAlt = (m: ManifestMedia, side: MediaSide) => `${m.title} (${sideLabel(side).toLowerCase()})`;

export type MediaSide = "before" | "after";
export interface LightboxShot {
  side: MediaSide;
  label: string;
  src: string;
  alt: string;
}

/** Images d'une capture que le zoom permet de parcourir : l'avant puis l'après, sans les vidéos. */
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
    : `<button class="mimg" data-act="lightbox" data-media="${esc(m.id)}" data-side="${side}" title="Agrandir"><img src="${esc(url)}" alt="${esc(alt)}" loading="lazy"></button>`;
  return `<div class="mside"><div class="mlab">${sideLabel(side)}</div>${el}</div>`;
}

export function overviewHTML(ctx: BlockCtx): string {
  const mv = ctx.manifest;
  const m = mv.current.data;
  const d = ctx.view;
  const parts: string[] = [];
  parts.push(`<div class="ovh"><h1>${esc(d.review.title)}</h1>
    <div class="facts"><span>Manifeste ${mv.versions > 1 ? `version ${mv.current.n} sur ${mv.versions}` : "version 1"}</span><span>par ${esc(mv.current.author.name)}</span>
      <span>${ago(mv.current.at)}</span><span>révision ${mv.current.revision}</span></div></div>`);
  parts.push(staleBanner(mv));

  parts.push(`<section class="card blk" id="b-summary"><div class="bh"><h2>Résumé</h2><span class="sp"></span>${m.summary?.trim() ? commentBtn({ type: "summary" }) : ""}</div>
    <div class="desc">${m.summary?.trim() ? md(m.summary) : '<span class="mut">Le manifeste n\'a pas de résumé.</span>'}</div>${ctx.block({ type: "summary" })}</section>`);

  const att = m.attention ?? [];
  if (att.length) {
    parts.push(`<section class="card"><h2>Points d'attention <span class="c">${att.length}</span></h2><div class="atts">${att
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
    parts.push(`<section class="card"><h2>Captures et vidéos <span class="c">${media.length}</span></h2>${media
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
    parts.push(`<p class="mut" style="font-size:12px">Les composants et les schémas sont dans l'onglet <button class="lnk" data-act="tab" data-tab="architecture">Architecture</button>.</p>`);
  }
  parts.push(ctx.missing("overview"));
  return `<div class="inner">${parts.join("")}</div>`;
}
