// Which page of an evaluation the address shows: the Summary (#) or the Code (#code, #code/<part>).

export type Route = { page: "summary" } | { page: "code"; part: string | null };

export function parseRoute(hash: string): Route {
  const [page, part] = hash.replace(/^#\/?/, "").split("/");
  return page === "code" ? { page: "code", part: part || null } : { page: "summary" };
}
