import { randomBytes } from "node:crypto";
import { beforeRelaunch } from "./approval.ts";
import { MEDIA_ID, toTarget, validateManifest } from "./manifest.ts";
import type {
  Actor, Comment, CommentAction, Manifest, ManifestVersion, Participant, Review, Revision, Round, RoundScope, Side, SnippetLine, Thread,
  ThreadStatus, ThreadTarget, Uid, Verdict,
} from "./model.ts";
import { KINDS, ROUND_SCOPES, VERDICTS, type Kind } from "./model.ts";

/**
 * Partage entre machines, partie sans git : identifiants globaux, export d'une revue en snapshot
 * (ce qui part dans refs/loopreview/<uid>) et fusion d'un snapshot dans une revue locale.
 *
 * Tout ce qui est publié ne fait que s'ajouter : fusionner revient à une union par uid. Les
 * numéros locaux (#3, T5, révision 2, round 12) ne quittent jamais la machine ; les références
 * passent par les uid et, pour les révisions, par le sha de tête.
 */

export class SyncError extends Error {}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
export const UID = /^[a-z2-7]{10}$/;

/** 10 caractères base32 aléatoires (50 bits). */
export function newUid(): Uid {
  const bytes = randomBytes(10);
  let s = "";
  for (const b of bytes) s += ALPHABET[b & 31];
  return s;
}

/**
 * Complète une revue enregistrée avant le partage : uid de la revue, des fils, des commentaires,
 * des rounds et des manifestes, branches partagées. Renvoie true si quelque chose a changé.
 */
export function ensureShareFields(r: Review): boolean {
  let changed = false;
  const fill = (o: { uid?: string }) => {
    if (!o.uid) {
      o.uid = newUid();
      changed = true;
    }
  };
  fill(r);
  for (const t of r.threads ?? []) {
    fill(t);
    for (const c of t.comments) fill(c);
  }
  for (const x of r.rounds ?? []) fill(x);
  for (const m of r.manifests ?? []) fill(m);
  if (!r.shared) {
    r.shared = { head: r.head, base: r.base };
    changed = true;
  }
  return changed;
}

/* ---------- JSON stable ---------- */

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

/** JSON aux clés triées : une revue inchangée donne exactement les mêmes octets, donc le même arbre git. */
export const stableJson = (v: unknown) => JSON.stringify(sortKeys(v), null, 1) + "\n";

/** Comparaison par unités de code (jamais localeCompare : l'ordre doit être le même partout). */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/* ---------- format du snapshot ---------- */

export interface SnapshotRevision {
  head: string;
  base: string;
  at: string;
}

export interface SnapshotReview {
  uid: Uid;
  title: string;
  description: string;
  base: string;
  head: string;
  author: Actor;
  state: Review["state"];
  maxRounds: number;
  createdAt: string;
  metaAt: string;
  revisions: SnapshotRevision[];
  /** Agents de la revue (absent des snapshots écrits avant : lu comme []). Jamais leurs clés ni leurs contacts. */
  participants: Participant[];
  relaunchedAt?: string;
}

export interface SnapshotComment {
  uid: Uid;
  author: Actor;
  body: string;
  at: string;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
}

export interface SnapshotThread {
  uid: Uid;
  path: string;
  side: Side;
  start: number;
  end: number;
  /** Sha de tête de la révision d'ancrage. */
  revision: string;
  sha: string;
  snippet: SnippetLine[];
  kind: Kind;
  author: Actor;
  quote?: string;
  target?: ThreadTarget;
  createdAt: string;
  /** Commentaires publiés seulement ; le premier porte le texte du fil. */
  comments: SnapshotComment[];
}

export interface SnapshotRound {
  uid: Uid;
  author: Actor;
  role: Round["role"];
  verdict: Verdict;
  body: string;
  at: string;
  revision: string;
  threads: Uid[];
  /** [uid du fil, uid du commentaire]. */
  comments: [Uid, Uid][];
  scope?: RoundScope;
  /** Round d'un reviewer : uid de la publication relue. */
  publication?: Uid;
}

export interface SnapshotManifest {
  uid: Uid;
  revision: string;
  at: string;
  author: Actor;
  data: Manifest;
}

export interface Snapshot {
  review: SnapshotReview;
  threads: SnapshotThread[];
  rounds: SnapshotRound[];
  manifests: SnapshotManifest[];
  /** Identifiants des médias cités par les manifestes. */
  media: string[];
}

