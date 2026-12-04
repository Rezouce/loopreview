// The manifest on the What it does tab: the owner's proofs, and the rest of what they provided
// besides the code, each item with the scores the agents gave it.

import type { Manifest, ManifestProof, ProofRun } from "../src/core/model.ts";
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

function mediaFile(v: ManifestView, name: string, alt: string): string {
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

/** A proof as it reads at a glance: the screenshots, the test failing on the base then passing, or the command and its output. */
function glance(p: ManifestProof, m: Manifest, v: ManifestView): string {
  if (p.kind === "media") {
    const x = m.media.find((y) => y.id === p.media);
    return x ? mediaPair(v, x) : "";
  }
  if (p.kind === "test") {
    const side = (label: string, r: ProofRun | null) =>
      r
        ? `<div><div class="lbl ${r.result === "pass" ? "g" : "r"}">${label} · ${r.result === "pass" ? "passes" : "fails"}</div>${r.output ? `<pre>${esc(r.output)}</pre>` : ""}</div>`
        : `<div><div class="lbl mut">${label} · not run</div></div>`;
    return `<div class="mono mcmd mut">${esc(p.test.path)} › ${esc(p.test.name)}</div><div class="redgreen">${side("base", p.base)}${side("branch", p.head)}</div>`;
  }
  return `<pre class="out">$ ${esc(p.command)}${p.output ? `\n${esc(p.output)}` : ""}</pre>`;
}

const PROOF_ICON: Record<ManifestProof["kind"], string> = { media: "🖼️", test: "🧪", command: "⌨️" };

/** Whether the proofs are judged: not yet (no review), by agents at work or done, or by nobody. */
export type ProofState = "waiting" | "judged" | "unjudged";

/**
 * Does the change work: the owner's proofs, each with what the agents whose criteria judge them
 * made of it, then the project checks on one line.
 */
export function proofsHTML(m: Manifest | null, v: ManifestView, state: ProofState): string {
  if (!m?.proofs.length)
    return `<div class="verif none"><span class="sc s skip">!</span><div><b>No proof</b><div class="mut">Nothing shows that the change works: the owner gave no proof.</div></div></div>`;
  const proofs = m.proofs
    .map((p) => {
      const list = v.notes.get(`proof:${p.id}`) ?? [];
      const status = list.length ? scoreBadge(list) : state === "unjudged" ? `<span class="st claimed">nobody checks it</span>` : `<span class="st claimed">not checked yet</span>`;
      const look = p.look ? `<div class="look"><span class="lk">Look at</span>${rich(p.look)}</div>` : "";
      return `<div class="proof"><div class="proof-h">${status}<span class="pk" title="${p.kind}">${PROOF_ICON[p.kind]}</span><b>${rich(p.claim)}</b></div>${look}${glance(p, m, v)}</div>`;
    })
    .join("");
  const checks = m.checks.length
    ? `<div class="checks">${m.checks
        .map((c) => {
          const list = v.notes.get(`check:${c.name}`) ?? [];
          const tip = [c.command && `$ ${c.command}`, c.output, ...list.filter((n) => n.note).map((n) => (list.length > 1 ? `${critName(n.criterion)}: ${n.note}` : n.note))].filter(Boolean).join("\n");
          return `<span class="vcheck" title="${esc(tip)}">${c.result === "pass" ? '<span class="ok">✓</span>' : '<span class="minus">✗</span>'} ${esc(c.name)}${c.summary ? ` <span class="mut">${esc(c.summary)}</span>` : ""}${list.length ? ` ${badge(partScore(list, ALL_CRITERIA), "s")}` : ""}</span>`;
        })
        .join("")}</div>`
    : "";
  return `<div class="proofs">${proofs}${checks}</div>`;
}

/**
 * The rest of the manifest, folded at the bottom: its other screenshots, diagrams,
 * notes and files. "" when the owner gave none.
 */
export function ownerExtrasHTML(m: Manifest, v: ManifestView): string {
  const sections: [string, string, number][] = [];
  const add = (title: string, html: string, n: number) => html && sections.push([title, html, n]);

  // The screenshots a proof or the task shows are not shown twice.
  const media = m.media.filter((x) => x.id !== m.task?.media && !m.proofs.some((p) => p.kind === "media" && p.media === x.id));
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
