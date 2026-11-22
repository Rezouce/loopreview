export type Tab = "overview" | "architecture" | "code" | "activity";
export const TABS: Tab[] = ["overview", "architecture", "code", "activity"];

export interface ReviewRoute {
  pid: string;
  id: number;
  tab: Tab | null;
}

export function parseReviewHash(hash: string): ReviewRoute | null {
  const m = /^#\/p\/([0-9a-f]+)\/r\/(\d+)(?:\/([a-z]+))?\/?$/.exec(hash);
  if (!m) return null;
  const suffix = m[3];
  const tab = suffix === undefined ? null : suffix === "files" ? "code" : (TABS as string[]).includes(suffix) ? (suffix as Tab) : undefined;
  if (tab === undefined) return null;
  return { pid: m[1]!, id: Number(m[2]), tab };
}

export const reviewHash = (pid: string, id: number, tab: Tab | null) => `#/p/${pid}/r/${id}${tab ? `/${tab}` : ""}`;

export const defaultTab = (hasManifest: boolean): Tab => (hasManifest ? "overview" : "code");
