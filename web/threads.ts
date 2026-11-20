import type { Actor, CommentAction, Kind, Manifest, ThreadView } from "../src/core/model.ts";
import { targetShort } from "./targets.ts";
import { ACTION_TEXT, avatar, KIND_LABEL, KIND_ORDER, STATUS_CLASS, STATUS_LABEL, who } from "./ui.ts";
import { ago, esc, md } from "./util.ts";

/**
 * Rendu d'un fil (lignes de code ou bloc du manifeste) et du formulaire de commentaire.
 * Les actions passent par les mêmes data-act dans tous les onglets.
 */

export interface ThreadUi {
  me: Actor;
  isAuthor: boolean;
  reviewOpen: boolean;
  reply: { tid: number; action?: CommentAction; text: string; error?: string } | null;
  /** Fils résolus dépliés par l'utilisateur. */
  shown: Set<number>;
  manifest: Manifest | null;
  /** Fil en cours de modification : il est remplacé par le formulaire. */
  editId?: number;
  composer: () => string;
}

export function lineLabel(t: { start: number; end: number; side: string }) {
  return (t.start === t.end ? `L${t.start}` : `L${t.start}–${t.end}`) + (t.side === "old" ? " (avant)" : "");
}

/** Emplacement d'un fil : lignes, ou bloc du manifeste. */
export const placeLabel = (t: ThreadView, m: Manifest | null) => (t.target ? targetShort(t.target, m) : lineLabel(t.pos));

function suggHTML(t: ThreadView, code: string) {
  const old = t.snippet.map((s) => `<div class="l d">- ${esc(s.text)}</div>`).join("");
  const neu = code.split("\n").map((l) => `<div class="l a">+ ${esc(l)}</div>`).join("");
  return `<div class="sugg"><div class="sh">Modification proposée</div>${old}${neu}</div>`;
}

const isMineDraft = (t: ThreadView, me: Actor) => t.draft && t.author.name === me.name;
export const hasMyDraft = (t: ThreadView, me: Actor) => isMineDraft(t, me) || t.comments.some((c) => c.draft && c.author.name === me.name);

export function threadHTML(t: ThreadView, ui: ThreadUi): string {
  if (ui.editId === t.id) return ui.composer();
  const me = ui.me;
  const first = t.comments[0];
  const mine = isMineDraft(t, me);
  if (t.status === "resolved" && !hasMyDraft(t, me) && !ui.shown.has(t.id)) {
    return `<div class="thread" id="t${t.id}" data-tid="${t.id}"><div class="rline"><span style="color:var(--success)">✓</span><span>T${t.id} résolu</span>
      <span class="ex1">${esc(t.author.name)} : ${esc((first?.body ?? "").split("\n")[0])}</span><button class="lk" data-act="expand-thread" data-tid="${t.id}">Voir</button></div></div>`;
  }
  const flags = [
    `<span class="pill ${"k-" + t.kind}">${KIND_LABEL[t.kind]}</span>`,
    t.draft ? '<span class="pill k-warn">brouillon</span>' : t.status !== "open" ? `<span class="pill ${STATUS_CLASS[t.status]}">${STATUS_LABEL[t.status]}</span>` : "",
    t.pos.outdated ? '<span class="pill" title="Le code a changé depuis ce commentaire">code modifié depuis</span>' : "",
    t.target && t.pos.missing ? '<span class="pill" title="Le bloc commenté n\'est plus dans le manifeste courant">absent du manifeste</span>' : "",
  ].join("");
  let h = `<div class="thread${t.draft ? " draft" : ""}${t.status === "disputed" ? " disputed" : ""}" id="t${t.id}" data-tid="${t.id}">
    <div class="msg"><div class="who">${who(t.author)}${flags}<span class="when">T${t.id} · ${t.draft ? "" : ago(first?.at ?? t.createdAt) + " · "}${esc(placeLabel(t, ui.manifest))}</span>
      ${mine ? `<span class="tools"><button class="lk" data-act="edit" data-tid="${t.id}">Modifier</button><button class="lk" data-act="del" data-tid="${t.id}">Supprimer</button></span>` : ""}</div>
      ${t.quote ? `<div class="quote" style="margin:4px 0 6px">« ${esc(t.quote)} »</div>` : ""}
      ${t.pos.outdated && t.snippet.length ? `<div class="sugg" style="margin:4px 0 6px"><div class="sh">Code commenté (révision ${t.revision})</div>${t.snippet.map((s) => `<div class="l c">${esc(s.text)}</div>`).join("")}</div>` : ""}
      <div class="body">${md(first?.body ?? "")}</div>${first?.suggestion !== undefined ? suggHTML(t, first.suggestion) : ""}</div>`;
  t.comments.slice(1).forEach((c) => {
    const mineC = c.draft && c.author.name === me.name;
    const act = c.action ? `<span class="act">${ACTION_TEXT[c.action]}${c.fixedIn ? ` dans <span class="mono">${esc(c.fixedIn.slice(0, 8))}</span>` : ""}</span>` : "";
    h += `<div class="msg${c.draft ? " rdraft" : ""}"><div class="who">${who(c.author)}${act}${c.draft ? '<span class="pill k-warn">brouillon</span>' : `<span class="when">${ago(c.at)}</span>`}
      ${mineC ? `<span class="tools"><button class="lk" data-act="del-comment" data-tid="${t.id}" data-cid="${c.id}">Supprimer</button></span>` : ""}</div>
      ${c.body ? `<div class="body">${md(c.body)}</div>` : ""}${c.suggestion !== undefined ? suggHTML(t, c.suggestion) : ""}</div>`;
  });
  if (ui.reply?.tid === t.id) {
    const a = ui.reply.action;
    const label = a === "dispute" ? "Contester" : a === "fixed" ? "Marquer corrigé" : a === "resolve" ? "Résoudre" : a === "reopen" ? "Rouvrir" : "Répondre";
    h += `<div class="reply"><textarea class="ta" placeholder="${a === "dispute" ? "Pourquoi n'êtes-vous pas d'accord ?" : "Votre réponse…"}">${esc(ui.reply.text)}</textarea>
      ${ui.reply.error ? `<div class="err">${esc(ui.reply.error)}</div>` : ""}
      <div class="cbar"><span class="hint"><kbd>Ctrl</kbd>+<kbd>↵</kbd></span><button class="btn" data-act="reply-cancel">Annuler</button><button class="btn pri" data-act="reply-save" data-tid="${t.id}">${label}</button></div></div>`;
  } else if (!t.draft && ui.reviewOpen) {
    const btns: string[] = [`<button class="replyph" data-act="reply" data-tid="${t.id}">Répondre…</button>`];
    if (t.status === "disputed") {
      const disputer = [...t.comments].reverse().find((c) => c.action === "dispute")?.author.name ?? "l'auteur";
      btns.push(`<button class="btn sm" data-act="arbitrate" data-side="reviewer" data-tid="${t.id}" title="Il faut corriger : rouvre le fil">Donner raison à ${esc(t.author.name)}</button>`);
      btns.push(`<button class="btn sm" data-act="arbitrate" data-side="author" data-tid="${t.id}" title="On garde tel quel : résout le fil">Donner raison à ${esc(disputer)}</button>`);
    } else if (t.status === "resolved") btns.push(`<button class="btn sm" data-act="action" data-action="reopen" data-tid="${t.id}">Rouvrir</button>`);
    else {
      if (ui.isAuthor && t.status === "open") {
        btns.push(`<button class="btn sm" data-act="action" data-action="fixed" data-tid="${t.id}">Corrigé</button>`);
        btns.push(`<button class="btn sm" data-act="reply" data-action="dispute" data-tid="${t.id}">Contester</button>`);
      }
      btns.push(`<button class="btn sm" data-act="action" data-action="resolve" data-tid="${t.id}">Résoudre</button>`);
    }
    h += `<div class="acts">${btns.join("")}</div>`;
  }
  return h + "</div>";
}

