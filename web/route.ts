// Which tab of an evaluation the address shows, and showing it.

import type { PageData } from "../src/core/page.ts";
import { renderCode } from "./code.ts";
import { renderRequest } from "./request.ts";
import { renderReview } from "./review.ts";
import { defaultTab } from "./shell.ts";
import { renderSplit } from "./split.ts";

export type Route =
  | { page: "default" }
  | { page: "request" }
  | { page: "review" }
  | { page: "split" }
  | { page: "code"; part: string | null; finding: string | null };

export function parseRoute(hash: string): Route {
  const [page, arg] = hash.replace(/^#\/?/, "").split("/");
  if (page === "request" || page === "review" || page === "split") return { page };
  if (page === "code") return { page: "code", part: arg || null, finding: null };
  if (page === "finding" && arg) return { page: "code", part: null, finding: decodeURIComponent(arg) };
  return { page: "default" };
}

/** Renders the tab the address names; a page whose head was not split has no Split tab. */
export function showRoute(app: HTMLElement, data: PageData, hash: string): void {
  app.onclick = app.onchange = null;
  const r = parseRoute(hash);
  const page = r.page === "default" ? defaultTab(data) : r.page;
  if (r.page === "code") renderCode(app, data, r.part, r.finding);
  else if (page === "code") renderCode(app, data, null);
  else if (page === "review") renderReview(app, data);
  else if (page === "split" && data.split) renderSplit(app, data);
  else renderRequest(app, data);
}
