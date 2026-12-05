// The page of an evaluation, opened from the disk: it reads the evaluation embedded in it and
// shows the tab its address names (see route.ts).

import type { PageData } from "../src/core/page.ts";
import { decodePageData } from "./data.ts";
import { showRoute } from "./route.ts";
import { useCriteria } from "./util.ts";

const app = document.getElementById("app")!;

/** The evaluation the page holds: plain JSON, or gzipped in base64 (see src/core/page.ts). */
async function readData(): Promise<PageData | null> {
  const el = document.getElementById("lr-data");
  if (!el) return null;
  try {
    return await decodePageData(el.getAttribute("type"), el.textContent ?? "");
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
  showRoute(app, data, location.hash);
}

window.addEventListener("hashchange", route);
route();
