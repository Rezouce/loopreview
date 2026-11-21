import type { UpdateStatus } from "./api.ts";
import { esc } from "./util.ts";

/*
 * Bandeau « nouvelle version » de la liste des projets. Discret, refermable pour la session : il
 * revient pour une version plus récente que celle qu'on a masquée.
 */

const KEY = "lr-update-dismissed";

/** Version masquée pendant cette session (null si aucune, ou stockage indisponible). */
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
  return `<div class="banner upd" style="--kc:var(--info)" role="status"><b>LoopReview ${esc(u.latest)} disponible</b>
    <span>Vous avez la version ${esc(u.current)}. Mettez à jour avec <code class="mono">lr self-update</code>, puis relancez <code class="mono">lr serve</code>.</span>
    <span class="sp"></span><button class="x" data-upd-x="${esc(u.latest)}" title="Masquer jusqu'à la prochaine session" aria-label="Masquer l'annonce de mise à jour">✕</button></div>`;
}
