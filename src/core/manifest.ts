import { mapRange } from "./linemap.ts";
import type {
  FileDiff, LinePosition, Manifest, ManifestAttention, ManifestComponent, ReviewType, SymbolPosition, ThreadTarget,
} from "./model.ts";
import { ATTENTION_LEVELS, CHANGE_STATUSES, DIAGRAM_STATUSES, REVIEW_TYPES } from "./model.ts";

/**
 * Manifeste d'une revue (lr publish) : validation du format, motifs glob des composants,
 * cibles des fils hors lignes et report des lignes des symboles. Module sans accès disque :
 * l'interface peut l'importer.
 */

export const MEDIA_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm"] as const;
/** Identifiant d'un média enregistré : 12 premiers caractères du sha256, puis l'extension. */
export const MEDIA_ID = /^[0-9a-f]{12}\.(png|jpe?g|gif|webp|mp4|webm)$/;
/** Identifiants du manifeste : pas d'espace ni de « / » (séparateur de @node:<schéma>/<nœud>). */
const ID = /^[^\s/]+$/;

export const extOf = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";

/* ---------- validation ---------- */

export interface ManifestIssue {
  /** Chemin JSON de la valeur fautive (`components[2].files`), vide pour la racine. */
  path: string;
  message: string;
}

export interface ValidateEnv {
  /** Nombre de lignes d'un fichier à la tête de branche, null s'il n'y existe pas. */
  lineCount?: (path: string) => number | null;
  /** Vérifie un média (`before` / `after`) : message d'erreur, ou null s'il convient. */
  media?: (ref: string, path: string) => string | null;
  /**
   * `review` est requis à l'envoi (par défaut). Les snapshots partagés le lisent sans l'exiger :
   * un manifeste enregistré avant ce champ reste importable.
   */
  requireReview?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const at = (p: string, key: string) => (p ? `${p}.${key}` : key);
const show = (v: unknown) => (v === undefined ? "absent" : JSON.stringify(v));

class Check {
  readonly errors: ManifestIssue[] = [];

  add(path: string, message: string) {
    this.errors.push({ path, message });
  }

  keys(o: Obj, p: string, allowed: string[]) {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) this.add(at(p, k), `champ inconnu (attendu : ${allowed.join(", ")})`);
  }

  text(o: Obj, key: string, p: string, required: boolean) {
    const v = o[key];
    if (v === undefined && !required) return;
    if (typeof v !== "string" || (required && !v.trim())) this.add(at(p, key), `texte ${required ? "non vide " : ""}attendu (reçu : ${show(v)})`);
  }

  id(o: Obj, key: string, p: string) {
    const v = o[key];
    if (typeof v !== "string" || !ID.test(v)) this.add(at(p, key), `identifiant attendu, sans espace ni « / » (reçu : ${show(v)})`);
  }

  oneOf(o: Obj, key: string, p: string, values: readonly string[], required: boolean) {
    const v = o[key];
    if (v === undefined && !required) return;
    if (typeof v !== "string" || !values.includes(v)) this.add(at(p, key), `valeur attendue : ${values.join(", ")} (reçu : ${show(v)})`);
  }

  strings(o: Obj, key: string, p: string) {
    const v = o[key];
    if (v === undefined) return;
    if (!Array.isArray(v)) return this.add(at(p, key), "liste de textes attendue");
    v.forEach((x, i) => {
      if (typeof x !== "string" || !x.trim()) this.add(`${at(p, key)}[${i}]`, `texte non vide attendu (reçu : ${show(x)})`);
    });
  }

  /** Parcourt une liste d'objets ; renvoie les éléments valides en tant qu'objets, avec leur chemin. */
  list(o: Obj, key: string, p: string, required = false): [Obj, string][] {
    const v = o[key];
    if (v === undefined && !required) return [];
    if (!Array.isArray(v)) {
      this.add(at(p, key), "liste attendue");
      return [];
    }
    const out: [Obj, string][] = [];
    v.forEach((x, i) => {
      const path = `${at(p, key)}[${i}]`;
      if (isObj(x)) out.push([x, path]);
      else this.add(path, "objet attendu");
    });
    return out;
  }

