// The manifest on the evaluation page: what the owner provided besides the code, each item with
// the scores the agents gave it.

import { criterion, type Manifest, type ManifestProof, type ProofRun } from "../src/core/model.ts";
import { extOf, IMAGE_EXT } from "../src/core/manifest.ts";
import { GOOD_SCORE, partScore, type Lens, type Note } from "../src/core/scores.ts";
import { diagramSVG } from "./diagram.ts";
import { badge, esc } from "./util.ts";

const critName = (id: string) => criterion(id)?.name ?? id;
const text = (s: string) => (s ? `<div class="mtext">${esc(s).replace(/\n/g, "<br>")}</div>` : "");
const pre = (s: string) => (s ? `<pre class="mout">${esc(s)}</pre>` : "");

export interface ManifestView {
  notes: Map<string, Note[]>;
  lens: Lens;
  fileUrl: (name: string) => string;
  /** Items the reader opened or closed by hand, kept across redraws. */
  open: Map<string, boolean>;
}

function agentNotes(list: Note[]): string {
  const shown = list.filter((n) => n.note || n.score < 10).sort((a, b) => a.score - b.score);
  return shown.length ? `<div class="mnotes">${shown.map((n) => `<div class="note">${badge(n.score, "s")}<span class="chip">${esc(critName(n.criterion))}</span>${esc(n.note)}</div>`).join("")}</div>` : "";
}

/** One item: its score under the lens, its title, and its body with the agents' notes, folded unless it scores low. */
function item(v: ManifestView, key: string, title: string, tags: string, body: string): string {
  const list = (v.notes.get(key) ?? []).filter((n) => v.lens === "all" || n.criterion === v.lens);
  const score = partScore(list, "all");
  const open = v.open.get(key) ?? (score !== null && score < GOOD_SCORE);
  return `<details class="mitem" data-item="${esc(key)}"${open ? " open" : ""}>
    <summary>${badge(score, "s")}<b>${esc(title)}</b>${tags}</summary>
    <div class="mbody">${body}${agentNotes(list)}</div></details>`;
}

const tag = (label: string, kind = "") => `<span class="tag${kind ? ` ${kind}` : ""}">${esc(label)}</span>`;

function runHTML(label: string, r: ProofRun | null): string {
  if (!r) return "";
  return `<div class="mrun"><span class="mut">${label}</span> ${r.result === "pass" ? tag("pass", "ok") : tag("fail", "bad")}${pre(r.output)}</div>`;
}


function mediaFile(v: ManifestView, name: string, alt: string): string {
  const url = esc(v.fileUrl(name));
  return IMAGE_EXT.includes(extOf(name))
    ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${esc(alt)}" loading="lazy"></a>`
    : `<video src="${url}" controls preload="metadata"></video>`;
}

function mediaPair(v: ManifestView, x: Manifest["media"][number]): string {
  return `<div class="mpair${x.before && x.after ? " two" : ""}">${x.before ? `<div><div class="mut mlabel">Before</div>${mediaFile(v, x.before, `${x.title}, before`)}</div>` : ""}${x.after ? `<div><div class="mut mlabel">After</div>${mediaFile(v, x.after, `${x.title}, after`)}</div>` : ""}</div>`;
}

/** A proof as it reads at a glance: the screenshots, the test red then green, or the command and its output. */
function glance(p: ManifestProof, m: Manifest, v: ManifestView): string {
  if (p.kind === "media") {
    const x = m.media.find((y) => y.id === p.media);
    return x ? mediaPair(v, x) : "";
  }
  if (p.kind === "test") {
    const res = (r: ProofRun | null) => (r ? (r.result === "pass" ? tag("pass", "ok") : tag("fail", "bad")) : tag("not run"));
    return `<div class="vtest"><span class="mono mcmd">${esc(p.test.path)} › ${esc(p.test.name)}</span><span class="vruns"><span class="mut">base</span> ${res(p.base)} <span class="mut">→ branch</span> ${res(p.head)}</span></div>
      ${p.base?.output || p.head?.output ? `<details class="vmore"><summary class="mut">Outputs</summary>${runHTML("On the base", p.base)}${runHTML("On the branch", p.head)}</details>` : ""}`;
  }
  return `<div class="mono mcmd">$ ${esc(p.command)}</div>${pre(p.output)}`;
}

/**
 * What shows at a glance that the branch works: the owner's proofs, each with the verdict of the
 * agents on "Does the job", then the project checks on one line.
 */
