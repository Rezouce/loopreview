export type Tab = "summary" | "architecture" | "code" | "history";
export const TABS: Tab[] = ["summary", "architecture", "code", "history"];

/** Tab names of earlier versions, still accepted in links and redirected to the tab that replaced them. */
export const LEGACY_TABS: Record<string, Tab> = { overview: "summary", activity: "history", files: "code" };

export interface ReviewRoute {
  pid: string;
  id: number;
  tab: Tab | null;
}

export function parseReviewHash(hash: string): ReviewRoute | null {
  const m = /^#\/p\/([0-9a-f]+)\/r\/(\d+)(?:\/([a-z]+))?\/?$/.exec(hash);
  if (!m) return null;
  const suffix = m[3];
  const tab = suffix === undefined ? null : (TABS as string[]).includes(suffix) ? (suffix as Tab) : LEGACY_TABS[suffix];
  if (tab === undefined) return null;
  return { pid: m[1]!, id: Number(m[2]), tab };
}

export const reviewHash = (pid: string, id: number, tab: Tab | null) => `#/p/${pid}/r/${id}${tab ? `/${tab}` : ""}`;

/** The hash to replace the current one with, when it uses an old tab name; null when it is already canonical. */
export function canonicalHash(hash: string): string | null {
  const r = parseReviewHash(hash);
  if (!r) return null;
  const want = reviewHash(r.pid, r.id, r.tab);
  return want === hash ? null : want;
}

export const DEFAULT_TAB: Tab = "summary";

/** The Architecture tab exists only for a manifest with diagrams; otherwise its components are in the Summary. */
export const shownTab = (tab: Tab, hasDiagrams: boolean): Tab => (tab === "architecture" && !hasDiagrams ? "summary" : tab);