  unique(items: [Obj, string][], key: string, what: string) {
    const seen = new Set<string>();
    for (const [o, p] of items) {
      const v = o[key];
      if (typeof v !== "string") continue;
      if (seen.has(v)) this.add(at(p, key), `${what} en double : ${v}`);
      seen.add(v);
    }
  }

  /** `line` et `endLine` : entiers, dans l'ordre, dans les bornes du fichier à la tête de branche. */
  lines(o: Obj, p: string, env: ValidateEnv) {
    const line = o.line;
    const end = o.endLine ?? line;
    const intOk = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
    if (!intOk(line)) this.add(at(p, "line"), `numéro de ligne attendu, à partir de 1 (reçu : ${show(line)})`);
    if (o.endLine !== undefined && !intOk(o.endLine)) this.add(at(p, "endLine"), `numéro de ligne attendu, à partir de 1 (reçu : ${show(o.endLine)})`);
    if (!intOk(line) || !intOk(end)) return;
    if ((end as number) < (line as number)) return this.add(at(p, "endLine"), `endLine (${end}) précède line (${line})`);
    if (typeof o.path !== "string" || !env.lineCount) return;
    const count = env.lineCount(o.path);
    if (count === null) return this.add(at(p, "path"), `${o.path} n'existe pas à la tête de la branche`);
    if ((end as number) > count) this.add(at(p, o.endLine === undefined ? "line" : "endLine"), `au-delà de la fin de ${o.path} (${count} lignes)`);
  }
}

export interface ValidationResult {
  /** Le manifeste normalisé (valeurs par défaut remplies), ou null s'il y a des erreurs. */
  manifest: Manifest | null;
  errors: ManifestIssue[];
}

