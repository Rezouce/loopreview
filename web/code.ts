import type { CodeGroup, LinePosition, ManifestView, ReviewView, ThreadView } from "../src/core/model.ts";
import { plural } from "./util.ts";

/**
 * Onglet Code : affichage par composant ou par fichier, pastilles des symboles et tests déclarés.
 * Fonctions pures ; le rendu et l'état sont dans review.ts.
 */

export type CodeMode = "components" | "files";
export const CODE_MODE_KEY = "loopreview.codeMode";

/** Choix enregistré dans le navigateur (null s'il n'y en a pas ou si le stockage est inaccessible). */
export function readCodeMode(storage: () => Storage | undefined = () => globalThis.localStorage): CodeMode | null {
  try {
    const v = storage()?.getItem(CODE_MODE_KEY);
    return v === "components" || v === "files" ? v : null;
  } catch {
    return null;
  }
}

export function saveCodeMode(mode: CodeMode, storage: () => Storage | undefined = () => globalThis.localStorage) {
  try {
    storage()?.setItem(CODE_MODE_KEY, mode);
  } catch {
    /* navigation privée ou stockage bloqué : le choix vaut pour la page */
  }
}

/** Mode affiché : par composant par défaut quand le manifeste a des composants, sinon par fichier. */
export const effectiveMode = (stored: CodeMode | null, groups: CodeGroup[] | null): CodeMode => (groups ? (stored ?? "components") : "files");

/** Une section de l'onglet Code : `id` undefined pour l'affichage par fichier (pas d'en-tête). */
export interface CodeSection {
  id: string | null | undefined;
  paths: string[];
}

/**
 * Sections affichées, dans l'ordre. `paths` : chemins retenus par les filtres (texte, « Depuis ma
 * revue »), dans l'ordre du diff. Par composant, les tests masqués n'apparaissent pas et les groupes
 * vides après filtrage disparaissent.
 */
export function codeSections(view: Pick<ReviewView, "codeGroups">, mode: CodeMode, paths: string[]): CodeSection[] {
  if (mode === "files" || !view.codeGroups) return [{ id: undefined, paths }];
  const keep = new Set(paths);
  return view.codeGroups.map((g) => ({ id: g.id, paths: g.files.filter((p) => keep.has(p)) })).filter((s) => s.paths.length);
}

type Grouping = Pick<ReviewView, "codeGroups" | "hiddenTests">;

/**
 * En « Depuis ma revue », un test masqué modifié depuis la revue redevient visible, dans « Hors
 * composants » : sinon sa correction passerait inaperçue quand le fichier de son symbole n'a pas
 * bougé (le filtre retire alors le symbole et sa pastille). `fresh` : null hors de ce mode.
 */
export function withFreshTests(view: Grouping, fresh: Set<string> | null): Grouping {
  const back = fresh && view.codeGroups ? view.hiddenTests.filter((p) => fresh.has(p)) : [];
  if (!back.length) return view;
  const groups = view.codeGroups!.map((g) => ({ ...g, files: [...g.files] }));
  let outside = groups.find((g) => g.id === null);
  if (!outside) groups.push((outside = { id: null, files: [] }));
  outside.files.push(...back);
  return { codeGroups: groups, hiddenTests: view.hiddenTests.filter((p) => !back.includes(p)) };
}

/** Le fichier est-il affiché dans ce mode (hors filtres) ? */
export const fileShownIn = (view: Pick<ReviewView, "codeGroups" | "hiddenTests">, mode: CodeMode, path: string) =>
  mode === "files" || !view.codeGroups || !view.hiddenTests.includes(path);

/** Fichiers rangés dans un composant : ceux de son groupe. */
export const groupPaths = (groups: CodeGroup[] | null, id: string) => groups?.find((g) => g.id === id)?.files ?? [];

export const testsLabel = (n: number) => (n ? plural(n, "test") : "aucun test");

/** Emplacement d'un test ou d'un symbole : `chemin:début-fin`. */
export const placeOf = (p: LinePosition) => `${p.path}:${p.start}${p.end !== p.start ? `-${p.end}` : ""}`;

/**
 * Ligne (côté nouveau) qui porte la pastille d'un symbole : sa première ligne si elle est affichée,
 * sinon la première ligne affichée de sa plage, sinon null. `shown` : numéros côté nouveau des
 * lignes affichées, dans l'ordre.
 */
export function pillLine(p: LinePosition, shown: number[]): number | null {
  for (const n of shown) if (n >= p.start && n <= p.end) return n;
  return null;
}

/** Symboles déclarés dans un fichier : indices dans `manifest.symbols`. */
export const symbolsIn = (mv: ManifestView | null, path: string) =>
  (mv?.symbols ?? []).flatMap((s, k) => (s.path === path ? [k] : []));

/** Test déclaré qui contient un fil de lignes (côté nouveau, positions courantes), ou null. */
export function testOfThread(mv: ManifestView | null, t: Pick<ThreadView, "target" | "pos">): { sym: number; test: number } | null {
  if (!mv || t.target || t.pos.side !== "new") return null;
  for (let k = 0; k < mv.symbols.length; k++) {
    const tests = mv.symbols[k]!.tests;
    for (let j = 0; j < tests.length; j++) {
      const r = tests[j]!;
      if (r.path === t.pos.path && t.pos.start >= r.start && t.pos.end <= r.end) return { sym: k, test: j };
    }
  }
  return null;
}
