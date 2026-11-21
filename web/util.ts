/** Pure UI functions: escaping, minimal Markdown, syntax highlighting, word diff. */

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Minimal, safe Markdown: code blocks, `code`, **bold**, http(s) links, line breaks. */
export function md(src: string): string {
  const parts = src.split(/(```[\s\S]*?```|~~~~[\s\S]*?~~~~)/g);
  return parts
    .map((p, i) => {
      if (i % 2 === 1) {
        const body = p.replace(/^(```|~~~~)[^\n]*\n?/, "").replace(/\n?(```|~~~~)$/, "");
        return `<pre class="mdpre">${esc(body)}</pre>`;
      }
      return esc(p)
        .replace(/`([^`\n]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
        .replace(/\bhttps?:\/\/[^\s<)]+/g, (u) => `<a href="${u}" target="_blank" rel="noreferrer noopener">${u}</a>`)
        .replace(/\n/g, "<br>");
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

/** Light highlighting (keywords, strings, numbers, comments) and marking of changed words. */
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

/** Invisible or bidirectional control characters: shown in plain text, since they can hide code. */
const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
export const showInvisible = (html: string) =>
  html.replace(INVISIBLE, (ch) => {
    const code = ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    return `<span class="inv" title="Invisible character U+${code}">U+${code}</span>`;
  });

/** Changed range between two paired lines, aligned on words. Null if almost everything changes. */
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

/** "1 thread", "0 threads", "2 threads" (English rule: singular only for exactly 1). */
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