const revHead = (r: Review, n: number) => (r.revisions.find((x) => x.n === n) ?? r.revisions.at(-1)!).head;
const actor = (a: Actor): Actor => ({ name: a.name, agent: !!a.agent, ...(a.pid ? { pid: a.pid } : {}) });
const participant = (p: Participant): Participant => ({
  pid: p.pid,
  role: p.role,
  name: p.name,
  agent: true,
  joinedAt: p.joinedAt,
  ...(p.knownRelaunch ? { knownRelaunch: p.knownRelaunch } : {}),
  ...(p.stopped ? { stopped: { at: p.stopped.at, reason: p.stopped.reason } } : {}),
});
const byJoin = (a: Participant, b: Participant) => cmp(a.joinedAt, b.joinedAt) || cmp(a.pid, b.pid);

/** Premier commentaire en tête, puis les autres commentaires publiés par date (puis uid). */
function publishedOrder(t: Thread): Comment[] {
  const pub = t.comments.filter((c) => !c.draft);
  const first = t.comments[0];
  if (!first || first.draft) return pub.sort(byAt);
  return [first, ...pub.filter((c) => c !== first).sort(byAt)];
}
const byAt = (a: { at: string; uid: string }, b: { at: string; uid: string }) => cmp(a.at, b.at) || cmp(a.uid, b.uid);

/** Médias cités par une version de manifeste. */
export function manifestMedia(m: Manifest): string[] {
  const ids = new Set<string>();
  for (const x of m.media ?? []) for (const ref of [x.before, x.after]) if (ref && MEDIA_ID.test(ref)) ids.add(ref);
  return [...ids];
}

/**
 * Ce qui quitte la machine : jamais les brouillons (fils ou commentaires), ni `viewed`, ni `cursors`,
 * ni les numéros locaux. Le résultat ne dépend que du contenu partagé, pas de l'ordre local.
 */
export function exportReview(r: Review): Snapshot {
  const threads: SnapshotThread[] = r.threads
    .filter((t) => !t.draft)
    .map((t) => ({
      uid: t.uid,
      path: t.path,
      side: t.side,
      start: t.start,
      end: t.end,
      revision: revHead(r, t.revision),
      sha: t.sha,
      snippet: t.snippet.map((s) => ({ line: s.line, text: s.text })),
      kind: t.kind,
      author: actor(t.author),
      ...(t.quote !== undefined ? { quote: t.quote } : {}),
      ...(t.target ? { target: t.target } : {}),
      createdAt: t.createdAt,
      comments: publishedOrder(t).map((c) => ({
        uid: c.uid,
        author: actor(c.author),
        body: c.body,
        at: c.at,
        ...(c.action ? { action: c.action } : {}),
        ...(c.fixedIn ? { fixedIn: c.fixedIn } : {}),
        ...(c.suggestion !== undefined ? { suggestion: c.suggestion } : {}),
      })),
    }))
    .sort((a, b) => cmp(a.uid, b.uid));
  const byId = new Map(r.threads.map((t) => [t.id, t]));
  const rounds: SnapshotRound[] = r.rounds
    .map((x) => ({
      uid: x.uid,
      author: actor(x.author),
      role: x.role,
      verdict: x.verdict,
      body: x.body,
      at: x.at,
      revision: revHead(r, x.revision),
      threads: x.threadIds.map((id) => byId.get(id)).filter((t): t is Thread => !!t && !t.draft).map((t) => t.uid),
      comments: x.commentRefs.flatMap(([tid, cid]): [Uid, Uid][] => {
        const t = byId.get(tid);
        const c = t?.comments.find((y) => y.id === cid);
        return t && c && !c.draft ? [[t.uid, c.uid]] : [];
      }),
      ...(x.scope ? { scope: x.scope } : {}),
      ...(x.publication ? { publication: x.publication } : {}),
    }))
    .sort(byAt);
  const manifests: SnapshotManifest[] = r.manifests
    .map((m) => ({ uid: m.uid, revision: revHead(r, m.revision), at: m.at, author: actor(m.author), data: m.data }))
    .sort(byAt);
  const media = [...new Set(manifests.flatMap((m) => manifestMedia(m.data)))].sort(cmp);
  return {
    review: {
      uid: r.uid,
      title: r.title,
      description: r.description,
      base: r.shared?.base ?? r.base,
      head: r.shared?.head ?? r.head,
      author: actor(r.author),
      state: r.state,
      maxRounds: r.maxRounds,
      createdAt: r.createdAt,
      metaAt: r.metaAt ?? r.createdAt,
      revisions: [...r.revisions].sort((a, b) => cmp(a.at, b.at) || cmp(a.head, b.head)).map((v) => ({ head: v.head, base: v.base, at: v.at })),
      participants: (r.participants ?? []).map(participant).sort(byJoin),
      ...(r.relaunchedAt ? { relaunchedAt: r.relaunchedAt } : {}),
    },
    threads,
    rounds,
    manifests,
    media,
  };
}

