import type { Actor, CommentAction, Kind, ThreadStatus, Verdict } from "../src/core/model.ts";
import { esc } from "./util.ts";

export const KIND_LABEL: Record<Kind, string> = { fix: "À corriger", suggest: "Suggestion", question: "Question", nit: "Détail", praise: "Bien vu" };
/** Types proposés pour un nouveau commentaire (les anciens « Détail » et « Bien vu » restent affichés). */
export const KIND_ORDER: Kind[] = ["fix", "suggest", "question"];
export const VERDICT_LABEL: Record<Verdict, string> = { comment: "Commentaires", approve: "Approuvé", changes: "Changements demandés" };
export const VERDICT_CLASS: Record<Verdict, string> = { comment: "k-info", approve: "k-ok", changes: "k-fix" };
export const STATUS_LABEL: Record<ThreadStatus, string> = { open: "Ouvert", fixed: "Corrigé, à vérifier", disputed: "Contesté", resolved: "Résolu" };
export const STATUS_CLASS: Record<ThreadStatus, string> = { open: "k-info", fixed: "k-brand", disputed: "k-warn", resolved: "k-ok" };
export const ACTION_TEXT: Record<CommentAction, string> = { fixed: "a marqué corrigé", dispute: "conteste", resolve: "a résolu", reopen: "a rouvert" };

/** Fiole : tests rattachés à une ligne. */
export const ICON_T =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M6 2h4M6.5 2v4.5L3 13a1 1 0 0 0 .9 1.5h8.2A1 1 0 0 0 13 13L9.5 6.5V2M4.6 10h6.8"/></svg>';
export const ICON_C =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3h11v7.5h-6L4.5 13v-2.5h-2z"/></svg>';

function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

export function avatar(a: Actor, small = false) {
  return `<span class="av${a.agent ? " agent" : ""}${small ? " s" : ""}" style="background:hsl(${hue(a.name)} 52% 42%)" title="${esc(a.name)}${a.agent ? " (agent)" : ""}">${esc([...a.name][0] ?? "?")}</span>`;
}

export function who(a: Actor, small = false) {
  return `${avatar(a, small)}<b>${esc(a.name)}</b>${a.agent ? '<span class="tag">agent</span>' : ""}`;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string, bad = false) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = message;
  t.classList.toggle("bad", bad);
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), bad ? 4000 : 2200);
}
