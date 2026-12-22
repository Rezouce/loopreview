// The page of an evaluation: one self-contained HTML file written next to its data, with the
// evaluation embedded (gzipped JSON, in base64) and the UI's script and styles inlined. It opens from the disk
// (file://), so no server has to run; the manifest's files sit next to it, in files/, and its
// screenshots are inlined too, as far as the page stays small. Each remark gets its own static
// page next to it, in findings/.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import type { Evals } from "./evals.ts";
import { extOf, IMAGE_EXT } from "./manifest.ts";
import { GZIP_TYPE, type EvaluationView, type Manifest } from "./model.ts";
import { describeProject } from "./projects.ts";
import { packageRoot } from "./version.ts";
import { verifyRuns, latest } from "./scores.ts";
import { FINDINGS_DIR, remarkHref, remarkPageHTML } from "./remark-page.ts";
import { readingOrder } from "./remarks.ts";
import type { Split } from "./chunks.ts";
import { loadSplit } from "./split.ts";

/** What the page script reads from the page. */
export interface PageData {
  project: string;
  view: EvaluationView;
  writtenAt: string;
  split?: Split | null;
  /** The commit the branch is at now, which a commit since may have moved past the evaluation's head: a rating of another one is of an older head. */
  tip?: string;
  /** Screenshots of the manifest as data URLs, by stored name: a harness preview cannot load files/. */
  images?: Record<string, string>;
}

/** How much the inlined screenshots may weigh, in base64, so that the page fits a harness preview (T3 Code takes 512 KB). */
export const IMAGE_BUDGET = 320 * 1024;
const PREVIEW_BUDGET = 512 * 1024;

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/**
 * The screenshots as data URLs, as many as the budget takes: those verify took running the
 * evidence (`runs`) first, then the request's, then the manifest's others. The rest stay links
 * to files/.
 */
export function inlineImages(m: Manifest | null | undefined, dir: string, budget = IMAGE_BUDGET, runs: string[] = []): Record<string, string> {
  const res: Record<string, string> = {};
  if (!m && !runs.length) return res;
  const media = m ? [...m.media.filter((x) => x.id === m.intent.media), ...m.media.filter((x) => x.id !== m.intent.media)] : [];
  let left = budget;
  for (const name of [...runs, ...media.flatMap((x) => [x.before, x.after])]) {
    if (!name || name in res || !IMAGE_EXT.includes(extOf(name))) continue;
    const file = join(dir, name);
    if (!existsSync(file)) continue;
    const prefix = `data:${MIME[extOf(name)]};base64,`;
    if (prefix.length + 4 * Math.ceil(statSync(file).size / 3) > left) continue;
    res[name] = prefix + readFileSync(file).toString("base64");
    left -= res[name]!.length;
  }
  return res;
}

export interface PageAssets {
  js: string;
  css: string;
  /** The logo, as an SVG document. */
  icon?: string;
}

/** The built UI (dist/web/app.js and style.css), next to the built lr or in the package. */
export function loadAssets(): PageAssets | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = packageRoot();
  for (const dir of [join(here, "web"), ...(root ? [join(root, "dist", "web")] : [])]) {
    const js = join(dir, "app.js");
    const css = join(dir, "style.css");
    const icon = join(dir, "icon.svg");
    if (existsSync(js) && existsSync(css))
      return { js: readFileSync(js, "utf8"), css: readFileSync(css, "utf8"), icon: existsSync(icon) ? readFileSync(icon, "utf8") : undefined };
  }
  return null;
}

/** A JSON escape of one character, such as the six characters backslash, u, 0, 0, 3, c for "<". */
const escapeOf = (code: number) => String.fromCharCode(92) + "u" + code.toString(16).padStart(4, "0");

/** JSON that cannot close the script element it sits in. */
export const embedJson = (data: unknown) =>
  JSON.stringify(data).replace(new RegExp("[<" + String.fromCharCode(0x2028, 0x2029) + "]", "g"), (c) => escapeOf(c.charCodeAt(0)));

const embedScript = (js: string) => js.replace(/<\/script/gi, "<\\/script");


/**
 * The evaluation as the page holds it: gzipped and in base64, so that a large diff still fits the
 * HTML previews of harnesses (T3 Code takes 512 KB); or as plain JSON.
 */
export function dataElement(data: PageData, compress: boolean): string {
  return compress
    ? `<script id="lr-data" type="${GZIP_TYPE}">${gzipSync(JSON.stringify(data), { level: 9 }).toString("base64")}</script>`
    : `<script id="lr-data" type="application/json">${embedJson(data)}</script>`;
}

