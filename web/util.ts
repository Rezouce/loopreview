import { IMAGE_REF } from "../src/core/mediaref.ts";

/** How much larger than its 12px design base the UI is drawn: the root font size (style.css) over 12. */
export const UI_SCALE = 16 / 12;

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type MediaUrl = (mediaId: string) => string;

export function md(src: string, media?: MediaUrl): string {
  const parts = src.split(/(```[\s\S]*?```|~~~~[\s\S]*?~~~~)/g);
  return parts
    .map((p, i) => {
      if (i % 2 === 1) {
        const body = p.replace(/^(```|~~~~)[^\n]*\n?/, "").replace(/\n?(```|~~~~)$/, "");
        return `<pre class="mdpre">${esc(body)}</pre>`;
      }
      return textHTML(p, media);
    })
    .join("");
}

const format = (s: string) =>
  esc(s)
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/\bhttps?:\/\/[^\s<)]+/g, (u) => `<a href="${u}" target="_blank" rel="noreferrer noopener">${u}</a>`);

// Inline formatting, with ![alt](media:<id>) as an image (a placeholder where no media URL is given).
function inline(s: string, media?: MediaUrl): string {
  let out = "";
  let last = 0;
  for (const m of s.matchAll(IMAGE_REF)) {
    out += format(s.slice(last, m.index));
    const alt = esc(m[1] || "image");
    const src = media ? esc(media(m[2]!)) : "";
    out += media
      ? `<button class="cimg" data-act="cimg" data-src="${src}" data-alt="${alt}" title="Enlarge" aria-label="Enlarge the image: ${alt}"><img src="${src}" alt="${alt}" loading="lazy"></button>`
      : `<span class="cimg-ph">[${alt}]</span>`;
    last = m.index + m[0].length;
  }
  return out + format(s.slice(last));
}

const LIST_ITEM = /^\s{0,3}([-*+]|\d{1,3}[.)])\s+(.*)$/;

// Lines with <br>, and runs of "- item" or "1. item" lines as lists (an indented line continues the item).
function textHTML(p: string, media?: MediaUrl): string {
  type Seg = { lines: string[] } | { tag: "ul" | "ol"; start: number; items: string[] };
  const segs: Seg[] = [];
  for (const line of p.split("\n")) {
    const last = segs.at(-1);
    const m = LIST_ITEM.exec(line);
    if (m) {
      const tag = /\d/.test(m[1]!) ? "ol" : "ul";
      if (last && "tag" in last && last.tag === tag) last.items.push(m[2]!);
      else segs.push({ tag, start: tag === "ol" ? parseInt(m[1]!, 10) : 1, items: [m[2]!] });
    } else if (last && "tag" in last && /^\s+\S/.test(line)) last.items[last.items.length - 1] += "\n" + line.trim();
    else if (last && "lines" in last) last.lines.push(line);
    else segs.push({ lines: [line] });
  }
  return segs
    .map((s, i) => {
      // An ordered list keeps the number it starts from ("3. Agreed" stays 3).
      if ("tag" in s) return `<${s.tag} class="mdl"${s.start !== 1 ? ` start="${s.start}"` : ""}>${s.items.map((x) => `<li>${inline(x, media).replace(/\n/g, "<br>")}</li>`).join("")}</${s.tag}>`;
      // A list is a block: the blank lines around it add nothing.
      let lines = s.lines;
      if (i > 0) while (lines.length && !lines[0]!.trim()) lines = lines.slice(1);
      if (i < segs.length - 1) while (lines.length && !lines.at(-1)!.trim()) lines = lines.slice(0, -1);
      return lines.map((l) => inline(l, media)).join("<br>");
    })
    .join("");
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

export function wdiff(a: string, b: string): [[number, number], [number, number]] | null {
  const m = Math.min(a.length, b.length);
  let p = 0;
  while (p < m && a[p] === b[p]) p++;
  let q = 0;
  while (q < m - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  while (p > 0 && /\w/.test(a[p - 1]!) && /\w/.test(a[p] ?? "")) p--;
  while (q > 0 && /\w/.test(a[a.length - q]!) && /\w/.test(a[a.length - q - 1] ?? "")) q--;
  const ra: [number, number] = [p, a.length - q];
  const rb: [number, number] = [p, b.length - q];
  if ((ra[1] - ra[0] + rb[1] - rb[0]) / (a.length + b.length || 1) > 0.6) return null;
  return [ra, rb];
}

export function ago(isoDate: string): string {
  const s = (Date.now() - new Date(isoDate).getTime()) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(isoDate).toLocaleDateString("en-US", { day: "numeric", month: "short" });
}

/** A muted "worktree" tag for a project checked out in a linked git worktree, its folder in the tooltip. */
export const worktreeTag = (folder: string | null | undefined) =>
  folder ? `<span class="tag wt" title="${esc(`Git worktree of this repository, in the folder ${folder}`)}">worktree</span>` : "";

/**
 * A project's name where only the name is shown (the switcher, the review header, the tab title):
 * the name alone, or with its folder when another listed project has the same name (two clones of
 * one repository both take the remote's name).
 */
export function projectLabel(p: { id: string; name: string; path: string }, all: { id: string; name: string }[]): string {
  if (!all.some((x) => x.id !== p.id && x.name === p.name)) return p.name;
  const folder = p.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  return folder ? `${p.name} (${folder})` : p.name;
}

export { plural } from "../src/core/text.ts";
