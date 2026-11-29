import type { Actor, CommentAction, Kind, Manifest, ThreadView } from "../src/core/model.ts";
import { shortSha } from "../src/core/text.ts";
import { sameActor } from "../src/core/approval.ts";
import { targetShort } from "./targets.ts";
import { ACTION_TEXT, avatar, KIND_LABEL, KIND_ORDER, STATUS_CLASS, STATUS_LABEL, who } from "./ui.ts";
import { ago, esc, md } from "./util.ts";
import { KIND_TERM, STATUS_TERM, termAttrs } from "./terms.ts";

export interface ThreadUi {
  me: Actor;
  isAuthor: boolean;
  reviewOpen: boolean;
  reply: { tid: number; action?: CommentAction; text: string; error?: string } | null;
  shown: Set<number>;
  manifest: Manifest | null;
  editId?: number;
  composer: () => string;
  mediaUrl?: (mediaId: string) => string;
}

export function lineLabel(t: { start: number; end: number; side: string }) {
  return (t.start === t.end ? `L${t.start}` : `L${t.start}–${t.end}`) + (t.side === "old" ? " (before)" : "");
}

export const placeLabel = (t: ThreadView, m: Manifest | null) => (t.target ? targetShort(t.target, m) : lineLabel(t.pos));

function suggHTML(t: ThreadView, code: string) {
  const old = t.snippet.map((s) => `<div class="l d">- ${esc(s.text)}</div>`).join("");
  const neu = code.split("\n").map((l) => `<div class="l a">+ ${esc(l)}</div>`).join("");
  return `<div class="sugg"><div class="sh">Suggested change</div>${old}${neu}</div>`;
}

const isMineDraft = (t: ThreadView, me: Actor) => t.draft && sameActor(t.author, me);
export const hasMyDraft = (t: ThreadView, me: Actor) => isMineDraft(t, me) || t.comments.some((c) => c.draft && sameActor(c.author, me));