export function verificationHTML(m: Manifest | null, v: ManifestView, judged: boolean): string {
  if (!m?.proofs.length)
    return `<div class="verif none"><span class="sc s skip">!</span><div><b>No verification</b><div class="mut">Nothing shows that the change works: the owner gave no proof.</div></div></div>`;
  const proofs = m.proofs
    .map((p) => {
      const list = v.notes.get(`proof:${p.id}`) ?? [];
      const score = partScore(list, "all");
      return `<div class="vproof">
        <div class="verif-h">${badge(score)}<b>${esc(p.title)}</b></div>
        <div class="verif-b">${glance(p, m, v)}${score === null && judged ? `<span class="mut">Not checked yet.</span>` : ""}${agentNotes(list)}</div></div>`;
    })
    .join("");
  const checks = m.checks.length
    ? `<div class="vchecks">${m.checks
        .map((c) => {
          const list = v.notes.get(`check:${c.name}`) ?? [];
          const tip = [c.command && `$ ${c.command}`, c.output, ...list.map((n) => `${n.score}/10 ${critName(n.criterion)}: ${n.note}`)].filter(Boolean).join("\n");
          return `<span class="vcheck" title="${esc(tip)}">${c.result === "pass" ? '<span class="plus">✓</span>' : '<span class="minus">✗</span>'} ${esc(c.summary || c.name)}${list.length ? ` ${badge(partScore(list, "all"), "s")}` : ""}</span>`;
        })
        .join("")}</div>`
    : "";
  return `<div class="verif"><div class="hrow"><span class="mut vlabel">Verification</span><span class="sp"></span>${
    judged ? "" : `<span class="mut">No agent evaluates “Does the job”: nobody checks these proofs.</span>`
  }</div>${proofs}${checks}</div>`;
}

/** The manifest's sections, or "" when the owner provided nothing besides the task. */
export function manifestHTML(m: Manifest, v: ManifestView): string {
  const sections: [string, string][] = [];
  const add = (title: string, html: string) => html && sections.push([title, html]);

  add(
    "Decisions",
    m.decisions
      .map((d) =>
        item(
          v,
          `decision:${d.id}`,
          d.title,
          d.choice ? `<span class="mut mchoice">→ ${esc(d.choice)}</span>` : d.options.length ? tag("open") : "",
          `${text(d.text)}${d.options.length ? `<ul class="mopts">${d.options.map((o) => `<li${o === d.choice ? ' class="on"' : ""}>${esc(o)}${o === d.choice ? " <span class=\"mut\">(chosen)</span>" : ""}</li>`).join("")}</ul>` : ""}`,
        ),
      )
      .join(""),
  );
  add("Risks", m.risks.map((x) => item(v, `risk:${x.id}`, x.title, tag(x.level, x.level === "breaking" ? "bad" : "warn"), text(x.text))).join(""));
  add(
    "Screenshots and videos",
    m.media.filter((x) => !m.proofs.some((p) => p.kind === "media" && p.media === x.id)).length
      ? `<div class="mmedia">${m.media
          .filter((x) => !m.proofs.some((p) => p.kind === "media" && p.media === x.id))
          .map(
            (x) => `<figure class="mfig"><figcaption><b>${esc(x.title)}</b>${x.caption ? ` <span class="mut">${esc(x.caption)}</span>` : ""}</figcaption>
            <div class="mpair${x.before && x.after ? " two" : ""}">${x.before ? `<div><div class="mut mlabel">Before</div>${mediaFile(v, x.before, `${x.title}, before`)}</div>` : ""}${x.after ? `<div><div class="mut mlabel">After</div>${mediaFile(v, x.after, `${x.title}, after`)}</div>` : ""}</div></figure>`,
          )
          .join("")}</div>`
      : "",
  );
  add("Diagrams", m.diagrams.map((d) => item(v, `diagram:${d.id}`, d.title, tag(d.kind), `${text(d.description)}<div class="dgbox">${diagramSVG(d, `dg-${d.id}`)}</div>`)).join(""));
  add("Notes", m.notes.map((n) => item(v, `note:${n.id}`, n.title, "", text(n.text))).join(""));
  add(
    "Files",
    m.files.map((f) => item(v, `file:${f.id}`, f.title, tag(extOf(f.path) || "file"), `${text(f.caption)}<a class="btn sm" href="${esc(v.fileUrl(f.path))}" target="_blank" rel="noopener">Open ${esc(f.title)}</a>`)).join(""),
  );
  if (!sections.length && !m.ticket) return "";
  return `<section class="card mcard">
    <div class="hrow"><h2>From the owner</h2><span class="mut">what was provided besides the code, scored by the agents</span><span class="sp"></span>
      ${m.ticket ? (/^https?:\/\//.test(m.ticket) ? `<a href="${esc(m.ticket)}" target="_blank" rel="noopener">${esc(m.ticket)}</a>` : `<span class="mono">${esc(m.ticket)}</span>`) : ""}</div>
    ${sections.map(([title, html]) => `<div class="msec"><h3>${title}</h3>${html}</div>`).join("")}
  </section>`;
}
