// The manifest on the Request tab: what the owner provided besides the code, each item with the
// scores the agents gave it.

import type { Manifest } from "../src/core/model.ts";
import { extOf, IMAGE_EXT } from "../src/core/manifest.ts";
import { ALL_CRITERIA, GOOD_SCORE, partScore, type Lens, type Note } from "../src/core/scores.ts";
import { diagramSVG } from "./diagram.ts";
import { badge, critName, esc } from "./util.ts";

/** A short text the owner wrote, with `code` in backticks shown as code. */
export const rich = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

export const text = (s: string) => (s ? `<div class="mtext">${rich(s).replace(/\n/g, "<br>")}</div>` : "");

export interface ManifestView {
  notes: Map<string, Note[]>;
  lens: Lens;
  fileUrl: (name: string) => string;
  /** Items the reader opened or closed by hand, kept across redraws. */
  open: Map<string, boolean>;
}

/** What the agents said of an item, for the hover of its score: each criterion's score and why it is not 10. */
export function notesTip(list: Note[]): string {
  // The badge already shows the score: one reason needs nothing more.
  if (list.length === 1) return list[0]!.note;
  return [...list]
    .filter((n) => n.note)
    .sort((a, b) => a.score - b.score)
    .map((n) => `${critName(n.criterion)}: ${n.note}`)
    .join("\n");
}

/** An item's score, the lowest its agents gave, with their reasons on hover; nothing before an agent scored it. */
export function scoreBadge(list: Note[]): string {
  const score = partScore(list, ALL_CRITERIA);
  return score === null ? "" : badge(score, "s", notesTip(list));
}

/** One item: its score under the lens (none before an agent scored it, the reasons on hover), its title, and its body with the agents' notes, folded unless it scores low. `lead` goes before the score (a change's kind). */
export function item(v: ManifestView, key: string, title: string, tags: string, body: string, lead = ""): string {
  const list = (v.notes.get(key) ?? []).filter((n) => v.lens === ALL_CRITERIA || n.criterion === v.lens);
  const score = partScore(list, ALL_CRITERIA);
  const open = v.open.get(key) ?? (score !== null && score < GOOD_SCORE);
  return `<details class="mitem" data-item="${esc(key)}"${open ? " open data-open" : ""}>
    <summary>${lead}${scoreBadge(list)}<b>${rich(title)}</b>${tags}</summary>
    <div class="mbody">${body}</div></details>`;
}

export const tag = (label: string, kind = "") => `<span class="tag${kind ? ` ${kind}` : ""}">${esc(label)}</span>`;

export function mediaFile(v: ManifestView, name: string, alt: string): string {
  const url = esc(v.fileUrl(name));
  // A screenshot too large to inline sits next to the page, in files/: a harness preview that shows the page alone cannot load it, so the page says so.
  const img = url.startsWith("data:")
    ? `<img src="${url}" alt="${esc(alt)}" loading="lazy">`
    : `<img src="${url}" alt="${esc(alt)}" loading="lazy" onerror="this.classList.add('broken')"><span class="mmissing mut">${esc(name)} is too large to embed in the page: open the page in a browser to see it.</span>`;
  // A browser opens no data URL in a tab: an inlined screenshot is not a link.
  return IMAGE_EXT.includes(extOf(name))
    ? url.startsWith("data:") ? img : `<a href="${url}" target="_blank" rel="noopener">${img}</a>`
    : `<video src="${url}" controls preload="metadata"></video>`;
}

export function mediaPair(v: ManifestView, x: Manifest["media"][number]): string {
  return `<div class="mpair${x.before && x.after ? " two" : ""}">${x.before ? `<div><div class="mut mlabel">Before</div>${mediaFile(v, x.before, `${x.title}, before`)}</div>` : ""}${x.after ? `<div><div class="mut mlabel">After</div>${mediaFile(v, x.after, `${x.title}, after`)}</div>` : ""}</div>`;
}

/**
 * The rest of the manifest, folded at the bottom: its other screenshots, diagrams,
 * notes and files. "" when the owner gave none.
 */
export function ownerExtrasHTML(m: Manifest, v: ManifestView): string {
  const sections: [string, string, number][] = [];
  const add = (title: string, html: string, n: number) => html && sections.push([title, html, n]);

  // The request's picture is not shown twice.
  const media = m.media.filter((x) => x.id !== m.request.media);
  add(
    "Screenshots and videos",
    media.length
      ? `<div class="mmedia">${media
          .map(
            (x) => `<figure class="mfig"><figcaption><b>${esc(x.title)}</b>${x.caption ? ` <span class="mut">${esc(x.caption)}</span>` : ""}</figcaption>
            ${mediaPair(v, x)}</figure>`,
          )
          .join("")}</div>`
      : "",
    media.length,
  );
  add("Diagrams", m.diagrams.map((d) => item(v, `diagram:${d.id}`, d.title, tag(d.kind), `${text(d.description)}<div class="dgbox">${diagramSVG(d, `dg-${d.id}`)}</div>`)).join(""), m.diagrams.length);
  add("Notes", m.notes.map((n) => item(v, `note:${n.id}`, n.title, "", text(n.text))).join(""), m.notes.length);
  add(
    "Files",
    m.files.map((f) => item(v, `file:${f.id}`, f.title, tag(extOf(f.path) || "file"), `${text(f.caption)}<a class="btn sm" href="${esc(v.fileUrl(f.path))}" download>Download ${esc(f.title)}</a>`)).join(""),
    m.files.length,
  );
  if (!sections.length) return "";
  const counts = sections.map(([title, , n]) => `${n} ${title === "Screenshots and videos" ? (n === 1 ? "screenshot" : "screenshots") : (n === 1 ? title.slice(0, -1) : title).toLowerCase()}`).join(" · ");
  return `<details class="card more-owner" data-item="owner-extras"${v.open.get("owner-extras") ? " open data-open" : ""}>
    <summary class="mut">From the owner, too: ${counts}</summary>
    ${sections.map(([title, html]) => `<div class="msec"><h3>${title}</h3>${html}</div>`).join("")}
  </details>`;
}