/** Reads the evaluation back from a page, whichever way it is held (for tests and tools). */
export function readPageData(html: string): PageData {
  const m = /<script id="lr-data" type="([^"]+)">(.*?)<\/script>/s.exec(html);
  if (!m) throw new Error("This page holds no evaluation.");
  return JSON.parse(m[1] === GZIP_TYPE ? gunzipSync(Buffer.from(m[2]!, "base64")).toString("utf8") : m[2]!) as PageData;
}

/** The styles and the logo a page inlines: it stands alone, so the logo goes in as a data URL. */
function inlined(assets: PageAssets | null): { css: string; icon: string } {
  const icon = assets?.icon ? `data:image/svg+xml;base64,${Buffer.from(assets.icon).toString("base64")}` : "";
  return { icon, css: (assets?.css ?? "").replace(/url\(icon\.svg\)/g, icon ? `url("${icon}")` : "none") };
}

export function pageHTML(data: PageData, assets: PageAssets | null, compress = true): string {
  const e = data.view.evaluation;
  const { icon, css } = inlined(assets);
  const title = `#${e.id} ${e.head} · ${data.project} · LoopReview`.replace(/[<&]/g, "");
  const body = assets
    ? `<div id="app"></div>
  ${dataElement(data, compress)}
  <script type="module">${embedScript(assets.js)}</script>`
    : `<p>The LoopReview UI is not built: run <code>npm run build</code> in LoopReview, then <code>lr page ${e.id}</code>.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  ${icon ? `<link rel="icon" href="${icon}">` : ""}
  <style>${css}</style>
</head>
<body>
  ${body}
</body>
</html>
`;
}

/** Writes (or rewrites) the page of an evaluation and its remarks' pages, and returns its path. */
export function writePage(evals: Evals, id: number, assets: PageAssets | null = loadAssets()): string {
  const file = evals.pageFile(id);
  const project = describeProject(evals.root).name;
  for (let revision = evals.revision(id); ; ) {
    const view = evals.view(id);
    const data: PageData = { project, view, writtenAt: new Date().toISOString(), split: loadSplit(evals.common, view.evaluation.headSha), tip: evals.branchTip(view.evaluation) };
    const withoutImages = pageHTML(data, assets);
    const budget = Math.max(0, PREVIEW_BUDGET - Buffer.byteLength(withoutImages));
    const runs = [...verifyRuns(latest(view.evaluation)).values()].flatMap((r) => r.media);
    const images = inlineImages(view.evaluation.manifest, evals.filesDir(id), budget, runs);
    const names = Object.keys(images);
    let html = names.length ? pageHTML({ ...data, images }, assets) : withoutImages;
    // Gzip barely shrinks an image, so each weighs about its data URL in the page: drop the last
    // ones until they cover the excess, and check again (once, in practice).
    while (names.length && Buffer.byteLength(html) > PREVIEW_BUDGET) {
      for (let excess = Buffer.byteLength(html) - PREVIEW_BUDGET; excess > 0 && names.length; ) {
        const name = names.pop()!;
        excess -= images[name]!.length;
        delete images[name];
      }
      html = pageHTML({ ...data, images }, assets);
    }
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, html);
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    writeRemarkPages(file, data, assets);
    // When another command changed the evaluation while this snapshot was rendering, this writer
    // may have written over a newer page: it writes the pages again from the new snapshot.
    const now = evals.revision(id);
    if (now === revision) break;
    revision = now;
  }
  return file;
}

/** The folder of the remarks' pages, next to the evaluation's page. */
export const findingsDir = (pageFile: string) => join(dirname(pageFile), FINDINGS_DIR);

/** A remark's page, next to the evaluation's page. */
export const remarkFile = (pageFile: string, n: number) => join(dirname(pageFile), remarkHref(n));

/** Writes the page of each remark whose page changed. A remark never goes away, so neither does its page. */
function writeRemarkPages(pageFile: string, data: PageData, assets: PageAssets | null): void {
  const remarks = data.view.remarks;
  mkdirSync(findingsDir(pageFile), { recursive: true });
  const ctx = { project: data.project, evaluation: data.view.evaluation, remarkNumbersInOrder: readingOrder(remarks), ...inlined(assets) };
  for (const r of remarks) {
    const file = remarkFile(pageFile, r.number);
    const html = remarkPageHTML(r, ctx);
    if (!existsSync(file) || readFileSync(file, "utf8") !== html) writeFileSync(file, html);
  }
}

/** A path as a link a browser opens. */
export const fileLink = (path: string) => `file:///${path.replace(/\\/g, "/").replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A/, "$1:")}`;
