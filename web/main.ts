// The page of an evaluation, opened from the disk: it reads the evaluation embedded in it and
// shows the Summary (#) or the Code (#code, #code/<part>).

import type { PageData } from "../src/core/page.ts";
import { GZIP_TYPE } from "./route.ts";
import { renderCode } from "./code.ts";
import { renderEvaluation } from "./evaluation.ts";
import { parseRoute } from "./route.ts";
import { useCriteria } from "./util.ts";

const app = document.getElementById("app")!;

/** The evaluation the page holds: plain JSON, or gzipped in base64 (see src/core/page.ts). */
async function readData(): Promise<PageData | null> {
  const el = document.getElementById("lr-data");
  if (!el) return null;
  try {
    const text = el.textContent ?? "";
    if (el.getAttribute("type") !== GZIP_TYPE) return JSON.parse(text) as PageData;
    const bytes = Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0));
    const json = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    return JSON.parse(json) as PageData;
  } catch {
    return null;
  }
}

const data = await readData();
if (data) useCriteria(data.view.evaluation.criteria);

function route() {
  if (!data) {
    app.innerHTML = `<main class="page"><div class="empty"><h3>This page holds no evaluation</h3>Write it again with lr page &lt;id&gt;.</div></main>`;
    return;
  }
  app.onclick = app.onchange = null;
  const r = parseRoute(location.hash);
  if (r.page === "code") renderCode(app, data, r.part);
  else renderEvaluation(app, data);
}

window.addEventListener("hashchange", route);
route();