/** Fichiers JSON du snapshot (les médias s'y ajoutent sous media/<id>). */
export function snapshotFiles(s: Snapshot): Map<string, string> {
  const files = new Map<string, string>();
  files.set("review.json", stableJson(s.review));
  for (const t of s.threads) files.set(`threads/${t.uid}.json`, stableJson(t));
  for (const x of s.rounds) files.set(`rounds/${x.uid}.json`, stableJson(x));
  for (const m of s.manifests) files.set(`manifests/${m.uid}.json`, stableJson(m));
  return files;
}

/** Empreinte du contenu partagé : deux revues de même empreinte ont le même snapshot. */
export const contentKey = (r: Review) => [...snapshotFiles(exportReview(r))].map(([p, c]) => `${p}\n${c}`).join("\n");

/* ---------- lecture d'un snapshot reçu ---------- */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ACTIONS: CommentAction[] = ["fixed", "dispute", "resolve", "reopen"];

class Reader {
  constructor(readonly file: string) {}
  fail(what: string): never {
    throw new SyncError(`Snapshot invalide (${this.file}) : ${what}.`);
  }
  obj(v: unknown, what: string): Obj {
    return isObj(v) ? v : this.fail(`${what} doit être un objet`);
  }
  str(o: Obj, k: string, optional = false): string {
    const v = o[k];
    if (v === undefined && optional) return undefined as unknown as string;
    return typeof v === "string" ? v : this.fail(`${k} doit être un texte`);
  }
  int(o: Obj, k: string, min = 0): number {
    const v = o[k];
    return Number.isInteger(v) && (v as number) >= min ? (v as number) : this.fail(`${k} doit être un entier`);
  }
  uid(v: unknown, what = "uid"): Uid {
    return typeof v === "string" && UID.test(v) ? v : this.fail(`${what} invalide`);
  }
  sha(o: Obj, k: string): string {
    const v = o[k];
    return typeof v === "string" && SHA.test(v) ? v : this.fail(`${k} doit être un sha`);
  }
  oneOf<T extends string>(o: Obj, k: string, list: readonly T[], optional = false): T {
    const v = o[k];
    if (v === undefined && optional) return undefined as unknown as T;
    return list.includes(v as T) ? (v as T) : this.fail(`${k} inconnu : ${JSON.stringify(v)}`);
  }
  actor(v: unknown): Actor {
    const o = this.obj(v, "author");
    const name = this.str(o, "name");
    if (!name.trim()) this.fail("nom d'auteur vide");
    return { name, agent: o.agent === true, ...(o.pid !== undefined ? { pid: this.uid(o.pid, "pid d'auteur") } : {}) };
  }
  participant(v: unknown): Participant {
    const o = this.obj(v, "participant");
    const name = this.str(o, "name");
    if (!name.trim()) this.fail("nom de participant vide");
    let stopped: Participant["stopped"];
    if (o.stopped !== undefined) {
      const s = this.obj(o.stopped, "stopped");
      stopped = { at: this.str(s, "at"), reason: this.oneOf(s, "reason", ["stopped", "unreachable", "relaunched"] as const) };
    }
    return {
      pid: this.uid(o.pid, "pid"),
      role: this.oneOf(o, "role", ["owner", "reviewer"] as const),
      name,
      agent: true,
      joinedAt: this.str(o, "joinedAt"),
      ...(o.knownRelaunch !== undefined ? { knownRelaunch: this.str(o, "knownRelaunch") } : {}),
      ...(stopped ? { stopped } : {}),
    };
  }
  arr(o: Obj, k: string): unknown[] {
    const v = o[k];
    return Array.isArray(v) ? v : this.fail(`${k} doit être une liste`);
  }
}

