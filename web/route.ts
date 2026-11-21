/** Addresses of a review page: #/p/<project>/r/<id>[/overview|/architecture|/code|/activity]. */

export type Tab = "overview" | "architecture" | "code" | "activity";
export const TABS: Tab[] = ["overview", "architecture", "code", "activity"];

export interface ReviewRoute {
  pid: string;
  id: number;
  /** null: address without a suffix, the tab depends on whether a manifest exists. */
  tab: Tab | null;
}

export function parseReviewHash(hash: string): ReviewRoute | null {
  const m = /^#\/p\/([0-9a-f]+)\/r\/(\d+)(?:\/([a-z]+))?\/?$/.exec(hash);
  if (!m) return null;
  const suffix = m[3];
  // "files": old name of the Code tab.
  const tab = suffix === undefined ? null : suffix === "files" ? "code" : (TABS as string[]).includes(suffix) ? (suffix as Tab) : undefined;
  if (tab === undefined) return null;
  return { pid: m[1]!, id: Number(m[2]), tab };
}

export const reviewHash = (pid: string, id: number, tab: Tab | null) => `#/p/${pid}/r/${id}${tab ? `/${tab}` : ""}`;

/** Tab opened by the address without a suffix. */
export const defaultTab = (hasManifest: boolean): Tab => (hasManifest ? "overview" : "code");