export interface ComposerView {
  kind: Kind;
  text: string;
  sugg: string | null;
  quote: string;
  editId?: number;
  error?: string;
}

/**
 * Formulaire d'un nouveau commentaire ou d'une modification. `where` : emplacement affiché ;
 * `code` : libellé de la plage remplacée par une proposition de code, null pour un bloc du manifeste.
 */
export function composerHTML(c: ComposerView, me: Actor, where: string, code: string | null) {
  return `<div class="thread composer" data-composer>
    <div class="chead">${avatar(me, true)}<b>${c.editId ? "Modifier le commentaire" : "Nouveau commentaire"}</b><span class="mut">${esc(where)}</span></div>
    ${c.quote ? `<div class="quote">« ${esc(c.quote)} »</div>` : ""}
    <div class="kinds">${KIND_ORDER.map((k, n) => `<button class="kchip k-${k}${c.kind === k ? " on" : ""}" data-act="kind" data-kind="${k}" title="Alt+${n + 1}">${KIND_LABEL[k]}</button>`).join("")}</div>
    <textarea class="ta main-ta" placeholder="Votre commentaire… (\`code\` et **gras** acceptés)">${esc(c.text)}</textarea>
    ${code !== null && c.sugg !== null ? `<div class="sedit"><div class="sh">Code proposé (remplace ${esc(code)})<button class="lk" data-act="sugg-off">Retirer</button></div><textarea class="ta code-ta" spellcheck="false">${esc(c.sugg)}</textarea></div>` : ""}
    ${c.error ? `<div class="err" style="padding-top:6px">${esc(c.error)}</div>` : ""}
    <div class="cbar">${code !== null && c.sugg === null ? '<button class="btn" data-act="sugg-on">± Proposer du code</button>' : ""}
      <span class="hint"><kbd>Ctrl</kbd>+<kbd>↵</kbd> · <kbd>Esc</kbd></span>
      <button class="btn" data-act="c-cancel">Annuler</button><button class="btn pri" data-act="c-save">${c.editId ? "Enregistrer" : "Ajouter à la revue"}</button></div></div>`;
}