const opt = <K extends string, V>(k: K, v: V | undefined) => (v === undefined ? {} : ({ [k]: v } as Record<K, V>));

function readReview(raw: unknown): SnapshotReview {
  const R = new Reader("review.json");
  const o = R.obj(raw, "review.json");
  const revisions = R.arr(o, "revisions").map((x) => {
    const v = R.obj(x, "revision");
    return { head: R.sha(v, "head"), base: R.sha(v, "base"), at: R.str(v, "at") };
  });
  if (!revisions.length) R.fail("aucune révision");
  const participants = o.participants === undefined ? [] : R.arr(o, "participants").map((x) => R.participant(x));
  return {
    participants,
    ...opt("relaunchedAt", R.str(o, "relaunchedAt", true)),
    uid: R.uid(o.uid),
    title: R.str(o, "title"),
    description: R.str(o, "description"),
    base: R.str(o, "base"),
    head: R.str(o, "head"),
    author: R.actor(o.author),
    state: R.oneOf(o, "state", ["open", "closed"] as const),
    maxRounds: R.int(o, "maxRounds", 1),
    createdAt: R.str(o, "createdAt"),
    metaAt: R.str(o, "metaAt"),
    revisions,
  };
}

function readThread(file: string, raw: unknown): SnapshotThread {
  const R = new Reader(file);
  const o = R.obj(raw, "fil");
  let target: ThreadTarget | undefined;
  if (o.target !== undefined) {
    target = toTarget(o.target) ?? R.fail("cible invalide");
    const text = (o.target as Obj).text;
    if (target.type === "attention" && typeof text === "string") target.text = text;
  }
  const comments = R.arr(o, "comments").map((x) => {
    const c = R.obj(x, "commentaire");
    return {
      uid: R.uid(c.uid, "uid de commentaire"),
      author: R.actor(c.author),
      body: R.str(c, "body"),
      at: R.str(c, "at"),
      ...opt("action", R.oneOf(c, "action", ACTIONS, true)),
      ...opt("fixedIn", R.str(c, "fixedIn", true)),
      ...opt("suggestion", R.str(c, "suggestion", true)),
    };
  });
  if (!comments.length) R.fail("fil sans commentaire");
  const snippet = R.arr(o, "snippet").map((x) => {
    const s = R.obj(x, "extrait");
    return { line: R.int(s, "line"), text: R.str(s, "text") };
  });
  return {
    uid: R.uid(o.uid),
    path: R.str(o, "path"),
    side: R.oneOf(o, "side", ["new", "old"] as const),
    start: R.int(o, "start"),
    end: R.int(o, "end"),
    revision: R.sha(o, "revision"),
    sha: target ? R.str(o, "sha") : R.sha(o, "sha"),
    snippet,
    kind: R.oneOf(o, "kind", KINDS),
    author: R.actor(o.author),
    ...opt("quote", R.str(o, "quote", true)),
    ...opt("target", target),
    createdAt: R.str(o, "createdAt"),
    comments,
  };
}

function readRound(file: string, raw: unknown): SnapshotRound {
  const R = new Reader(file);
  const o = R.obj(raw, "round");
  return {
    uid: R.uid(o.uid),
    author: R.actor(o.author),
    role: R.oneOf(o, "role", ["author", "reviewer"] as const),
    verdict: R.oneOf(o, "verdict", VERDICTS),
    body: R.str(o, "body"),
    at: R.str(o, "at"),
    revision: R.sha(o, "revision"),
    threads: R.arr(o, "threads").map((x) => R.uid(x, "uid de fil")),
    comments: R.arr(o, "comments").map((x): [Uid, Uid] => {
      const pair: unknown[] = Array.isArray(x) && x.length === 2 ? x : R.fail("référence de commentaire invalide");
      return [R.uid(pair[0], "uid de fil"), R.uid(pair[1], "uid de commentaire")];
    }),
    ...opt("scope", R.oneOf(o, "scope", ROUND_SCOPES, true)),
    ...opt("publication", o.publication === undefined ? undefined : R.uid(o.publication, "uid de publication")),
  };
}

