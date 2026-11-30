export type Tab = "summary" | "architecture" | "code" | "history";
const TABS: Tab[] = ["summary", "architecture", "code", "history"];

/** Tab names of earlier versions, still accepted in links and redirected to the tab that replaced them. */
const LEGACY_TABS: Record<string, Tab> = { overview: "summary", activity: "history", files: "code" };

export interface ReviewRoute {
  pid: string;
  id: number;
  tab: Tab | null;
  /**
   * The component zoomed into (ADR 0031): expanded in the Summary, or, in the Code tab, the one the file was opened
   * from, so that the breadcrumb leads back to it.
   */
  component?: string;
  /**
   * In the Code tab, the file opened from a component's "diff →", or, with no component, the file a jump inside the
   * diff went to (ADR 0034).
   */
  file?: string;
  /** In the Code tab, the line of `file` a jump went to (ADR 0034). */
  line?: number;
  /** In the Code tab, the thread a jump went to (ADR 0034). */
  thread?: number;
}

/** Where a route goes past its tab: the component, the file opened from it, the place a jump in the code went to. */
export type RouteZoom = Pick<ReviewRoute, "component" | "file" | "line" | "thread">;

/** Where a jump inside the Code tab went: a file (at a line), or a thread. Each jump is an entry of the history. */
export type CodeJump = { file: string; line?: number } | { thread: number };

const decode = (s: string | undefined) => {
  if (s === undefined) return undefined;
  try {
    return decodeURIComponent(s) || undefined;
  } catch {
    return undefined;
  }
};

export function parseReviewHash(hash: string): ReviewRoute | null {
  const m = /^#\/p\/([0-9a-f]+)\/r\/(\d+)(?:\/([a-z]+))?(?:\/c\/([^/]+))?(?:\/f\/([^/]+))?(?:\/l\/(\d+))?(?:\/t\/(\d+))?\/?$/.exec(hash);
  if (!m) return null;
  const suffix = m[3];
  const tab = suffix === undefined ? null : (TABS as string[]).includes(suffix) ? (suffix as Tab) : LEGACY_TABS[suffix];
  if (tab === undefined) return null;
  const out: ReviewRoute = { pid: m[1]!, id: Number(m[2]), tab };
  const component = decode(m[4]);
  const file = decode(m[5]);
  // A zoom belongs to a tab: the Summary expands a component, the Code tab opens a file from one.
  if (component !== undefined && (tab === "summary" || tab === "code")) out.component = component;
  if (file !== undefined && tab === "code") out.file = file;
  const line = Number(m[6]);
  if (out.file !== undefined && line > 0) out.line = line;
  const thread = Number(m[7]);
  if (tab === "code" && thread > 0) out.thread = thread;
  return out;
}

export function reviewHash(pid: string, id: number, tab: Tab | null, zoom: RouteZoom = {}): string {
  let h = `#/p/${pid}/r/${id}${tab ? `/${tab}` : ""}`;
  if (zoom.component && (tab === "summary" || tab === "code")) h += `/c/${encodeURIComponent(zoom.component)}`;
  if (zoom.file && tab === "code") {
    h += `/f/${encodeURIComponent(zoom.file)}`;
    if (zoom.line && zoom.line > 0) h += `/l/${zoom.line}`;
  }
  if (zoom.thread && zoom.thread > 0 && tab === "code") h += `/t/${zoom.thread}`;
  return h;
}

/**
 * The jump a Code tab address carries: a thread, a line, or a file opened outside a component's breadcrumb (a
 * breadcrumb's file alone is the breadcrumb, not a jump).
 */
export function codeJump(tab: Tab | null, zoom: RouteZoom): CodeJump | null {
  if (tab !== "code") return null;
  if (zoom.thread) return { thread: zoom.thread };
  if (zoom.file && zoom.line) return { file: zoom.file, line: zoom.line };
  if (zoom.file && !zoom.component) return { file: zoom.file };
  return null;
}

/** The hash to replace the current one with, when it uses an old tab name; null when it is already canonical. */
export function canonicalHash(hash: string): string | null {
  const r = parseReviewHash(hash);
  if (!r) return null;
  const want = reviewHash(r.pid, r.id, r.tab, r);
  return want === hash ? null : want;
}

export const DEFAULT_TAB: Tab = "summary";

/** The Architecture tab exists only for a manifest with diagrams; otherwise its components are in the Summary. */
export const shownTab = (tab: Tab, hasDiagrams: boolean): Tab => (tab === "architecture" && !hasDiagrams ? "summary" : tab);
