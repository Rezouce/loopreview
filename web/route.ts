import type { PageData } from "../src/core/page.ts";
import { renderRequest } from "./request.ts";
import { renderReview } from "./review.ts";
import { defaultTab } from "./shell.ts";
import { renderSplit } from "./split.ts";

export type Route = { page: "default" } | { page: "request" } | { page: "review" } | { page: "split" };

export function parseRoute(hash: string): Route {
  const [page] = hash.replace(/^#\/?/, "").split("/");
  if (page === "request" || page === "review" || page === "split") return { page };
  return { page: "default" };
}

export function showRoute(app: HTMLElement, data: PageData, hash: string): void {
  app.onclick = app.onchange = null;
  const r = parseRoute(hash);
  const page = r.page === "default" ? defaultTab(data) : r.page;
  if (page === "review") renderReview(app, data);
  else if (page === "split" && data.split) renderSplit(app, data);
  else renderRequest(app, data);
}