function readManifest(file: string, raw: unknown): SnapshotManifest {
  const R = new Reader(file);
  const o = R.obj(raw, "manifeste");
  const { manifest, errors } = validateManifest(o.data, {
    media: (ref) => (MEDIA_ID.test(ref) ? null : "identifiant de média attendu"),
    requireReview: false,
  });
  if (!manifest) R.fail(`manifeste refusé (${errors[0]?.path || "racine"} : ${errors[0]?.message})`);
  return { uid: R.uid(o.uid), revision: R.sha(o, "revision"), at: R.str(o, "at"), author: R.actor(o.author), data: o.data as Manifest };
}

/** Vérifie et lit les fichiers d'un snapshot (chemin → contenu JSON). Les médias sont lus à part. */
export function parseSnapshot(files: Map<string, string>, media: string[] = []): Snapshot {
  const json = (path: string) => {
    try {
      return JSON.parse(files.get(path)!);
    } catch {
      throw new SyncError(`Snapshot invalide : ${path} n'est pas du JSON.`);
    }
  };
  if (!files.has("review.json")) throw new SyncError("Snapshot invalide : review.json manquant.");
  const s: Snapshot = { review: readReview(json("review.json")), threads: [], rounds: [], manifests: [], media: [] };
  for (const path of [...files.keys()].sort(cmp)) {
    const m = /^(threads|rounds|manifests)\/([a-z2-7]{10})\.json$/.exec(path);
    if (!m) continue;
    const raw = json(path);
    if (m[1] === "threads") s.threads.push(readThread(path, raw));
    else if (m[1] === "rounds") s.rounds.push(readRound(path, raw));
    else s.manifests.push(readManifest(path, raw));
    const last = m[1] === "threads" ? s.threads.at(-1)! : m[1] === "rounds" ? s.rounds.at(-1)! : s.manifests.at(-1)!;
    if (last.uid !== m[2]) throw new SyncError(`Snapshot invalide : ${path} contient l'uid ${last.uid}.`);
  }
  s.media = media.filter((id) => MEDIA_ID.test(id)).sort(cmp);
  return s;
}

/* ---------- fusion ---------- */

const ACTION_STATUS: Record<CommentAction, ThreadStatus> = { fixed: "fixed", dispute: "disputed", resolve: "resolved", reopen: "open" };

/**
 * Statut d'un fil recalculé à partir des actions publiées, dans l'ordre de `at` (départ « open »),
 * puis des brouillons locaux, dans leur ordre. Le statut d'avant chaque brouillon est mis à jour :
 * le supprimer rétablit bien le statut publié.
 */
export function recomputeStatus(t: Thread): void {
  const first = t.comments[0];
  const drafts = t.comments.filter((c) => c.draft && c !== first);
  const published = t.draft ? [] : publishedOrder(t);
  t.comments = t.draft ? t.comments : [...published, ...drafts];
  let status: ThreadStatus = "open";
  for (const c of published) if (c.action) status = ACTION_STATUS[c.action];
  for (const c of drafts) {
    if (!c.action) continue;
    c.prevStatus = status;
    status = ACTION_STATUS[c.action];
  }
  t.status = status;
}

/** Clé d'une révision : son sha de tête et son rang parmi les révisions de même tête (une branche peut revenir en arrière). */
function keyed<T extends SnapshotRevision>(list: T[]): { key: string; rev: T }[] {
  const seen = new Map<string, number>();
  return [...list]
    .sort((a, b) => cmp(a.at, b.at))
    .map((rev) => {
      const k = seen.get(rev.head) ?? 0;
      seen.set(rev.head, k + 1);
      return { key: `${rev.head}#${k}`, rev };
    });
}

/** Révision active quand l'élément a été écrit : la dernière de cette tête avant `at`, sinon la première. */
function resolveRevision(revs: Revision[], sha: string, at: string): number {
  const same = revs.filter((v) => v.head === sha);
  if (!same.length) return revs.at(-1)!.n;
  return (same.filter((v) => v.at <= at).at(-1) ?? same[0]!).n;
}

const metaKey = (m: { title: string; description: string; state: string; maxRounds: number }) =>
  stableJson([m.title, m.description, m.state, m.maxRounds]);

/**
 * Fusionne un snapshot dans une revue locale (modifiée sur place). Idempotente et indépendante
 * de l'ordre : fusionner A puis B ou B puis A donne le même contenu partagé. Les brouillons
 * locaux, `viewed` et `cursors` sont conservés tels quels.
 */