/** Valide le format du manifeste (pas son contenu) et liste toutes les erreurs d'un coup. */
export function validateManifest(raw: unknown, env: ValidateEnv = {}): ValidationResult {
  const c = new Check();
  if (!isObj(raw)) {
    c.add("", "le manifeste doit être un objet JSON");
    return { manifest: null, errors: c.errors };
  }
  // Chemins nettoyés avant les vérifications : git ne trouve pas « src\a.ts », et « ./a.ts#f » doit
  // être reconnu comme doublon de « a.ts#f ».
  const input = cleanInputPaths(raw);
  c.keys(input, "", ["version", "review", "summary", "attention", "media", "components", "diagrams", "symbols"]);
  if (input.version !== 1) c.add("version", `version attendue : 1 (reçu : ${show(input.version)})`);
  c.oneOf(input, "review", "", REVIEW_TYPES, env.requireReview !== false);
  // Revue d'architecture : le code n'est pas prêt, ses symboles n'ont pas encore de lignes à relire.
  if (input.review === "architecture" && input.symbols !== undefined) {
    c.add("symbols", "interdit dans une revue d'architecture : publiez les symboles avec la revue du code (review: \"code\")");
  }
  c.text(input, "summary", "", false);

  for (const [a, p] of c.list(input, "attention", "")) {
    c.keys(a, p, ["level", "text", "refs"]);
    c.oneOf(a, "level", p, ATTENTION_LEVELS, true);
    c.text(a, "text", p, true);
    c.strings(a, "refs", p);
  }

  const media = c.list(input, "media", "");
  c.unique(media, "id", "identifiant");
  for (const [m, p] of media) {
    c.keys(m, p, ["id", "title", "caption", "before", "after"]);
    c.id(m, "id", p);
    c.text(m, "title", p, true);
    c.text(m, "caption", p, false);
    if (m.before === undefined && m.after === undefined) c.add(p, "before ou after est requis");
    for (const side of ["before", "after"] as const) {
      const v = m[side];
      if (v === undefined) continue;
      if (typeof v !== "string" || !v.trim()) {
        c.add(at(p, side), `chemin attendu (reçu : ${show(v)})`);
        continue;
      }
      if (!(MEDIA_EXTENSIONS as readonly string[]).includes(extOf(v))) {
        c.add(at(p, side), `type non accepté : ${v} (attendu : ${MEDIA_EXTENSIONS.join(", ")})`);
        continue;
      }
      const err = env.media?.(v, at(p, side));
      if (err) c.add(at(p, side), err);
    }
  }

  const components = c.list(input, "components", "");
  c.unique(components, "id", "identifiant");
  for (const [o, p] of components) {
    c.keys(o, p, ["id", "name", "status", "description", "files", "dependsOn"]);
    c.id(o, "id", p);
    c.text(o, "name", p, true);
    c.oneOf(o, "status", p, CHANGE_STATUSES, true);
    c.text(o, "description", p, false);
    c.strings(o, "files", p);
    c.strings(o, "dependsOn", p);
  }
  const componentIds = new Set(components.map(([o]) => o.id).filter((x): x is string => typeof x === "string"));

  const diagrams = c.list(input, "diagrams", "");
  c.unique(diagrams, "id", "identifiant");
  for (const [d, p] of diagrams) {
    c.keys(d, p, ["id", "title", "description", "nodes", "edges"]);
    c.id(d, "id", p);
    c.text(d, "title", p, true);
    c.text(d, "description", p, false);
    const nodes = c.list(d, "nodes", p, true);
    c.unique(nodes, "id", "identifiant de nœud");
    for (const [n, np] of nodes) {
      c.keys(n, np, ["id", "label", "status", "component", "note"]);
      c.id(n, "id", np);
      c.text(n, "label", np, false);
      c.oneOf(n, "status", np, DIAGRAM_STATUSES, true);
      c.text(n, "note", np, false);
      if (n.component !== undefined && !componentIds.has(n.component as string)) {
        c.add(at(np, "component"), `composant inconnu : ${show(n.component)}`);
      }
    }
    const nodeIds = new Set(nodes.map(([n]) => n.id));
    for (const [e, ep] of c.list(d, "edges", p)) {
      c.keys(e, ep, ["from", "to", "label", "status"]);
      for (const end of ["from", "to"] as const) {
        if (!nodeIds.has(e[end])) c.add(at(ep, end), `nœud inconnu dans ce schéma : ${show(e[end])}`);
      }
      c.text(e, "label", ep, false);
      c.oneOf(e, "status", ep, DIAGRAM_STATUSES, false);
    }
  }

  const symbols = c.list(input, "symbols", "");
  const seen = new Set<string>();
  for (const [s, p] of symbols) {
    c.keys(s, p, ["path", "name", "line", "endLine", "summary", "tests"]);
    c.text(s, "path", p, true);
    c.text(s, "name", p, true);
    c.text(s, "summary", p, false);
    c.lines(s, p, env);
    const key = `${s.path}#${s.name}`;
    if (seen.has(key)) c.add(at(p, "name"), `symbole en double : ${key}`);
    seen.add(key);
    for (const [t, tp] of c.list(s, "tests", p)) {
      c.keys(t, tp, ["path", "name", "line", "endLine", "explanation"]);
      c.text(t, "path", tp, true);
      c.text(t, "name", tp, true);
      c.text(t, "explanation", tp, false);
      c.lines(t, tp, env);
    }
  }

  if (c.errors.length) return { manifest: null, errors: c.errors };
  return { manifest: normalize(input as unknown as Manifest), errors: [] };
}

/** Remplit les valeurs par défaut : `endLine` = `line`, `tests` = [], `edges[].status` = "unchanged". */
function normalize(input: Manifest): Manifest {
  const m = structuredClone(input);
  for (const d of m.diagrams ?? []) for (const e of d.edges ?? []) e.status ??= "unchanged";
  for (const s of m.symbols ?? []) {
    s.endLine ??= s.line;
    s.tests ??= [];
    for (const t of s.tests) t.endLine ??= t.line;
  }
  return m;
}

