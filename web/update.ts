import type { UpdateStatus } from "./api.ts";
import { esc } from "./util.ts";

/*
 * "New version" banner on the project list. Discreet, can be closed for the session: it comes
 * back for a version newer than the one that was hidden.
 */

const KEY = "lr-update-dismissed";

/** Version hidden during this session (null if none, or storage unavailable). */
export function dismissedVersion(storage: Pick<Storage, "getItem"> | null = session()): string | null {
  try {
    return storage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export function dismissVersion(version: string, storage: Pick<Storage, "setItem"> | null = session()): void {
  try {
    storage?.setItem(KEY, version);
  } catch {}
}

function session(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function updateBannerHTML(u: UpdateStatus | null, dismissed: string | null): string {
  if (!u?.available || !u.latest || u.latest === dismissed) return "";
  return `<div class="banner upd" style="--kc:var(--info)" role="status"><b>LoopReview ${esc(u.latest)} available</b>
    <span>You have version ${esc(u.current)}. Update with <code class="mono">lr self-update</code>, then restart <code class="mono">lr serve</code>.</span>
    <span class="sp"></span><button class="x" data-upd-x="${esc(u.latest)}" title="Hide until the next session" aria-label="Hide the update notice">✕</button></div>`;
}