export function mergeInto(r: Review, s: Snapshot): void {
  if (r.uid !== s.review.uid) throw new SyncError(`Snapshot de la revue ${s.review.uid}, pas de ${r.uid}.`);
  // Métadonnées : la plus récente gagne ; à égalité, un ordre fixe départage.
  const mine = r.metaAt ?? r.createdAt;
  const theirs = s.review;
  if (theirs.metaAt > mine || (theirs.metaAt === mine && metaKey(theirs) > metaKey(r))) {
    Object.assign(r, { title: theirs.title, description: theirs.description, state: theirs.state, maxRounds: theirs.maxRounds, metaAt: theirs.metaAt });
  } else r.metaAt = mine;
  r.shared ??= { head: theirs.head, base: theirs.base };

  // Participants : union par pid ; un arrêt ne s'annule pas, le plus ancien gagne.
  const people = new Map((r.participants ??= []).map((p) => [p.pid, p]));
  for (const sp of theirs.participants) {
    const p = people.get(sp.pid);
    if (!p) {
      const copy = participant(sp);
      r.participants.push(copy);
      people.set(copy.pid, copy);
    } else if (sp.stopped && (!p.stopped || sp.stopped.at < p.stopped.at || (sp.stopped.at === p.stopped.at && sp.stopped.reason < p.stopped.reason))) {
      p.stopped = { at: sp.stopped.at, reason: sp.stopped.reason };
    }
  }
  r.participants.sort(byJoin);
  dedupeNames(r.participants);
  // Dernier « relancer les revues » : le plus récent gagne.
  if (theirs.relaunchedAt && (!r.relaunchedAt || theirs.relaunchedAt > r.relaunchedAt)) r.relaunchedAt = theirs.relaunchedAt;
  // Un reviewer arrivé avant la relance (sur cette machine ou une autre : sa machine ne la
  // connaissait pas encore) ne relit plus : il est arrêté comme s'il avait été là au moment de la
  // relance (même date partout : fusion stable).
  if (r.relaunchedAt) {
    for (const p of r.participants) if (!p.stopped && beforeRelaunch(r, p)) p.stopped = { at: r.relaunchedAt, reason: "relaunched" };
  }

  // Révisions : union par sha de tête (et rang), numérotées dans l'ordre de `at`.
  const local = keyed(r.revisions);
  const merged = new Map<string, SnapshotRevision>();
  for (const { key, rev } of [...local, ...keyed(theirs.revisions)]) {
    const cur = merged.get(key);
    if (!cur || rev.at < cur.at || (rev.at === cur.at && rev.base < cur.base)) merged.set(key, { head: rev.head, base: rev.base, at: rev.at });
  }
  const order = [...merged].sort(([ka, a], [kb, b]) => cmp(a.at, b.at) || cmp(ka, kb));
  const newN = new Map(order.map(([k], i) => [k, i + 1]));
  const remap = new Map(local.map(({ key, rev }) => [(rev as Revision).n, newN.get(key)!]));
  const re = (n: number) => remap.get(n) ?? n;
  for (const t of r.threads) t.revision = re(t.revision);
  for (const x of r.rounds) x.revision = re(x.revision);
  for (const m of r.manifests) m.revision = re(m.revision);
  r.revisions = order.map(([, v], i) => ({ n: i + 1, head: v.head, base: v.base, at: v.at }));

  // Fils et commentaires : union par uid. Un fil importé prend le numéro T suivant.
  const threads = new Map(r.threads.map((t) => [t.uid, t]));
  let nextT = r.threads.reduce((m, t) => Math.max(m, t.id), 0) + 1;
  for (const st of [...s.threads].sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.uid, b.uid))) {
    let t = threads.get(st.uid);
    if (!t) {
      t = {
        id: nextT++,
        uid: st.uid,
        path: st.path,
        side: st.side,
        start: st.start,
        end: st.end,
        revision: resolveRevision(r.revisions, st.revision, st.createdAt),
        sha: st.sha,
        snippet: st.snippet.map((x) => ({ ...x })),
        kind: st.kind,
        status: "open",
        draft: false,
        author: actor(st.author),
        ...(st.quote !== undefined ? { quote: st.quote } : {}),
        ...(st.target ? { target: structuredClone(st.target) } : {}),
        comments: [],
        createdAt: st.createdAt,
      };
      r.threads.push(t);
      threads.set(t.uid, t);
    } else if (t.draft) continue;
    const known = new Set(t.comments.map((c) => c.uid));
    for (const sc of st.comments) {
      if (known.has(sc.uid)) continue;
      const c: Comment = {
        id: r.nextId++,
        uid: sc.uid,
        author: actor(sc.author),
        body: sc.body,
        at: sc.at,
        draft: false,
        ...(sc.action ? { action: sc.action } : {}),
        ...(sc.fixedIn ? { fixedIn: sc.fixedIn } : {}),
        ...(sc.suggestion !== undefined ? { suggestion: sc.suggestion } : {}),
      };
      // Le premier commentaire du snapshot porte le texte du fil : il reste en tête.
      if (sc === st.comments[0] && !t.comments.length) t.comments.unshift(c);
      else t.comments.push(c);
    }
  }
  for (const t of r.threads) recomputeStatus(t);

  // Rounds : union par uid, rangés par date.
  const rounds = new Set(r.rounds.map((x) => x.uid));
  const commentId = (tuid: Uid, cuid: Uid): [number, number] | null => {
    const t = threads.get(tuid);
    const c = t?.comments.find((y) => y.uid === cuid);
    return t && c ? [t.id, c.id] : null;
  };
  for (const sr of [...s.rounds].sort(byAt)) {
    if (rounds.has(sr.uid)) continue;
    r.rounds.push({
      id: r.nextId++,
      uid: sr.uid,
      author: actor(sr.author),
      role: sr.role,
      verdict: sr.verdict,
      body: sr.body,
      at: sr.at,
      revision: resolveRevision(r.revisions, sr.revision, sr.at),
      threadIds: sr.threads.map((u) => threads.get(u)?.id).filter((x): x is number => x !== undefined),
      commentRefs: sr.comments.map(([tu, cu]) => commentId(tu, cu)).filter((x): x is [number, number] => !!x),
      ...(sr.scope ? { scope: sr.scope } : {}),
      ...(sr.publication ? { publication: sr.publication } : {}),
    });
  }
  r.rounds.sort(byAt);

  // Manifestes : union par uid, versions renumérotées dans l'ordre de `at`.
  const manifests = new Set(r.manifests.map((m) => m.uid));
  for (const sm of s.manifests) {
    if (manifests.has(sm.uid)) continue;
    const v: ManifestVersion = {
      n: 0,
      uid: sm.uid,
      revision: resolveRevision(r.revisions, sm.revision, sm.at),
      at: sm.at,
      author: actor(sm.author),
      data: structuredClone(sm.data),
    };
    r.manifests.push(v);
  }
  r.manifests.sort(byAt);
  r.manifests.forEach((m, i) => (m.n = i + 1));
}