export function threadHTML(t: ThreadView, ui: ThreadUi): string {
  if (ui.editId === t.id) return ui.composer();
  const me = ui.me;
  const first = t.comments[0];
  const mine = isMineDraft(t, me);
  if (t.status === "resolved" && !hasMyDraft(t, me) && !ui.shown.has(t.id)) {
    return `<div class="thread" id="t${t.id}" data-tid="${t.id}"><div class="rline"><span style="color:var(--success)">✓</span><span>T${t.id} resolved</span>
      <span class="ex1">${esc(t.author.name)}: ${esc((first?.body ?? "").split("\n")[0])}</span><button class="lk" data-act="expand-thread" data-tid="${t.id}">Show</button></div></div>`;
  }
  const flags = [
    `<span class="pill ${"k-" + t.kind}"${termAttrs(KIND_TERM[t.kind])}>${KIND_LABEL[t.kind]}</span>`,
    t.draft
      ? '<span class="pill k-warn">draft</span>'
      : t.status !== "open"
        ? `<span class="pill ${STATUS_CLASS[t.status]}"${termAttrs(STATUS_TERM[t.status])}>${STATUS_LABEL[t.status]}</span>`
        : "",
    t.authorRemoved && t.status !== "resolved" ? '<span class="pill" title="The human removed this reviewer from the review: its threads no longer block">author removed</span>' : "",
    t.pos.outdated ? '<span class="pill" title="The code changed since this comment">code changed since</span>' : "",
    t.target && t.pos.missing ? '<span class="pill" title="The owner removed the commented block from the description">no longer described</span>' : "",
  ].join("");
  let h = `<div class="thread${t.draft ? " draft" : ""}${t.status === "disputed" ? " disputed" : ""}" id="t${t.id}" data-tid="${t.id}">
    <div class="msg"><div class="who">${who(t.author)}${flags}<span class="when">T${t.id} · ${t.draft ? "" : ago(first?.at ?? t.createdAt) + " · "}${esc(placeLabel(t, ui.manifest))}</span>
      ${mine ? `<span class="tools"><button class="lk" data-act="edit" data-tid="${t.id}">Edit</button><button class="lk" data-act="del" data-tid="${t.id}">Delete</button></span>` : ""}</div>
      ${t.quote ? `<div class="quote" style="margin:0.3333rem 0 0.5rem">"${esc(t.quote)}"</div>` : ""}
      ${t.pos.outdated && t.snippet.length ? `<div class="sugg" style="margin:0.3333rem 0 0.5rem"><div class="sh">Commented code (version ${t.revision})</div>${t.snippet.map((s) => `<div class="l c">${esc(s.text)}</div>`).join("")}</div>` : ""}
      <div class="body">${md(first?.body ?? "", ui.mediaUrl)}</div>${first?.suggestion !== undefined ? suggHTML(t, first.suggestion) : ""}</div>`;
  t.comments.slice(1).forEach((c, k) => {
    // A resolve that only repeats the message before it says nothing more than its "resolved" label.
    const echo = c.action === "resolve" && c.body.trim() === (t.comments[k]?.body ?? "").trim();
    const mineC = c.draft && sameActor(c.author, me);
    const act = c.action ? `<span class="act">${ACTION_TEXT[c.action]}${c.fixedIn ? ` in <span class="mono">${esc(shortSha(c.fixedIn))}</span>` : ""}</span>` : "";
    h += `<div class="msg${c.draft ? " rdraft" : ""}"><div class="who">${who(c.author)}${act}${c.draft ? '<span class="pill k-warn">draft</span>' : `<span class="when">${ago(c.at)}</span>`}
      ${mineC ? `<span class="tools"><button class="lk" data-act="del-comment" data-tid="${t.id}" data-cid="${c.id}">Delete</button></span>` : ""}</div>
      ${c.body && !echo ? `<div class="body">${md(c.body, ui.mediaUrl)}</div>` : ""}${c.suggestion !== undefined ? suggHTML(t, c.suggestion) : ""}</div>`;
  });
  if (ui.reply?.tid === t.id) {
    const a = ui.reply.action;
    const label = a === "dispute" ? "Dispute" : a === "fixed" ? "Mark fixed" : a === "resolve" ? "Resolve" : a === "reopen" ? "Reopen" : "Reply";
    h += `<div class="reply"><textarea class="ta" placeholder="${a === "dispute" ? "Why do you disagree?" : "Your reply…"}">${esc(ui.reply.text)}</textarea>
      ${ui.reply.error ? `<div class="err">${esc(ui.reply.error)}</div>` : ""}
      <div class="cbar"><span class="hint"><kbd>Ctrl</kbd>+<kbd>↵</kbd></span><button class="btn" data-act="reply-cancel">Cancel</button><button class="btn pri" data-act="reply-save" data-tid="${t.id}">${label}</button></div></div>`;
  } else if (!t.draft && ui.reviewOpen) {
    const btns: string[] = [`<button class="replyph" data-act="reply" data-tid="${t.id}">Reply…</button>`];
    if (t.status === "disputed") {
      const disputer = [...t.comments].reverse().find((c) => c.action === "dispute")?.author.name ?? "the owner";
      btns.push(`<button class="btn sm" data-act="arbitrate" data-side="reviewer" data-tid="${t.id}" title="It needs a fix: reopens the thread">Side with ${esc(t.author.name)}</button>`);
      btns.push(`<button class="btn sm" data-act="arbitrate" data-side="author" data-tid="${t.id}" title="Keep it as is: resolves the thread">Side with ${esc(disputer)}</button>`);
    } else if (t.status === "resolved") btns.push(`<button class="btn sm" data-act="action" data-action="reopen" data-tid="${t.id}">Reopen</button>`);
    else {
      if (ui.isAuthor && t.status === "open") {
        btns.push(`<button class="btn sm" data-act="action" data-action="fixed" data-tid="${t.id}">Fixed</button>`);
        btns.push(`<button class="btn sm" data-act="reply" data-action="dispute" data-tid="${t.id}">Dispute</button>`);
      }
      btns.push(`<button class="btn sm" data-act="action" data-action="resolve" data-tid="${t.id}">Resolve</button>`);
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

export function composerHTML(c: ComposerView, me: Actor, where: string, code: string | null) {
  return `<div class="thread composer" data-composer>
    <div class="chead">${avatar(me, true)}<b>${c.editId ? "Edit comment" : "New comment"}</b><span class="mut">${esc(where)}</span></div>
    ${c.quote ? `<div class="quote">"${esc(c.quote)}"</div>` : ""}
    <div class="kinds">${KIND_ORDER.map((k, n) => `<button class="kchip k-${k}${c.kind === k ? " on" : ""}" data-act="kind" data-kind="${k}" title="Alt+${n + 1}">${KIND_LABEL[k]}</button>`).join("")}</div>
    <textarea class="ta main-ta" placeholder="Your comment… (\`code\`, **bold** and pasted or dropped images accepted)">${esc(c.text)}</textarea>
    ${code !== null && c.sugg !== null ? `<div class="sedit"><div class="sh">Suggested code (replaces ${esc(code)})<button class="lk" data-act="sugg-off">Remove</button></div><textarea class="ta code-ta" spellcheck="false">${esc(c.sugg)}</textarea></div>` : ""}
    ${c.error ? `<div class="err" style="padding-top:0.5rem">${esc(c.error)}</div>` : ""}
    <div class="cbar">${code !== null && c.sugg === null ? '<button class="btn" data-act="sugg-on">± Suggest code</button>' : ""}
      <span class="hint"><kbd>Ctrl</kbd>+<kbd>↵</kbd> · <kbd>Esc</kbd></span>
      <button class="btn" data-act="c-cancel">Cancel</button><button class="btn pri" data-act="c-save">${c.editId ? "Save" : "Add to round"}</button></div></div>`;
}
