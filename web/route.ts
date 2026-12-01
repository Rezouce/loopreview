// Which page of an evaluation the address shows: the Summary (#) or the Code (#code, #code/<part>).

/** The type of the page's data element when it holds the evaluation gzipped (src/core/page.ts must match). */
export const GZIP_TYPE = "application/gzip+base64";

export type Route = { page: "summary" } | { page: "code"; part: string | null };

export function parseRoute(hash: string): Route {
  const [page, part] = hash.replace(/^#\/?/, "").split("/");
  return page === "code" ? { page: "code", part: part || null } : { page: "summary" };
}