/**
 * Deux machines peuvent donner le même nom à deux participants (« reviewer 1 » de chaque côté).
 * Dans l'ordre d'arrivée, le plus récent prend un suffixe tiré de son pid : la règle ne dépend que
 * du contenu partagé, les deux machines convergent.
 */
export function dedupeNames(participants: Participant[]): void {
  const taken = new Set<string>();
  for (const p of participants) {
    // 4 caractères du pid suffisent en pratique ; le pid entier, unique, en dernier recours.
    if (taken.has(p.name.toLowerCase())) p.name = `${p.name} (${p.pid.slice(0, 4)})`;
    if (taken.has(p.name.toLowerCase())) p.name = `${p.name} (${p.pid})`;
    taken.add(p.name.toLowerCase());
  }
}

/** Variante pure : renvoie une copie fusionnée. */
export function mergeSnapshot(local: Review, s: Snapshot): Review {
  const r = structuredClone(local);
  mergeInto(r, s);
  return r;
}

/** Revue locale créée à partir d'un snapshot dont l'uid est inconnu ici. */
export function reviewFromSnapshot(id: number, s: Snapshot, now = new Date().toISOString()): Review {
  const m = s.review;
  const r: Review = {
    id,
    uid: m.uid,
    title: m.title,
    description: m.description,
    base: m.base,
    head: m.head,
    author: actor(m.author),
    state: m.state,
    maxRounds: m.maxRounds,
    createdAt: m.createdAt,
    updatedAt: now,
    metaAt: m.metaAt,
    shared: { head: m.head, base: m.base },
    revisions: [],
    threads: [],
    rounds: [],
    manifests: [],
    participants: [],
    viewed: {},
    nextId: 1,
  };
  mergeInto(r, s);
  return r;
}