/** Copie de l'entrée brute avec les chemins nettoyés, sans présumer de sa forme (elle n'est pas encore validée). */
function cleanInputPaths(input: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(input);
  const fix = (o: unknown) => {
    if (isObj(o) && typeof o.path === "string") o.path = cleanPath(o.path);
  };
  if (Array.isArray(out.symbols)) {
    for (const s of out.symbols) {
      fix(s);
      if (isObj(s) && Array.isArray(s.tests)) s.tests.forEach(fix);
    }
  }
  if (Array.isArray(out.attention)) {
    for (const a of out.attention) if (isObj(a) && Array.isArray(a.refs)) a.refs = a.refs.map((r) => (typeof r === "string" ? cleanPath(r) : r));
  }
  return out;
}

/** Chemin tel que git l'écrit dans un diff (« ./a\b » devient « a/b ») : sinon le report des lignes et les liens ne le retrouvent pas. */
function cleanPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

/** Type de revue d'un manifeste : un manifeste enregistré avant le champ `review` vaut `code`. */
export const reviewTypeOf = (m: Manifest | null | undefined): ReviewType => m?.review ?? "code";

export const formatIssues = (errors: ManifestIssue[]) => errors.map((e) => `  - ${e.path || "(racine)"} : ${e.message}`).join("\n");

/* ---------- motifs glob ---------- */

const globCache = new Map<string, RegExp>();

/**
 * Motif glob vers expression régulière : `*` et `?` restent dans un segment, `**` traverse les
 * dossiers (`a/**\/b` couvre aussi `a/b`). Un motif terminé par « / » vise tout le dossier.
 */
