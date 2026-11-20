import { componentOf } from "./manifest.ts";
import type { CodeGroup, FileDiff, Manifest, SymbolPosition } from "./model.ts";

/**
 * Regroupement du diff par composant pour l'onglet Code (mode « Par composant »). Module pur :
 * l'interface ne fait qu'afficher le résultat, exposé dans `ReviewView`.
 *
 * Règles :
 * - un fichier va dans le premier composant dont un motif couvre son chemin (ou, pour un renommage,
 *   son ancien chemin) ; sinon dans « Hors composants » (groupe `id: null`, en dernier) ;
 * - un fichier de test (cité par un test déclaré, sans symbole déclaré lui-même) dont toutes les
 *   lignes modifiées sont dans des tests déclarés est masqué : on le lit depuis ses symboles ;
 * - un fichier de test dont une ligne modifiée n'est couverte par aucun test déclaré va dans
 *   « Hors composants », même si un motif le couvre : c'est un test non rattaché.
 */

export interface CodeGrouping {
  /** Composants dans l'ordre du manifeste (seulement ceux qui ont des fichiers), puis « Hors composants ». */
  groups: CodeGroup[];
  /** Fichiers de test entièrement couverts par des tests déclarés, absents de `groups`. */
  hiddenTests: string[];
}

interface Range {
  start: number;
  end: number;
}

/**
 * Lignes de structure d'un fichier de test, hors de tout test : imports, ouverture d'un groupe
 * (`describe(`…), ponctuation fermante. Sans cette tolérance, un nouveau fichier de test (ses imports
 * sont hors des tests déclarés) ne serait jamais masqué. Le code de préparation (`beforeEach`,
 * helpers, fixtures) n'en fait pas partie : il reste visible dans « Hors composants ».
 */
const STRUCTURE = [
  /^\s*$/,
  /^\s*(import|export)\s.*\bfrom\s+["'][^"']+["'];?\s*$/,
  /^\s*import\s+["'][^"']+["'];?\s*$/,
  /^\s*(const|let|var)\s+[\w${}\s,:]+=\s*require\(["'][^"']+["']\);?\s*$/,
  /^\s*(from\s+[\w.]+\s+)?import\s+[\w.*,\s()]+$/,
  /^\s*use\s+[\w\\:]+(\s+as\s+\w+)?;\s*$/,
  /^\s*(describe|context|suite)(\.\w+)?\(\s*["'`].*["'`],\s*(async\s*)?(\(\)\s*=>|function\s*\(\))\s*\{\s*$/,
  /^\s*[}\])]+[\s;,)]*$/,
];
export const isStructureLine = (text: string) => STRUCTURE.some((re) => re.test(text));

/** Imports sur plusieurs lignes : `import {` … `} from "x";` (JS/TS) et `from x import (` … `)` (Python). */
const MULTI_IMPORTS: [RegExp, RegExp][] = [
  [/^\s*(import|export)\s+(type\s+)?\{[^}]*$/, /^\s*\}\s*from\s+["'][^"']+["'];?\s*$/],
  [/^\s*from\s+[\w.]+\s+import\s*\(\s*$/, /^\s*\)\s*$/],
];

/**
 * Pour une suite de lignes consécutives (dans l'ordre du fichier), lesquelles sont de la structure :
 * lignes reconnues une à une, plus tout le corps d'un import sur plusieurs lignes.
 */
export function structureMask(lines: string[]): boolean[] {
  const mask = lines.map(isStructureLine);
  for (let i = 0; i < lines.length; i++) {
    const pair = MULTI_IMPORTS.find(([open]) => open.test(lines[i]!));
    if (!pair) continue;
    const end = lines.findIndex((l, j) => j > i && j <= i + 200 && pair[1].test(l));
    if (end < 0) continue;
    for (let j = i; j <= end; j++) mask[j] = true;
    i = end;
  }
  return mask;
}

/**
 * Toutes les modifications du fichier tombent-elles dans les plages données (côté nouveau) ?
 * Un bloc qui ajoute des lignes est couvert si chacune de ses lignes ajoutées est dans une plage
 * ou est une ligne de structure (`isStructureLine`).
 * Un bloc qui ne fait que supprimer est couvert si les lignes de part et d'autre de la
 * suppression sont dans la même plage. Un fichier sans ligne modifiée n'est pas « couvert ».
 */
