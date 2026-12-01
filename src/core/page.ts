// The page of an evaluation: one self-contained HTML file written next to its data, with the
// evaluation embedded (gzipped JSON, in base64) and the UI's script and styles inlined. It opens from the disk
// (file://), so no server has to run; the manifest's files sit next to it, in files/.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import type { Evals } from "./evals.ts";
import type { EvaluationView } from "./model.ts";
import { describeProject } from "./projects.ts";
import { packageRoot } from "./version.ts";

/** What the page script reads from the page. */
export interface PageData {
  project: string;
  view: EvaluationView;
  writtenAt: string;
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

/** JSON that cannot close the script element it sits in. */
/** A JSON escape of one character, such as the six characters backslash, u, 0, 0, 3, c for "<". */
const escapeOf = (code: number) => String.fromCharCode(92) + "u" + code.toString(16).padStart(4, "0");

export const embedJson = (data: unknown) =>
  JSON.stringify(data).replace(new RegExp("[<" + String.fromCharCode(0x2028, 0x2029) + "]", "g"), (c) => escapeOf(c.charCodeAt(0)));

const embedScript = (js: string) => js.replace(/<\/script/gi, "<\\/script");

/** The type of the page's data element when it holds the evaluation gzipped, in base64. */
export const GZIP_TYPE = "application/gzip+base64";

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

export function pageHTML(data: PageData, assets: PageAssets | null, compress = true): string {
  const e = data.view.evaluation;
  // The page stands alone: the logo goes in as a data URL.
  const icon = assets?.icon ? `data:image/svg+xml;base64,${Buffer.from(assets.icon).toString("base64")}` : "";
  const css = (assets?.css ?? "").replace(/url\(icon\.svg\)/g, icon ? `url("${icon}")` : "none");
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

/** Writes (or rewrites) the page of an evaluation, and returns its path. */
export function writePage(evals: Evals, id: number, assets: PageAssets | null = loadAssets()): string {
  const file = evals.pageFile(id);
  const data: PageData = { project: describeProject(evals.root).name, view: evals.view(id), writtenAt: new Date().toISOString() };
  writeFileSync(file, pageHTML(data, assets));
  return file;
}

/** A path as a link a browser opens. */
export const fileLink = (path: string) => `file:///${path.replace(/\\/g, "/").replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A/, "$1:")}`;
