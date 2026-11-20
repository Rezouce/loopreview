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
      const added = block.filter((x) => x.t === "+");
      if (added.length) {
        for (const x of added) if (!inRange(x.n!) && !isStructureLine(x.text)) return false;
        lastNew = added.at(-1)!.n!;
      } else if (!ranges.some((r) => lastNew >= r.start && lastNew + 1 <= r.end)) return false;
    }
  }
  return changes > 0;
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
  for (const s of symbols) {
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