export function globToRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  let p = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  if (p.endsWith("/")) p += "**";
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]!;
    if (ch === "*" && p[i + 1] === "*") {
      i++;
      if (p[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const rx = new RegExp(`^${re}$`);
  globCache.set(pattern, rx);
  return rx;
}

export const matchGlob = (pattern: string, path: string) => globToRegExp(pattern).test(path);

/** Le composant d'un fichier : le premier dont un motif correspond. */
export function componentOf(components: ManifestComponent[] | undefined, path: string): string | null {
  for (const c of components ?? []) if ((c.files ?? []).some((f) => matchGlob(f, path))) return c.id;
  return null;
}

/** Composants touchés par une liste de fichiers modifiés, dans l'ordre du manifeste. */
export function componentsTouched(components: ManifestComponent[] | undefined, paths: string[]): string[] {
  const hit = new Set(paths.map((p) => componentOf(components, p)).filter((x): x is string => !!x));
  return (components ?? []).map((c) => c.id).filter((id) => hit.has(id));
}

/* ---------- cibles des fils hors lignes ---------- */

/** Vérifie la forme d'une cible reçue (API, CLI) et n'en garde que les champs utiles. */
export function toTarget(v: unknown): ThreadTarget | null {
  if (!isObj(v)) return null;
  const s = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
  switch (v.type) {
    case "summary":
      return { type: "summary" };
    case "attention":
      return Number.isInteger(v.index) && (v.index as number) >= 0 ? { type: "attention", index: v.index as number } : null;
    case "media":
    case "component":
      return s(v.id) ? { type: v.type, id: s(v.id)! } : null;
    case "node":
      return s(v.diagram) && s(v.id) ? { type: "node", diagram: s(v.diagram)!, id: s(v.id)! } : null;
    default:
      return null;
  }
}

/** Lit une cible écrite pour la CLI : @summary, @attention:<i>, @media:<id>, @component:<id>, @node:<schéma>/<nœud>. */
export function parseTarget(s: string): ThreadTarget | null {
  const m = /^@(summary|attention|media|component|node)(?::(.+))?$/.exec(s.trim());
  if (!m) return null;
  const [, type, arg] = m;
  if (type === "summary") return arg === undefined ? { type: "summary" } : null;
  if (arg === undefined) return null;
  if (type === "attention") return /^\d+$/.test(arg) ? { type: "attention", index: Number(arg) } : null;
  if (type === "node") {
    const i = arg.indexOf("/");
    return i > 0 && i < arg.length - 1 ? { type: "node", diagram: arg.slice(0, i), id: arg.slice(i + 1) } : null;
  }
  return toTarget({ type, id: arg });
}

export function formatTarget(t: ThreadTarget): string {
  switch (t.type) {
    case "summary":
      return "@summary";
    case "attention":
      return `@attention:${t.index}`;
    case "node":
      return `@node:${t.diagram}/${t.id}`;
    default:
      return `@${t.type}:${t.id}`;
  }
}

function resolveTarget(m: Manifest | null | undefined, t: ThreadTarget) {
  if (!m) return null;
  switch (t.type) {
    case "summary":
      return m.summary?.trim() ? { summary: m.summary } : null;
    case "attention": {
      const a = m.attention?.[t.index];
      return a && (t.text === undefined || a.text === t.text) ? a : null;
    }
    case "media":
      return m.media?.find((x) => x.id === t.id) ?? null;
    case "component":
      return m.components?.find((x) => x.id === t.id) ?? null;
    case "node": {
      const d = m.diagrams?.find((x) => x.id === t.diagram);
      const n = d?.nodes.find((x) => x.id === t.id);
      return d && n ? { diagram: d, node: n } : null;
    }
  }
}

export const targetExists = (m: Manifest | null | undefined, t: ThreadTarget) => resolveTarget(m, t) !== null;

/** Section du message Markdown où ranger un fil ciblé. */
export const targetSection = (t: ThreadTarget): "Vue d'ensemble" | "Architecture" =>
  t.type === "component" || t.type === "node" ? "Architecture" : "Vue d'ensemble";

export const ATTENTION_LABEL = { risk: "risqué", unsure: "incertain", breaking: "rupture" } as const;
const clip = (s: string, n = 80) => {
  const line = s.split("\n")[0]!.trim();
  return line.length > n ? line.slice(0, n - 1) + "…" : line;
};

/** Titre lisible d'une cible, d'après le manifeste courant. */
export function targetLabel(t: ThreadTarget, m: Manifest | null | undefined): string {
  const absent = " (absent du manifeste courant)";
  switch (t.type) {
    case "summary":
      return "Résumé" + (targetExists(m, t) ? "" : absent);
    case "attention": {
      const a = resolveTarget(m, t) as ManifestAttention | null;
      if (a) return `Point d'attention ${t.index} (${ATTENTION_LABEL[a.level]}) : ${clip(a.text)}`;
      return `Point d'attention ${t.index}${t.text !== undefined ? ` : ${clip(t.text)}` : ""}${absent}`;
    }
    case "media": {
      const x = m?.media?.find((y) => y.id === t.id);
      return x ? `Média « ${x.title} »` : `Média ${t.id}${absent}`;
    }
    case "component": {
      const x = m?.components?.find((y) => y.id === t.id);
      return x ? `Composant « ${x.name} »` : `Composant ${t.id}${absent}`;
    }
    case "node": {
      const d = m?.diagrams?.find((y) => y.id === t.diagram);
      const n = d?.nodes.find((y) => y.id === t.id);
      return d && n ? `Schéma « ${d.title} », nœud « ${n.label ?? n.id} »` : `Nœud ${t.diagram}/${t.id}${absent}`;
    }
  }
}

/* ---------- report des lignes ---------- */

/**
 * Positions courantes des symboles et de leurs tests. `changes` : diff -U0 entre la tête de la
 * révision décrite et la tête courante, indexé par ancien chemin (vide si rien n'a bougé).
 */
export function mapSymbols(m: Manifest, changes: Map<string, FileDiff>): SymbolPosition[] {
  const place = (path: string, line: number, endLine: number): LinePosition => {
    const change = changes.get(path);
    if (!change) return { path, start: line, end: endLine, outdated: false };
    const r = mapRange(change.hunks, line, endLine);
    // Un fichier supprimé depuis garde son chemin ; toutes ses lignes sont alors « modifiées ».
    return { path: change.status === "deleted" ? path : change.path, start: r.start, end: r.end, outdated: r.outdated };
  };
  return (m.symbols ?? []).map((s) => ({
    ...place(s.path, s.line, s.endLine),
    tests: s.tests.map((t) => place(t.path, t.line, t.endLine)),
  }));
}
