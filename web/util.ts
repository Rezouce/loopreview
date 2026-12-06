import type { Criterion } from "../src/core/model.ts";
import { scoreHue } from "../src/core/scores.ts";

/** The names of the page's criteria: a page shows one evaluation, whose criteria are set once as it loads. */
const names = new Map<string, string>();
export const useCriteria = (list: Criterion[]) => list.forEach((c) => names.set(c.id, c.name));
export const critName = (id: string) => names.get(id) ?? id;

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Flashes the element the reader was taken to (the .flash animation). A second jump to it before
 * the first flash ends starts it again.
 */
export function flash(el: HTMLElement): void {
  el.classList.remove("flash");
  void el.offsetWidth; // the browser applies the removal, so adding the class back starts the animation over
  el.classList.add("flash");
  el.addEventListener("animationend", () => el.classList.remove("flash"), { once: true });
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ago(isoDate: string): string {
  const s = (Date.now() - new Date(isoDate).getTime()) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(isoDate).toLocaleDateString("en-US", { day: "numeric", month: "short" });
}

export function duration(from: string | null, to: string | null): string {
  if (!from) return "";
  const s = Math.max(0, Math.round(((to ? new Date(to) : new Date()).getTime() - new Date(from).getTime()) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/** The CSS variable that colours an element by score; grey when not scored. A point passes its criterion's minimum as `good`. */
export const scoreVar = (score: number | null, good?: number) => (score === null ? "--h:0;--sat:0%" : `--h:${Math.round(scoreHue(score, good))}`);

/** A score in its colour; `tip`, shown on hover, says why. Without one, hovering shows nothing: the score is already in sight. */
export const badge = (score: number | null, extra = "", tip?: string, good?: number) =>
  `<span class="sc ${extra}${tip ? " tip" : ""}" style="${scoreVar(score, good)}"${tip || score === null ? ` title="${esc(tip ?? "Not scored yet")}"` : ""}>${score === null ? "–" : score}</span>`;

export function topbar(crumbs: string[]): string {
  return `<header class="top"><a class="brand" href="#/"><span class="logo"></span>LoopReview</a>${crumbs.map((c) => `<span class="crumb-sep">/</span>${c}`).join("")}</header>`;
}


const KW = new Set(
  (
    "import from export const let var function return if else for while do switch case break continue await async of in type " +
    "interface new true false null undefined yield class extends implements public private protected static readonly enum " +
    "def lambda pass raise try except finally with as None True False self elif not and or is fn pub mut impl struct use mod " +
    "match func package go defer chan map range nil throw throws catch void int string bool float double char long echo"
  ).split(" "),
);
const HASH_COMMENT = /\.(py|rb|sh|bash|zsh|ya?ml|toml|ps1|r|pl|conf|ini|dockerfile|mk|makefile)$|(^|\/)(Dockerfile|Makefile)$/i;
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|json|py|rb|go|rs|java|kt|cs|php|c|h|cpp|hpp|swift|css|scss|sh|ps1|ya?ml|toml|sql|vue|svelte|dart|scala|lua)$|(^|\/)(Dockerfile|Makefile)$/i;

export function hl(text: string, path: string, range: [number, number] | null): string {
  const n = text.length;
  if (!n) return "";
  const cls: string[] = new Array(n).fill("");
  if (CODE.test(path)) {
    const comment = HASH_COMMENT.test(path) ? "(#.*$)" : "(\\/\\/.*$|\\/\\*.*?\\*\\/|--\\s.*$)";
    const re = new RegExp(
      `${comment}|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)`,
      "g",
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      let c = "";
      if (m[1]) c = "com";
      else if (m[2]) c = "str";
      else if (m[3]) c = "num";
      else if (m[4]) {
        if (KW.has(m[4])) c = "kw";
        else if (text[re.lastIndex] === "(") c = "fn";
        else if (/^[A-Z]/.test(m[4])) c = "ty";
      }
      for (let k = m.index; k < re.lastIndex; k++) cls[k] = c;
      if (re.lastIndex === m.index) re.lastIndex++;
    }
  }
  const inR = (x: number) => !!range && x >= range[0] && x < range[1];
  let h = "";
  let k = 0;
  while (k < n) {
    const c = cls[k]!;
    const w = inR(k);
    let e = k + 1;
    while (e < n && cls[e] === c && inR(e) === w) e++;
    const cl = [c, w ? "wd" : ""].filter(Boolean).join(" ");
    const seg = showInvisible(esc(text.slice(k, e)));
    h += cl ? `<span class="${cl}">${seg}</span>` : seg;
    k = e;
  }
  return h;
}

const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
export const showInvisible = (html: string) =>
  html.replace(INVISIBLE, (ch) => {
    const code = ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    return `<span class="inv" title="Invisible character U+${code}">U+${code}</span>`;
  });

export const block = (label: string, body: string | undefined) => (body ? `<div class="blk"><span class="k">${label}</span><div>${esc(body)}</div></div>` : "");

export const REFUSED_TAG = `<span class="tag bad">fix not accepted</span>`;
export const refusedHTML = (detail: string, refusal: { where: string; note: string }) =>
  block("Was at", refusal.where) + block("Problem", detail) + block("Still", refusal.note);
