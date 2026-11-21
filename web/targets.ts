import type { Manifest, ManifestView, ReviewView, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { targetSection } from "../src/core/manifest.ts";
import { ICON_C } from "./ui.ts";
import { esc } from "./util.ts";

/**
 * Fils ciblés (sur un bloc du manifeste) : identité d'une cible, onglet où elle s'affiche,
 * bouton « Commenter ». Le rendu des fils lui-même est celui des fils de code (threads.ts).
 */

export const targetKey = (t: ThreadTarget): string => {
  switch (t.type) {
    case "summary":
      return "summary";
    case "attention":
      return `attention:${t.index}`;
    case "node":
      return `node:${t.diagram}/${t.id}`;
    default:
      return `${t.type}:${t.id}`;
  }
};

export const sameTarget = (a: ThreadTarget, b: ThreadTarget) => targetKey(a) === targetKey(b);

/** Onglet où s'affiche le bloc d'une cible. */
export const targetTab = (t: ThreadTarget): "overview" | "architecture" => (targetSection(t) === "Architecture" ? "architecture" : "overview");

/** Libellé court d'une cible, pour l'en-tête d'un fil (le bloc est juste au-dessus). */
export function targetShort(t: ThreadTarget, m: Manifest | null | undefined): string {
  switch (t.type) {
    case "summary":
      return "Résumé";
    case "attention":
      return `Point d'attention ${t.index + 1}`;
    case "media":
      return `Média « ${m?.media?.find((x) => x.id === t.id)?.title ?? t.id} »`;
    case "component":
      return `Composant « ${m?.components?.find((x) => x.id === t.id)?.name ?? t.id} »`;
    case "node": {
      const n = m?.diagrams?.find((d) => d.id === t.diagram)?.nodes.find((x) => x.id === t.id);
      return `Nœud « ${n?.label ?? t.id} »`;
    }
  }
}

/** Ordre d'affichage des cibles : celui des blocs dans le manifeste. */
export function targetOrder(t: ThreadTarget, m: Manifest | null | undefined): number {
  const idx = (i: number | undefined) => (i === undefined || i < 0 ? 999 : i);
  switch (t.type) {
    case "summary":
      return 0;
    case "attention":
      return 1000 + t.index;
    case "media":
      return 2000 + idx(m?.media?.findIndex((x) => x.id === t.id));
    case "component":
      return 3000 + idx(m?.components?.findIndex((x) => x.id === t.id));
    case "node": {
      const d = m?.diagrams?.findIndex((x) => x.id === t.diagram) ?? -1;
      const n = d >= 0 ? m!.diagrams![d]!.nodes.findIndex((x) => x.id === t.id) : -1;
      return 4000 + idx(d) * 1000 + idx(n);
    }
  }
}

export const threadsOn = (threads: ThreadView[], target: ThreadTarget) =>
  threads.filter((t) => t.target && sameTarget(t.target, target));

/** Fils non résolus (brouillons compris) sur une cible : base des badges et des compteurs. */
export const unresolvedOn = (threads: ThreadView[], target: ThreadTarget) => threadsOn(threads, target).filter((t) => t.status !== "resolved").length;

/** Bouton « Commenter » d'un bloc : la cible voyage en JSON dans data-target. */
export const commentBtn = (target: ThreadTarget, label = "Commenter") =>
  `<button class="btn sm cbtn" data-act="t-comment" data-target="${esc(JSON.stringify(target))}">${ICON_C} ${esc(label)}</button>`;

/** Ce dont les écrans Vue d'ensemble et Architecture ont besoin, fourni par la page de la revue. */
export interface BlockCtx {
  view: ReviewView;
  manifest: ManifestView;
  /** Fils d'une cible et, le cas échéant, le formulaire en cours sur elle. */
  block(target: ThreadTarget): string;
  /** Fils ciblés dont la cible a disparu du manifeste courant, pour un onglet. */
  missing(tab: "overview" | "architecture"): string;
  mediaUrl(mediaId: string): string;
}

/** Écran sans manifeste : comment en produire un. */
export function noManifestHTML(reviewId: number, what: string) {
  return `<div class="empty"><h3>Pas encore de manifeste</h3>
    <p>${esc(what)} vient du manifeste que l'owner publie avec <code class="mono">lr publish</code> (revue #${reviewId}) :
    résumé, captures avant/après, points d'attention, composants et schémas.</p>
    <p>Le format et un exemple complet sont dans le skill <code class="mono">loopreview-owner</code> (<code class="mono">lr install-skills</code>). En attendant, le code se lit dans l'onglet
    <button class="lnk" data-act="tab" data-tab="code">Code</button>.</p></div>`;
}
