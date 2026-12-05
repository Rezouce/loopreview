// The page of an evaluation, opened from the disk: it reads the evaluation embedded in it and
// shows one of its tabs: the Request (#request), the Review (#review), the Split of the head into
// pull requests (#split) or the Code (#code, #code/<part>, #finding/<id>). With no tab in the address, the Request until a review has run,
// then the Review.

import type { PageData } from "../src/core/page.ts";
import { renderCode } from "./code.ts";
import { decodePageData } from "./data.ts";
import { renderReview } from "./review.ts";
import { parseRoute } from "./route.ts";
import { defaultTab } from "./shell.ts";
import { useCriteria } from "./util.ts";
import { renderRequest } from "./request.ts";
import { renderSplit } from "./split.ts";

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
  app.onclick = app.onchange = null;
  const r = parseRoute(location.hash);
  const page = r.page === "default" ? defaultTab(data) : r.page;
  if (r.page === "code") renderCode(app, data, r.part, r.finding);
  else if (page === "code") renderCode(app, data, null);
  else if (page === "review") renderReview(app, data);
  else if (page === "split" && data.split) renderSplit(app, data);
  else renderRequest(app, data);
}

window.addEventListener("hashchange", route);
route();
