// Which tab of an evaluation the address shows: the Request (#request), the Review (#review), the
// split into pull requests (#split) or the Code (#code, #code/<part>, #finding/<id>). With no address, the page picks (see main.ts).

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