export function changesCovered(f: FileDiff, ranges: Range[]): boolean {
  if (f.binary || !f.hunks.length) return false;
  const inRange = (n: number) => ranges.some((r) => n >= r.start && n <= r.end);
  // Lignes de structure, imports sur plusieurs lignes compris, côté ajouté et côté supprimé.
  // Le masque se calcule hunk par hunk, sur la suite de lignes d'un côté (contexte compris) : un
  // import ouvert dans un hunk ne se ferme pas sur une parenthèse d'un autre hunk, et un nom ajouté
  // à un import existant (ouverture et fermeture en contexte) est bien reconnu.
  const structAdded = new Set<number>();
  const structRemoved = new Set<number>();
  for (const h of f.hunks) {
    const side = (t: "+" | "-", set: Set<number>) => {
      const seq = h.lines.filter((l) => l.t === " " || l.t === t);
      structureMask(seq.map((l) => l.text)).forEach((s, i) => {
        const l = seq[i]!;
        if (s && l.t === t) set.add(t === "+" ? l.n! : l.o!);
      });
    };
    side("+", structAdded);
    side("-", structRemoved);
  }
  let changes = 0;
  for (const h of f.hunks) {
    // Dernière ligne côté nouveau vue avant la position courante (0 : début du fichier).
    let lastNew = h.newCount === 0 ? h.newStart : h.newStart - 1;
    let k = 0;
    while (k < h.lines.length) {
      const l = h.lines[k]!;
      if (l.t === " ") {
        lastNew = l.n ?? lastNew;
        k++;
        continue;
      }
      // Bloc de lignes modifiées consécutives.
      const block: typeof h.lines = [];
      while (k < h.lines.length && h.lines[k]!.t !== " ") block.push(h.lines[k++]!);
      changes++;
      const plus = block.filter((x) => x.t === "+");
      for (const x of plus) if (!inRange(x.n!) && !structAdded.has(x.n!)) return false;
      // Du code supprimé (pas seulement de la structure) doit l'être dans un test déclaré : une ligne
      // ajoutée du bloc dans un test, ou une suppression entourée par le même test. Sinon, déplacer
      // un helper en ajoutant un import masquerait la suppression du helper.
      // Sans test autour de la suppression, chaque ligne de code supprimée doit avoir en face une
      // ligne ajoutée dans un test (remplacement) : un seul test renommé ne couvre pas un
      // `beforeEach` supprimé juste au-dessus.
      const removedCode = block.filter((x) => x.t === "-" && !structRemoved.has(x.o!)).length;
      const replacedInTests = plus.filter((x) => inRange(x.n!)).length;
      if (removedCode > replacedInTests && !ranges.some((r) => lastNew >= r.start && lastNew + 1 <= r.end)) return false;
      if (plus.length) lastNew = plus.at(-1)!.n!;
    }
  }
  return changes > 0;
}

/** La plage du symbole recoupe-t-elle une partie affichée du diff (hunks, contexte compris) ? */
function pillVisible(f: FileDiff | undefined, s: Range): boolean {
  if (!f || f.status === "deleted" || f.binary) return false;
  return f.hunks.some((h) => h.newCount > 0 && h.newStart <= s.end && h.newStart + h.newCount - 1 >= s.start);
}

/**
 * Regroupe les fichiers du diff selon les composants du manifeste. `symbols` : positions courantes
 * des symboles et de leurs tests (`ManifestView.symbols`). Null sans manifeste ou sans composant :
 * l'onglet Code n'a alors que l'affichage par fichier.
 */
export function groupFiles(m: Manifest | null | undefined, symbols: SymbolPosition[], files: FileDiff[]): CodeGrouping | null {
  const components = m?.components ?? [];
  if (!components.length) return null;
  const testRanges = new Map<string, Range[]>();
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const s of symbols) {
    // Seuls comptent les tests d'un symbole dont la pastille peut s'afficher (sa plage touche une
    // partie affichée du diff) : sinon le fichier de test serait masqué sans aucun moyen d'y accéder.
    if (!pillVisible(byPath.get(s.path), s)) continue;
    for (const t of s.tests) {
      const list = testRanges.get(t.path) ?? [];
      list.push({ start: t.start, end: t.end });
      testRanges.set(t.path, list);
    }
  }
  // Un fichier qui porte un symbole déclaré se lit comme du code, même si des tests y vivent aussi.
  const symbolFiles = new Set(symbols.map((s) => s.path));

  const byComponent = new Map<string, string[]>();
  const outside: string[] = [];
  const hiddenTests: string[] = [];
  for (const f of files) {
    const ranges = testRanges.get(f.path);
    if (ranges && !symbolFiles.has(f.path)) {
      const hideable = f.status === "added" || f.status === "modified";
      if (hideable && changesCovered(f, ranges)) hiddenTests.push(f.path);
      else outside.push(f.path);
      continue;
    }
    const id = componentOf(components, f.path) ?? (f.oldPath !== f.path ? componentOf(components, f.oldPath) : null);
    if (id === null) outside.push(f.path);
    else byComponent.set(id, [...(byComponent.get(id) ?? []), f.path]);
  }

  const groups: CodeGroup[] = components.filter((c) => byComponent.has(c.id)).map((c) => ({ id: c.id, files: byComponent.get(c.id)! }));
  if (outside.length) groups.push({ id: null, files: outside });
  return { groups, hiddenTests };
}
