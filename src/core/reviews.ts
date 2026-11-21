import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { hunksByPath, parseDiff } from "./diff.ts";
import { feedbackForRound, renderFeedback, VERDICT_LABEL, type Placer } from "./feedback.ts";
import { isGenerated } from "./generated.ts";
import { groupFiles } from "./grouping.ts";
import * as g from "./git.ts";
import { mapRange } from "./linemap.ts";
import {
  componentsTouched, formatIssues, mapSymbols, MEDIA_ID, targetExists, toTarget, validateManifest, type ManifestIssue, type ValidationResult,
} from "./manifest.ts";
import { importMedia, inspectMedia, isStoredMedia } from "./media.ts";
import type {
  Actor, ArchitectureState, Comment, CommentAction, FileDiff, FileView, Hunk, Kind, Manifest, ManifestVersion, ManifestView,
  ParticipantView, Review, ReviewSummary, ReviewView, Revision, Round, RoundScope, Side, Thread, ThreadPosition, ThreadStatus, ThreadTarget,
  ThreadView, Uid, Verdict,
} from "./model.ts";
import { INPUT_KINDS, ROUND_SCOPES, THREAD_STATUSES, VERDICTS } from "./model.ts";
import {
  actorKey, decide, displayName, ownerOf, publications, publishedRevision, reviewerInfos, reviewersOf, sameActor,
} from "./approval.ts";
import { Store, StoreError } from "./store.ts";
import { newUid } from "./sync.ts";

export class ReviewError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Manifeste refusé par `lr publish` : toutes les erreurs, avec leur chemin JSON. */
export class ManifestError extends ReviewError {
  constructor(readonly errors: ManifestIssue[]) {
    super(`Manifeste invalide (${errors.length} erreur${errors.length > 1 ? "s" : ""}) :\n${formatIssues(errors)}`, 400);
  }
}

const iso = () => new Date().toISOString();
const lastRev = (r: Review): Revision => r.revisions[r.revisions.length - 1]!;
/** Une révision précise (celle qu'un relecteur avait sous les yeux), ou la dernière. */
function revisionOf(r: Review, n: number | undefined): Revision {
  if (n === undefined) return lastRev(r);
  const rev = r.revisions.find((x) => x.n === n);
  if (!rev) throw new ReviewError(`Révision inconnue : ${n} (la revue en a ${r.revisions.length}).`);
  return rev;
}
const same = sameActor;
const MAX_SNIPPET = 60;

/** Métadonnées fusionnées « la plus récente gagne » entre machines (voir Review.metaAt). */
const metaOf = (r: Review) => JSON.stringify([r.title, r.description, r.state, r.maxRounds]);
function touchMeta(r: Review, before: string) {
  if (metaOf(r) !== before) r.metaAt = iso();
}

/** Dernier round traité par `actor`. Sans suivi (humain dans l'interface, ancienne revue) : tout ce qui précède son dernier envoi. */
function handledCursor(r: Review, actor: Actor): number {
  const c = r.cursors?.[actor.name];
  if (c) return c.handled;
  return r.rounds.filter((x) => same(x.author, actor)).at(-1)?.id ?? 0;
}

function checkScope(scope: unknown): RoundScope | undefined {
  if (scope === undefined || scope === null || scope === "") return undefined;
  if (!ROUND_SCOPES.includes(scope as RoundScope)) throw new ReviewError(`Portée inconnue : ${scope} (attendu : ${ROUND_SCOPES.join(", ")}).`);
  return scope as RoundScope;
}

function assertOpen(r: Review) {
  if (r.state !== "open") throw new ReviewError(`La revue #${r.id} est fermée.`, 409);
}

const currentManifest = (r: Review): ManifestVersion | null => r.manifests?.at(-1) ?? null;

/**
 * État de la revue d'architecture : la dernière demande de l'auteur, puis le dernier verdict
 * (hors « Commentaires ») de chaque relecteur après elle. Une demande de changements l'emporte.
 * Sans demande, les verdicts d'architecture envoyés spontanément comptent quand même.
 */
export function architectureState(r: Review): ArchitectureState {
  // Ordre du tableau (rangé par date), pas des numéros : un round importé d'une autre machine
  // reçoit un numéro local plus grand même s'il est plus ancien.
  const arch = r.rounds.filter((x) => x.scope === "architecture");
  const request = arch.findLastIndex((x) => x.role === "author");
  // Regroupé par pid (deux agents peuvent porter le même nom écrit), affiché avec le nom du participant.
  const latest = new Map<string, { verdict: Verdict; name: string }>();
  arch.forEach((x, i) => {
    if (x.role === "reviewer" && x.verdict !== "comment" && i > request) latest.set(actorKey(x.author), { verdict: x.verdict, name: displayName(r, x.author) });
  });
  const by = (v: Verdict) => [...latest.values()].filter((x) => x.verdict === v).map((x) => x.name);
  if (by("changes").length) return { state: "changes", by: by("changes") };
  if (by("approve").length) return { state: "approved", by: by("approve") };
  return { state: request >= 0 ? "requested" : "none", by: [] };
}

function roundActivity(r: Review, x: Round): string {
  const who = displayName(r, x.author);
  if (x.scope === "architecture") {
    return `${who} : ${x.role === "author" ? "demande de revue d'architecture" : `architecture, ${VERDICT_LABEL[x.verdict].toLowerCase()}`}`;
  }
  return `${who} : ${x.role === "author" ? "réponse" : VERDICT_LABEL[x.verdict].toLowerCase()}`;
}

/** Révisions arrivées après la révision publiée : à défaut du nombre exact de commits (git), au moins autant. */
const unpublishedRevisions = (r: Review) => Math.max(0, lastRev(r).n - publishedRevision(r));

/**
 * Résumé d'une revue. Ce que seul le dépôt sait (branche introuvable, nombre exact de commits non
 * publiés) vient de `Reviews.summary` ; sans lui, chaque révision non publiée compte pour un commit.
 */
export function summarize(
  r: Review,
  git: {
    branchMissing?: boolean;
    unpublishedCommits?: number;
    publishedHeadLost?: boolean;
    branchBehind?: boolean;
    /** Dernier échec d'une notification vers l'owner, d'après local.json (cette machine). */
    ownerUnreachable?: { at: string; error: string } | null;
  } = {},
): ReviewSummary {
  const pub = r.threads.filter((t) => !t.draft);
  const counts = Object.fromEntries(THREAD_STATUSES.map((s) => [s, 0])) as Record<ThreadStatus, number>;
  for (const t of pub) counts[t.status]++;
  const blocking = pub.filter((t) => t.kind === "fix" && (t.status === "open" || t.status === "fixed")).length;
  const unpublished = git.unpublishedCommits ?? unpublishedRevisions(r);
  const headLost = git.publishedHeadLost ?? false;
  const d = decide(r, { blocking, disputed: counts.disputed, unpublished, headLost });
  const owner = ownerOf(r);
  const last = r.rounds[r.rounds.length - 1];
  return {
    id: r.id,
    uid: r.uid,
    title: r.title,
    base: r.base,
    head: r.head,
    author: r.author,
    state: r.state,
    revision: lastRev(r).n,
    published: publishedRevision(r),
    unpublishedCommits: unpublished,
    publishedHeadLost: headLost,
    branchBehind: git.branchBehind ?? false,
    round: publications(r).length,
    maxRounds: r.maxRounds,
    counts,
    blocking,
    approvedBy: d.approvedBy,
    needsHuman: d.needsHuman,
    readyForPr: d.ready,
    notReady: d.notReady,
    owner: owner ? { pid: owner.pid, name: owner.name } : null,
    ownerUnreachable: git.ownerUnreachable ?? null,
    reviewers: d.reviewers,
    architecture: architectureState(r),
    updatedAt: r.updatedAt,
    lastActivity: last ? roundActivity(r, last) : null,
    branchMissing: git.branchMissing ?? false,
  };
}

export interface OpenInput {
  base?: string;
  head?: string;
  title?: string;
  description?: string;
  author: Actor;
  maxRounds?: number;
}

export interface ThreadInput {
  /** Requis pour un fil sur du code ; ignoré (comme `side`, `start`, `end`, `revision`) pour un fil ciblé. */
  path?: string;
  side?: Side;
  start?: number;
  end?: number;
  kind?: Kind;
  body: string;
  suggestion?: string;
  quote?: string;
  /** Révision affichée quand le commentaire a été écrit (par défaut : la dernière). */
  revision?: number;
  /** Fil sur un bloc du manifeste courant. Forme vérifiée ici : l'API la transmet telle quelle. */
  target?: ThreadTarget;
}

export interface SubmitInput {
  verdict?: Verdict;
  body?: string;
  scope?: RoundScope;
}

export interface DescribeResult {
  version: ManifestVersion;
  /** Médias volumineux (au-delà de 10 Mo), avec leur chemin JSON. */
  warnings: ManifestIssue[];
}

export interface ReplyInput {
  body?: string;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
}

export type ThreadAnchor = Pick<Thread, "path" | "side" | "start" | "end" | "revision" | "sha" | "snippet" | "target">;

/** Ce qu'un participant n'a pas encore traité : rounds des autres et nouvelles révisions. */
export interface Inbox {
  rounds: Round[];
  revision: Revision | null;
}

export class Reviews {
  readonly root: string;
  readonly store: Store;

  constructor(cwd: string, store?: Store) {
    this.root = g.repoRoot(cwd);
    this.store = store ?? Store.forRepo(this.root);
  }

  /* ---------- revues ---------- */

  list(): Review[] {
    return this.store.list();
  }

  summaries(): ReviewSummary[] {
    return this.list().map((r) => {
      let s = r;
      try {
        s = this.sync(r.id);
      } catch {
        // Une revue importée dont les commits manquent doit rester listée.
      }
      return this.summary(s);
    });
  }

  /** Résumé, avec ce que seul le dépôt sait : la branche relue existe-t-elle ici, combien de commits ne sont pas publiés ? */
  summary(r: Review): ReviewSummary {
    const head = this.publishedHeadState(r);
    return summarize(r, {
      branchMissing: r.state === "open" && !g.revParse(this.root, r.head),
      unpublishedCommits: this.unpublishedCommits(r),
      publishedHeadLost: head === "diverged",
      branchBehind: head === "behind",
      ownerUnreachable: this.ownerUnreachable(r),
    });
  }

  /** La dernière notification vers l'owner a-t-elle échoué ? (sa clé est dans local.json, sur cette machine) */
  ownerUnreachable(r: Review): { at: string; error: string } | null {
    const owner = ownerOf(r);
    if (!owner) return null;
    const d = Object.values(this.store.readLocal().keys).find((k) => k.review === r.uid && k.pid === owner.pid)?.delivery;
    return d?.lastError ? { at: d.lastErrorAt ?? "", error: d.lastError } : null;
  }

  /** Tête de la branche ici (sa dernière révision si la branche est introuvable ou la revue fermée). */
  private branchHead(r: Review): string {
    return (r.state === "open" ? g.revParse(this.root, r.head) : null) ?? lastRev(r).head;
  }

  /**
   * Position de la branche locale par rapport à la tête publiée :
   * - `same` / `ahead` : rien de perdu (`ahead` : commits pas encore publiés) ;
   * - `behind` : la branche locale est en retard (pas encore mise à jour, ou reset en arrière) :
   *   rien n'est perdu côté revue, il faut mettre la branche à jour (git pull) ;
   * - `diverged` : ni ancêtre ni descendant (rebase, reset puis nouveaux commits) : ce que les
   *   reviewers ont relu n'est plus ce que la PR contiendrait ;
   * - `unknown` : commits absents ici.
   */
  publishedHeadState(r: Review): "same" | "ahead" | "behind" | "diverged" | "unknown" {
    const from = revisionOf(r, publishedRevision(r)).head;
    const to = this.branchHead(r);
    if (from === to) return "same";
    if (!g.hasCommit(this.root, from) || !g.hasCommit(this.root, to)) return "unknown";
    if (g.isAncestor(this.root, from, to)) return "ahead";
    return g.isAncestor(this.root, to, from) ? "behind" : "diverged";
  }

  /**
   * Commits entre la tête publiée par l'owner et la tête de la branche (sa dernière révision si
   * la branche est introuvable ici). Une branche ramenée sur la tête publiée n'a plus rien à publier.
   */
  unpublishedCommits(r: Review): number {
    const from = revisionOf(r, publishedRevision(r)).head;
    const to = this.branchHead(r);
    if (from === to) return 0;
    const n = g.hasCommit(this.root, from) && g.hasCommit(this.root, to) ? g.countCommits(this.root, from, to) : null;
    return n ?? Math.max(1, lastRev(r).n - publishedRevision(r));
  }

  /**
   * Numéro local d'une revue désignée par son numéro (#3), son uid ou un préfixe d'uid non
   * ambigu (4 caractères au moins).
   */
  resolveId(ref: string): number {
    const s = ref.trim().replace(/^#/, "");
    if (/^\d+$/.test(s) && this.store.get(Number(s))) return Number(s);
    if (/^[a-z2-7]{4,10}$/i.test(s)) {
      const found = this.store.findByUid(s.toLowerCase());
      if (found.length === 1) return found[0]!.id;
      if (found.length > 1) throw new ReviewError(`Préfixe d'uid ambigu : ${s} (${found.map((r) => `#${r.id} ${r.uid}`).join(", ")}).`);
    }
    if (/^\d+$/.test(s)) return Number(s);
    throw new ReviewError(`Revue introuvable : ${ref} (attendu : un numéro, un uid ou un préfixe d'uid d'au moins 4 caractères).`, 404);
  }

  open(input: OpenInput): { review: Review; existing: boolean } {
    const head = input.head || g.currentBranch(this.root);
    if (!head) throw new ReviewError("HEAD est détaché : précisez la branche à relire (--head).");
    const base = input.base || g.defaultBase(this.root);
    if (!base) throw new ReviewError("Impossible de deviner la branche de base : précisez --base.");
    if (base === head) throw new ReviewError("La base et la branche relue sont identiques.");
    const headSha = g.revParse(this.root, head);
    if (!headSha) throw new ReviewError(`Référence inconnue : ${head}`, 404);
    const baseSha = g.revParse(this.root, base);
    if (!baseSha) throw new ReviewError(`Référence inconnue : ${base}`, 404);
    const existing = this.list().find((r) => r.state === "open" && r.head === head && r.base === base);
    if (existing) return { review: this.sync(existing.id), existing: true };
    // Une branche sans commit est acceptée : la revue d'architecture peut précéder le code.
    const mb = g.mergeBase(this.root, baseSha, headSha);
    const commits = g.commitsBetween(this.root, mb, headSha);
    const title = input.title?.trim() || commits[commits.length - 1]?.subject || head;
    const maxRounds = input.maxRounds ?? 5;
    if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new ReviewError("--max-rounds doit être un entier positif.");
    const now = iso();
    const review = this.store.create((id) => ({
      id,
      uid: newUid(),
      title,
      description: input.description?.trim() ?? "",
      base,
      head,
      author: input.author,
      state: "open",
      maxRounds,
      createdAt: now,
      updatedAt: now,
      metaAt: now,
      shared: { head, base },
      revisions: [{ n: 1, head: headSha, base: mb, at: now }],
      threads: [],
      rounds: [],
      manifests: [],
      participants: [],
      viewed: {},
      nextId: 1,
    }));
    return { review, existing: false };
  }

  /**
   * Crée une revue déjà complétée par `init` (owner, manifeste, première publication) en une seule
   * écriture : une revue à moitié créée n'existe jamais. L'appelant a déjà vérifié la branche et la base.
   */
  create(input: { base: string; head: string; title: string; description: string; author: Actor }, init: (r: Review) => void): Review {
    const headSha = g.revParse(this.root, input.head);
    const baseSha = g.revParse(this.root, input.base);
    if (!headSha) throw new ReviewError(`Référence inconnue : ${input.head}`, 404);
    if (!baseSha) throw new ReviewError(`Référence inconnue : ${input.base}`, 404);
    const mb = g.mergeBase(this.root, baseSha, headSha);
    const now = iso();
    return this.store.create((id) => {
      const r: Review = {
        id,
        uid: newUid(),
        title: input.title,
        description: input.description,
        base: input.base,
        head: input.head,
        author: input.author,
        state: "open",
        maxRounds: 5,
        createdAt: now,
        updatedAt: now,
        metaAt: now,
        shared: { head: input.head, base: input.base },
        revisions: [{ n: 1, head: headSha, base: mb, at: now }],
        threads: [],
        rounds: [],
        manifests: [],
        participants: [],
        viewed: {},
        nextId: 1,
      };
      init(r);
      return r;
    });
  }

  /**
   * Enregistre une nouvelle révision si la branche relue a bougé. Si la branche n'existe plus
   * (renommée), la revue suit la seule branche locale qui contient sa dernière tête.
   */
  sync(id: number): Review {
    let r = this.store.require(id);
    if (r.state !== "open") return r;
    let headSha = g.revParse(this.root, r.head);
    if (!headSha) {
      const lastHead = lastRev(r).head;
      // Déjà fusionnée dans la base : toute branche créée depuis la base contient ce commit, ce n'est
      // pas un renommage. Une branche déjà suivie par une autre revue ouverte n'est pas candidate non plus.
      // Base introuvable (PR empilées dont la base a été fusionnée puis supprimée) : impossible de
      // savoir si la revue est fusionnée, on ne devine pas (lr publish --branch reste possible).
      const baseSha = g.revParse(this.root, r.base);
      if (!baseSha || g.isAncestor(this.root, lastHead, baseSha)) return r;
      const taken = new Set(this.list().filter((x) => x.id !== r.id && x.state === "open").map((x) => x.head));
      const defaultBase = g.defaultBase(this.root);
      const found = g.branchesContaining(this.root, lastHead).filter((b) => b !== r.base && b !== defaultBase && !taken.has(b));
      if (found.length !== 1) return r;
      const branch = found[0]!;
      r = this.store.update(id, (rr) => {
        rr.head = branch;
        return rr;
      });
      headSha = g.revParse(this.root, branch);
      if (!headSha) return r;
    }
    const last = lastRev(r).head;
    if (headSha === last) return r;
    // Révision venue d'une autre machine alors que la branche locale est en retard (pas encore
    // récupérée) : ce n'est pas un nouvel état de la branche, rien à enregistrer. Sauf un reset
    // local qui abandonne des commits jamais publiés (voir `abandoned`).
    if (!g.hasCommit(this.root, last)) return r;
    if (g.isAncestor(this.root, headSha, last) && !this.abandoned(r, headSha)) return r;
    const baseSha = g.revParse(this.root, r.base);
    const mb = baseSha ? g.mergeBase(this.root, baseSha, headSha) : lastRev(r).base;
    return this.store.update(id, (rr) => {
      const l = lastRev(rr);
      if (l.head !== headSha) rr.revisions.push({ n: l.n + 1, head: headSha, base: mb, at: iso() });
      return rr;
    });
  }

  /**
   * La branche a reculé sur `headSha` en abandonnant la dernière révision (`git reset` après des
   * commits jamais publiés) : la tête courante devient une révision, sinon l'interface montrerait
   * et ferait approuver des commits que la PR ne contiendra pas. À distinguer d'une branche locale
   * simplement en retard sur une révision importée, qui ne crée rien. Les trois conditions :
   * - la dernière révision n'est pas publiée (une révision importée l'est en général) ;
   * - la tête courante contient encore la tête publiée (sinon : branche en retard, `branchBehind`) ;
   * - la branche suivie est passée par la dernière tête (son reflog la contient) : elle a reculé,
   *   c'est un reset local, même si ces commits sont restés sur une autre branche ou ont été
   *   poussés. Une branche en retard sur une révision importée n'y est jamais allée.
   * Sans reflog (désactivé, entrée expirée), on se rabat sur les références : aucune branche locale
   * ni distante ne contient plus la dernière tête (des commits récupérés par `git fetch` sont dans
   * `refs/remotes`).
   */
  private abandoned(r: Review, headSha: string): boolean {
    const published = publishedRevision(r);
    if (lastRev(r).n <= published) return false;
    const publishedHead = revisionOf(r, published).head;
    if (!g.hasCommit(this.root, publishedHead) || !g.isAncestor(this.root, publishedHead, headSha)) return false;
    const last = lastRev(r).head;
    const log = g.reflog(this.root, `refs/heads/${r.head}`);
    if (log.length) return log.includes(last);
    return !g.refsContaining(this.root, last, ["refs/heads", "refs/remotes"]).length;
  }

  /**
   * L'owner publie la tête `headSha` : elle devient une révision même si elle est en arrière de la
   * dernière (reset, rebase), cas que `sync` ignore pour ne pas confondre avec une branche en retard
   * sur une révision importée.
   */
  recordHead(id: number, headSha: string): Review {
    const r = this.sync(id);
    if (lastRev(r).head === headSha) return r;
    const baseSha = g.revParse(this.root, r.base);
    const mb = baseSha ? g.mergeBase(this.root, baseSha, headSha) : lastRev(r).base;
    return this.store.update(id, (rr) => {
      const l = lastRev(rr);
      if (l.head !== headSha) rr.revisions.push({ n: l.n + 1, head: headSha, base: mb, at: iso() });
      return rr;
    });
  }

  get(id: number): Review {
    try {
      return this.sync(id);
    } catch (e) {
      if (e instanceof StoreError) throw new ReviewError(e.message, 404);
      throw e;
    }
  }

  /** La revue ouverte sur une branche (pour les commandes lancées sans numéro). */
  findForBranch(branch: string | null): Review | null {
    if (!branch) return null;
    return this.list().find((r) => r.state === "open" && r.head === branch) ?? null;
  }

  update(id: number, patch: { title?: string; description?: string; maxRounds?: number }): Review {
    return this.store.update(id, (r) => {
      const before = metaOf(r);
      if (patch.title !== undefined) {
        if (!patch.title.trim()) throw new ReviewError("Le titre est vide.");
        r.title = patch.title.trim();
      }
      if (patch.description !== undefined) r.description = patch.description.trim();
      if (patch.maxRounds !== undefined) {
        if (!Number.isInteger(patch.maxRounds) || patch.maxRounds < 1) throw new ReviewError("maxRounds doit être un entier positif.");
        r.maxRounds = patch.maxRounds;
      }
      touchMeta(r, before);
      return r;
    });
  }

  setState(id: number, state: Review["state"]): Review {
    return this.store.update(id, (r) => {
      const before = metaOf(r);
      r.state = state;
      touchMeta(r, before);
      return r;
    });
  }

  /** Rattache la revue à une autre branche locale (branche renommée, revue importée). */
  link(id: number, branch: string): Review {
    const name = branch.trim();
    if (!name || name.startsWith("-") || !g.readRef(this.root, `refs/heads/${name}`)) throw new ReviewError(`Branche locale inconnue : ${branch}`, 404);
    const r0 = this.get(id);
    if (name === r0.base) throw new ReviewError("La base et la branche relue sont identiques.");
    const other = this.list().find((x) => x.id !== id && x.state === "open" && x.head === name);
    if (other) throw new ReviewError(`${name} est déjà suivie par la revue #${other.id} (uid ${other.uid}).`, 409);
    this.store.update(id, (r) => {
      r.head = name;
    });
    return this.sync(id);
  }

  /**
   * Branches locales auxquelles rattacher une revue (branche disparue, revue importée) : celles qui
   * contiennent la tête publiée (ce qui a été relu) d'abord, puis les autres ; la base est exclue, une branche déjà
   * suivie par une autre revue ouverte est marquée.
   */
  linkCandidates(id: number): { name: string; contains: boolean; takenBy: number | null }[] {
    const r = this.store.require(id);
    const containing = new Set(g.branchesContaining(this.root, revisionOf(r, publishedRevision(r)).head));
    const taken = new Map(this.list().filter((x) => x.id !== id && x.state === "open").map((x) => [x.head, x.id]));
    return g
      .branches(this.root)
      .filter((b) => b.name !== r.base)
      .map((b) => ({ name: b.name, contains: containing.has(b.name), takenBy: taken.get(b.name) ?? null }))
      .sort((a, b) => Number(b.contains) - Number(a.contains));
  }

  /* ---------- décision humaine (§5) ---------- */

  /**
   * « Approuver » : un round humain `approve` sur la dernière publication de l'owner. Il rend la revue
   * prête si cette publication est celle du code, sans commit non publié (règle du §5). Refusé sur une
   * revue d'architecture (un verdict humain n'y vaut pas pour le code) et quand l'humain a des
   * brouillons : ils partiraient avec, sans qu'il l'ait voulu.
   *
   * `publication` est l'uid de la publication que l'humain a sous les yeux : si l'owner a publié
   * depuis (pendant la confirmation, ou depuis le dernier chargement de la page), l'approbation est
   * refusée, car elle vaudrait pour un code que personne n'a relu. Tout est vérifié sous le verrou
   * qui enregistre le round.
   */
  approve(id: number, actor: Actor, publication: Uid, body = ""): Round {
    if (actor.agent || actor.pid) throw new ReviewError("Approuver est réservé à l'humain, depuis l'interface.", 403);
    this.get(id);
    return this.submit(id, actor, { verdict: "approve", body }, (r) => {
      const pubs = publications(r);
      const pub = pubs.at(-1);
      if (!pub) throw new ReviewError(`La revue #${r.id} n'a pas de publication de l'owner : envoyez votre revue avec le verdict Approuver.`, 409);
      const seen = pubs.findIndex((x) => x.uid === publication);
      if (seen < 0) throw new ReviewError(`Publication inconnue dans la revue #${r.id} : rechargez la page.`, 409);
      if (seen !== pubs.length - 1) {
        throw new ReviewError(`L'owner a publié depuis : relisez la publication ${pubs.length} avant d'approuver (vous avez vu la publication ${seen + 1}).`, 409);
      }
      if (pub.scope === "architecture") {
        throw new ReviewError(
          "La dernière publication est une revue d'architecture : une approbation humaine n'y vaut pas pour le code. " +
            "Approuvez l'architecture depuis « Envoyer la revue » (case Revue d'architecture), ou relancez les revues.",
          409,
        );
      }
      const d = this.drafts(r, actor);
      const n = d.threads.length + d.replies.length;
      if (n) {
        throw new ReviewError(
          `Vous avez ${n} brouillon${n > 1 ? "s" : ""} : envoyez-les avec votre revue (Envoyer la revue, verdict Approuver) ou supprimez-les avant d'approuver.`,
          409,
        );
      }
    });
  }

  /**
   * « Relancer les revues » : ce qui précède ne compte plus pour l'approbation (verdicts des reviewers
   * et de l'humain), les reviewers qui relisaient passent à `stopped.reason = "relaunched"` (un arrêt
   * antérieur reste), et la limite de rounds repart de zéro. L'owner lance de nouveaux reviewers.
   */
  relaunch(id: number): Review {
    this.get(id);
    return this.store.update(id, (r) => {
      assertOpen(r);
      if (!ownerOf(r)) throw new ReviewError(`La revue #${r.id} n'a pas d'owner (créée depuis l'interface) : personne à qui demander de nouveaux reviewers.`, 409);
      const now = iso();
      r.relaunchedAt = now;
      for (const p of reviewersOf(r)) p.stopped ??= { at: now, reason: "relaunched" };
      return r;
    });
  }

  /** Owner puis reviewers, avec leur état, leur verdict et ce que cette machine sait de leur contact (sans le contact). */
  participantViews(r: Review): ParticipantView[] {
    const infos = new Map(reviewerInfos(r).map((x) => [x.pid, x]));
    const keys = new Map(
      Object.values(this.store.readLocal().keys)
        .filter((k) => k.review === r.uid)
        .map((k) => [k.pid, k]),
    );
    const rank = (role: string) => (role === "owner" ? 0 : 1);
    return [...(r.participants ?? [])]
      .sort((a, b) => rank(a.role) - rank(b.role))
      .map((p) => {
        const k = keys.get(p.pid);
        const info = infos.get(p.pid);
        const d = k?.delivery;
        return {
          pid: p.pid,
          role: p.role,
          name: p.name,
          joinedAt: p.joinedAt,
          state: p.stopped?.reason ?? "active",
          stoppedAt: p.stopped?.at ?? null,
          counted: info?.counted ?? true,
          verdict: info?.verdict ?? null,
          here: !!k,
          relayed: k?.notify.kind === "owner",
          lastError: d?.lastError ? { at: d.lastErrorAt ?? "", error: d.lastError } : null,
        };
      });
  }

  /* ---------- manifeste ---------- */

  /**
   * Valide un manifeste, copie ses médias (chemins relatifs à `baseDir`) et l'enregistre comme
   * nouvelle version, ancrée sur la révision courante.
   */
  describe(id: number, actor: Actor, input: unknown, baseDir: string): DescribeResult {
    const r = this.get(id);
    assertOpen(r);
    const rev = lastRev(r);
    const { manifest, errors, warnings } = this.checkManifest(rev.head, input, baseDir, this.store.mediaDir(id));
    if (!manifest) throw new ManifestError(errors);
    const data = importMedia(manifest, baseDir, this.store.mediaDir(id));
    const version = this.store.update(id, (rr) => {
      const v: ManifestVersion = { n: rr.manifests.length + 1, uid: newUid(), revision: rev.n, at: iso(), author: actor, data };
      rr.manifests.push(v);
      return v;
    });
    return { version, warnings };
  }

  /**
   * Valide un manifeste sans rien enregistrer : lignes des symboles à la tête `head`, médias relatifs
   * à `baseDir` (ou déjà enregistrés dans `mediaDir`). Avertissements : médias volumineux.
   */
  checkManifest(head: string, input: unknown, baseDir: string, mediaDir: string): ValidationResult & { warnings: ManifestIssue[] } {
    const warnings: ManifestIssue[] = [];
    const counts = new Map<string, number | null>();
    const res = validateManifest(input, {
      lineCount: (path) => {
        if (!counts.has(path)) {
          const content = g.showFile(this.root, head, path);
          counts.set(path, content === null ? null : g.fileLines(content).length);
        }
        return counts.get(path)!;
      },
      media: (ref, path) => {
        if (isStoredMedia(ref, mediaDir)) return null;
        const m = inspectMedia(resolve(baseDir, ref));
        if (m.warning) warnings.push({ path, message: m.warning });
        return m.error ?? null;
      },
    });
    return { ...res, warnings };
  }

  /** Version courante du manifeste, ou null. */
  manifest(id: number): ManifestVersion | null {
    return currentManifest(this.get(id));
  }

  /** Fichier d'un média enregistré. L'identifiant est vérifié avant tout accès disque. */
  mediaFile(id: number, mediaId: string): string {
    if (!MEDIA_ID.test(mediaId)) throw new ReviewError(`Identifiant de média invalide : ${mediaId.slice(0, 80)}`, 400);
    this.get(id);
    const file = join(this.store.mediaDir(id), mediaId);
    if (!existsSync(file)) throw new ReviewError(`Média ${mediaId} introuvable.`, 404);
    return file;
  }

  /* ---------- fils et commentaires ---------- */

  addThread(id: number, actor: Actor, input: ThreadInput): Thread {
    const r = this.get(id);
    assertOpen(r);
    const kind: Kind = input.kind ?? (input.suggestion !== undefined ? "suggest" : "fix");
    if (!INPUT_KINDS.includes(kind)) throw new ReviewError(`Type inconnu : ${kind} (attendu : ${INPUT_KINDS.join(", ")}).`);
    const body = (input.body ?? "").trim();
    if (!body && input.suggestion === undefined) throw new ReviewError("Le commentaire est vide.");
    const anchor = input.target !== undefined && input.target !== null ? this.targetAnchor(r, input) : this.lineAnchor(r, input);
    const now = iso();
    return this.store.update(id, (rr) => {
      const t: Thread = {
        // Les fils ont leur propre numérotation (T1, T2…), plus lisible que le compteur global.
        id: rr.threads.reduce((m, x) => Math.max(m, x.id), 0) + 1,
        uid: newUid(),
        ...anchor,
        kind,
        status: "open",
        draft: true,
        author: actor,
        ...(input.quote ? { quote: input.quote.slice(0, 300) } : {}),
        comments: [
          {
            id: rr.nextId++,
            uid: newUid(),
            author: actor,
            body,
            at: now,
            draft: true,
            ...(input.suggestion !== undefined ? { suggestion: input.suggestion } : {}),
          },
        ],
        createdAt: now,
      };
      rr.threads.push(t);
      return t;
    });
  }

  /** Ancrage d'un fil sur des lignes : le fichier et les lignes doivent exister dans la révision affichée. */
  lineAnchor(r: Review, input: ThreadInput): ThreadAnchor {
    const rev = revisionOf(r, input.revision);
    const side: Side = input.side ?? "new";
    if (side !== "new" && side !== "old") throw new ReviewError(`Côté inconnu : ${side}`);
    if (!input.path) throw new ReviewError("Chemin du fichier manquant.");
    const path = input.path.replace(/\\/g, "/").replace(/^\.\//, "");
    const sha = side === "new" ? rev.head : rev.base;
    const content = g.showFile(this.root, sha, path);
    if (content === null) {
      throw new ReviewError(`${path} n'existe pas ${side === "new" ? `dans ${r.head}` : `dans la base (${r.base})`}.`, 404);
    }
    const lines = g.fileLines(content);
    const start = input.start ?? NaN;
    const end = input.end ?? start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > Math.max(lines.length, 1)) {
      throw new ReviewError(`Lignes invalides ${start}-${end} : ${path} a ${lines.length} lignes.`);
    }
    const snippet = lines.slice(start - 1, Math.min(end, start - 1 + MAX_SNIPPET)).map((text, i) => ({ line: start + i, text }));
    return { path, side, start, end, revision: rev.n, sha, snippet };
  }

  /** Ancrage d'un fil ciblé : la cible doit exister dans le manifeste courant. */
  /**
   * Ancrage d'un fil ciblé : la cible doit exister dans `m` (par défaut le manifeste courant ; pour
   * un reviewer, celui de la publication qu'il a relue). Le texte d'un point d'attention est celui de
   * cette version : si l'owner a déplacé le point depuis, le fil est « absent » au lieu de viser un
   * autre point.
   */
  targetAnchor(r: Review, input: ThreadInput, m: ManifestVersion | null = currentManifest(r), revision = lastRev(r).n): ThreadAnchor {
    const target = toTarget(input.target);
    if (!target) throw new ReviewError(`Cible invalide : ${JSON.stringify(input.target)}.`);
    if (input.suggestion !== undefined) throw new ReviewError("Un fil sur le manifeste ne peut pas proposer de code.");
    if (input.quote) throw new ReviewError("Un fil sur le manifeste ne cite pas de code.");
    if (!m) throw new ReviewError(`La revue #${r.id} n'a pas de manifeste : rien à cibler (l'owner le publie avec lr publish).`, 404);
    const which = m === currentManifest(r) ? "du manifeste courant" : "du manifeste relu";
    if (!targetExists(m.data, target)) throw new ReviewError(`Cible absente ${which} (version ${m.n}) : ${JSON.stringify(target)}.`, 404);
    if (target.type === "attention") target.text = m.data.attention![target.index]!.text;
    return { path: "", side: "new", start: 0, end: 0, revision, sha: "", snippet: [], target };
  }

  private thread(r: Review, tid: number): Thread {
    const t = r.threads.find((x) => x.id === tid);
    if (!t) throw new ReviewError(`Fil T${tid} introuvable dans la revue #${r.id}.`, 404);
    return t;
  }

  editThread(id: number, tid: number, actor: Actor, patch: { body?: string; kind?: Kind; suggestion?: string | null }): Thread {
    return this.store.update(id, (r) => {
      assertOpen(r);
      const t = this.thread(r, tid);
      if (!t.draft || !same(t.author, actor)) throw new ReviewError("Seuls vos brouillons sont modifiables.", 403);
      const c = t.comments[0]!;
      if (patch.kind !== undefined) {
        if (!INPUT_KINDS.includes(patch.kind)) throw new ReviewError(`Type inconnu : ${patch.kind} (attendu : ${INPUT_KINDS.join(", ")}).`);
        t.kind = patch.kind;
      }
      if (patch.body !== undefined) c.body = patch.body.trim();
      if (patch.suggestion === null) delete c.suggestion;
      else if (patch.suggestion !== undefined) c.suggestion = patch.suggestion;
      if (!c.body && c.suggestion === undefined) throw new ReviewError("Le commentaire est vide.");
      return t;
    });
  }

  deleteThread(id: number, tid: number, actor: Actor): void {
    this.store.update(id, (r) => {
      const t = this.thread(r, tid);
      if (!t.draft || !same(t.author, actor)) throw new ReviewError("Seuls vos brouillons peuvent être supprimés.", 403);
      r.threads = r.threads.filter((x) => x.id !== tid);
    });
  }

  reply(id: number, tid: number, actor: Actor, input: ReplyInput): { thread: Thread; comment: Comment } {
    const body = (input.body ?? "").trim();
    if (!body && !input.action && input.suggestion === undefined) throw new ReviewError("La réponse est vide.");
    if (input.action === "dispute" && !body) throw new ReviewError("Expliquez pourquoi vous contestez (--body).");
    let fixedIn: string | undefined;
    if (input.action === "fixed") {
      const ref = input.fixedIn || "HEAD";
      const r0 = this.store.require(id);
      fixedIn = g.revParse(this.root, input.fixedIn ? ref : r0.head) ?? undefined;
      if (!fixedIn) throw new ReviewError(`Commit inconnu : ${ref}`);
    }
    return this.store.update(id, (r) => {
      assertOpen(r);
      const t = this.thread(r, tid);
      if (t.draft) throw new ReviewError(`Le fil T${tid} est encore un brouillon : modifiez-le plutôt.`, 409);
      const comment: Comment = {
        id: r.nextId++,
        uid: newUid(),
        author: actor,
        body,
        at: iso(),
        draft: true,
        ...(input.action ? { action: input.action } : {}),
        ...(fixedIn ? { fixedIn } : {}),
        ...(input.suggestion !== undefined ? { suggestion: input.suggestion } : {}),
      };
      if (input.action) comment.prevStatus = t.status;
      t.comments.push(comment);
      if (input.action === "fixed") t.status = "fixed";
      else if (input.action === "dispute") t.status = "disputed";
      else if (input.action === "resolve") t.status = "resolved";
      else if (input.action === "reopen") t.status = "open";
      return { thread: t, comment };
    });
  }

  deleteComment(id: number, tid: number, cid: number, actor: Actor): void {
    this.store.update(id, (r) => {
      const t = this.thread(r, tid);
      const i = t.comments.findIndex((c) => c.id === cid);
      const c = t.comments[i];
      if (!c || i === 0) throw new ReviewError("Commentaire introuvable.", 404);
      if (!c.draft || !same(c.author, actor)) throw new ReviewError("Seuls vos brouillons peuvent être supprimés.", 403);
      // Annule aussi le changement de statut. Si une action plus récente existe, c'est elle qui
      // hérite du statut d'avant : la supprimer à son tour ramène bien au point de départ.
      if (c.action && c.prevStatus) {
        const next = t.comments.slice(i + 1).find((x) => x.action);
        if (next) next.prevStatus = c.prevStatus;
        else t.status = c.prevStatus;
      }
      t.comments.splice(i, 1);
    });
  }

  /** Brouillons d'un participant : nouveaux fils et réponses. */
  drafts(r: Review, actor: Actor) {
    const threads = r.threads.filter((t) => t.draft && same(t.author, actor));
    const replies: { thread: Thread; comment: Comment }[] = [];
    for (const t of r.threads) {
      if (t.draft) continue;
      for (const c of t.comments) if (c.draft && same(c.author, actor)) replies.push({ thread: t, comment: c });
    }
    return { threads, replies };
  }

  private role(r: Review, actor: Actor): Round["role"] {
    return same(r.author, actor) ? "author" : "reviewer";
  }

  private defaultVerdict(r: Review, actor: Actor): Verdict {
    if (this.role(r, actor) === "author") return "comment";
    return this.drafts(r, actor).threads.some((t) => t.kind === "fix") ? "changes" : "comment";
  }

  preview(id: number, actor: Actor, verdict?: Verdict, body = "", scope?: RoundScope): string {
    const r = this.get(id);
    const d = this.drafts(r, actor);
    return renderFeedback({
      review: r,
      author: actor,
      role: this.role(r, actor),
      verdict: verdict ?? this.defaultVerdict(r, actor),
      body,
      revision: lastRev(r).n,
      threads: d.threads,
      replies: d.replies,
      place: this.placer(r, lastRev(r).n),
      scope: checkScope(scope),
      manifest: currentManifest(r)?.data ?? null,
    });
  }

  /** `check` : contrôle supplémentaire, fait sous le verrou qui enregistre le round (voir `approve`). */
  submit(id: number, actor: Actor, input: SubmitInput = {}, check?: (r: Review) => void): Round {
    this.get(id);
    const scope = checkScope(input.scope);
    return this.store.update(id, (r) => {
      assertOpen(r);
      check?.(r);
      const role = this.role(r, actor);
      const verdict = input.verdict ?? this.defaultVerdict(r, actor);
      if (!VERDICTS.includes(verdict)) throw new ReviewError(`Verdict inconnu : ${verdict} (attendu : ${VERDICTS.join(", ")}).`);
      if (role === "author" && verdict === "approve") throw new ReviewError("L'auteur ne peut pas approuver sa propre revue.", 403);
      const body = (input.body ?? "").trim();
      const d = this.drafts(r, actor);
      // Une demande de revue d'architecture se suffit à elle-même, même sans message.
      const request = scope === "architecture" && role === "author";
      if (request && !currentManifest(r)) {
        throw new ReviewError(`Rien à relire : envoyez d'abord un manifeste (l'owner le publie avec lr publish).`, 409);
      }
      if (!request && !d.threads.length && !d.replies.length && !body && verdict === "comment") {
        throw new ReviewError("Rien à envoyer : aucun brouillon ni message.", 409);
      }
      // Une milliseconde d'écart entre les commentaires publiés ensemble : sur toutes les machines,
      // l'ordre par date (qui fixe le statut des fils) reste celui de l'écriture.
      const t0 = Date.now();
      let k = 0;
      const stamp = () => new Date(t0 + k++).toISOString();
      for (const t of d.threads) {
        t.draft = false;
        for (const c of t.comments) if (same(c.author, actor)) Object.assign(c, { draft: false, at: stamp() });
      }
      for (const { comment } of d.replies) Object.assign(comment, { draft: false, at: stamp() });
      const now = new Date(t0).toISOString();
      const round: Round = {
        id: r.nextId++,
        uid: newUid(),
        author: actor,
        role,
        verdict,
        body,
        at: now,
        revision: lastRev(r).n,
        threadIds: d.threads.map((t) => t.id),
        commentRefs: d.replies.map(({ thread, comment }) => [thread.id, comment.id]),
        ...(scope ? { scope } : {}),
      };
      r.rounds.push(round);
      // Seuls les rounds remis avant cet envoi sont traités ; ceux arrivés entre-temps restent à lire.
      const c = r.cursors?.[actor.name];
      if (c) c.handled = Math.max(c.handled, c.delivered);
      return round;
    });
  }

  roundFeedback(id: number, roundId: number): string {
    const r = this.get(id);
    const round = r.rounds.find((x) => x.id === roundId);
    if (!round) throw new ReviewError(`Round ${roundId} introuvable.`, 404);
    return this.feedback(r, round);
  }

  /** Message d'un round, avec les lignes de la révision où il a été envoyé. */
  feedback(r: Review, round: Round): string {
    return feedbackForRound(r, round, this.placer(r, round.revision));
  }

  /** Positions des fils dans une révision donnée (pour les messages aux agents). */
  placer(r: Review, n: number): Placer {
    const rev = revisionOf(r, n);
    const cache = new Map<string, Map<string, FileDiff>>();
    const manifest = currentManifest(r)?.data ?? null;
    return (t) => this.position(t, rev, [], cache, manifest);
  }

  /** Rounds des autres que `actor` n'a pas encore traités, et révision arrivée depuis sa dernière revue. */
  inbox(r: Review, actor: Actor): Inbox {
    const mine = r.rounds.filter((x) => same(x.author, actor));
    const myLast = mine[mine.length - 1];
    const handled = handledCursor(r, actor);
    const rounds = r.rounds.filter((x) => !same(x.author, actor) && x.id > handled);
    const seenRev = myLast?.revision ?? (same(r.author, actor) ? lastRev(r).n : 1);
    const rev = lastRev(r);
    return { rounds, revision: rev.n > seenRev ? rev : null };
  }

  /** Note les rounds remis à `actor` (interface) : son prochain envoi les marquera traités. */
  markDelivered(id: number, actor: Actor, rounds: Round[]): void {
    if (!rounds.length) return;
    this.store.update(id, (r) => {
      const c = ((r.cursors ??= {})[actor.name] ??= { delivered: 0, handled: handledCursor(r, actor) });
      c.delivered = Math.max(c.delivered, ...rounds.map((x) => x.id));
    });
  }

  setViewed(id: number, actor: Actor, path: string, blob: string | null): void {
    this.store.update(id, (r) => {
      const mine = (r.viewed[actor.name] ??= {});
      if (blob) mine[path] = blob;
      else delete mine[path];
    });
  }

  /* ---------- vues ---------- */

  fileLines(id: number, path: string, side: Side, revision?: number): string[] {
    const r = this.get(id);
    const rev = revisionOf(r, revision);
    const content = g.showFile(this.root, side === "new" ? rev.head : rev.base, path);
    if (content === null) throw new ReviewError(`${path} introuvable.`, 404);
    return g.fileLines(content);
  }

  currentDiff(r: Review): FileDiff[] {
    const rev = lastRev(r);
    return parseDiff(g.diff(this.root, rev.base, rev.head));
  }

  /** Les commits de la révision courante sont-ils dans ce dépôt ? Sinon, comment les récupérer. */
  missingCommits(r: Review): string | null {
    const rev = lastRev(r);
    if (g.hasCommit(this.root, rev.head) && g.hasCommit(this.root, rev.base)) return null;
    const remotes = g.remotes(this.root);
    const remote = remotes.includes("origin") ? "origin" : (remotes[0] ?? "origin");
    return `Les commits de cette revue sont absents : git fetch ${remote} ${r.shared?.head ?? r.head}`;
  }

  view(id: number, me: Actor): ReviewView {
    const r = this.get(id);
    const missing = this.missingCommits(r);
    if (missing) throw new ReviewError(missing, 409);
    const rev = lastRev(r);
    const files = this.currentDiff(r);
    const counts = g.blobLineCounts(
      this.root,
      files.flatMap((f) => [f.newBlob, f.oldBlob]).filter((b): b is string => !!b),
    );

    const mine = r.rounds.filter((x) => same(x.author, me));
    const myLast = mine[mine.length - 1];
    let since: ReviewView["since"] = null;
    let inter = new Map<string, Hunk[]>();
    if (myLast && myLast.revision < rev.n) {
      const from = r.revisions[myLast.revision - 1]!.head;
      inter = hunksByPath(g.diff(this.root, from, rev.head, { context: 0 }));
      since = { revision: myLast.revision, commits: g.countCommits(this.root, from, rev.head) ?? 0 };
    }
    const viewed = r.viewed[me.name] ?? {};
    const fileViews: FileView[] = files.map((f) => {
      const fresh: number[] = [];
      for (const h of inter.get(f.path) ?? []) for (let n = h.newStart; n < h.newStart + h.newCount; n++) fresh.push(n);
      const blob = f.newBlob ?? f.oldBlob;
      return {
        ...f,
        generated: isGenerated(f.path),
        lineCount: f.newBlob ? (counts.get(f.newBlob) ?? 0) : 0,
        oldLineCount: f.oldBlob ? (counts.get(f.oldBlob) ?? 0) : 0,
        viewed: !!blob && viewed[f.path] === blob,
        fresh,
        hasFresh: inter.has(f.path),
      };
    });

    const cache = new Map<string, Map<string, FileDiff>>();
    const manifest = currentManifest(r)?.data ?? null;
    // Les noms affichés des agents viennent de leur participant (renommé à la fusion s'il le fallait).
    const named = <T extends { author: Actor }>(x: T): T => ({ ...x, author: { ...x.author, name: displayName(r, x.author) } });
    const threads: ThreadView[] = r.threads
      .filter((t) => !t.draft || same(t.author, me))
      .map((t) => ({
        ...named(t),
        comments: t.comments.filter((c) => !c.draft || same(c.author, me)).map(named),
        pos: this.position(t, rev, files, cache, manifest),
      }));

    const { threads: _t, viewed: _v, nextId: _n, manifests: _m, ...rest } = r;
    const review = { ...rest, author: named(r).author, rounds: r.rounds.map(named) };
    const d = this.drafts(r, me);
    const mv = this.manifestView(r, rev);
    const grouping = mv ? groupFiles(mv.current.data, mv.symbols, files) : null;
    return {
      me,
      review,
      summary: this.summary(r),
      files: fileViews,
      threads,
      commits: g.commitsBetween(this.root, rev.base, rev.head),
      since,
      drafts: d.threads.length + d.replies.length,
      manifest: mv,
      codeGroups: grouping?.groups ?? null,
      hiddenTests: grouping?.hiddenTests ?? [],
      participants: this.participantViews(r),
      publication: (() => {
        const pubs = publications(r);
        const pub = pubs.at(-1);
        return pub ? { uid: pub.uid, n: pubs.length, revision: pub.revision, review: pub.scope === "architecture" ? "architecture" : "code", at: pub.at } : null;
      })(),
    };
  }

  /** Manifeste courant reporté sur la révision `rev` : symboles, ancienneté, composants modifiés depuis. */
  manifestView(r: Review, rev: Revision): ManifestView | null {
    const current = currentManifest(r);
    if (!current) return null;
    const from = revisionOf(r, current.revision).head;
    let changes = new Map<string, FileDiff>();
    let touched: string[] = [];
    let behind = 0;
    // Sans les commits (revue importée), le manifeste s'affiche tel qu'envoyé.
    if (from !== rev.head && g.hasCommit(this.root, from) && g.hasCommit(this.root, rev.head)) {
      const diff = parseDiff(g.diff(this.root, from, rev.head, { context: 0 }));
      changes = new Map(diff.map((f) => [f.oldPath, f]));
      touched = [...new Set(diff.flatMap((f) => [f.path, f.oldPath]))];
      behind = g.countCommits(this.root, from, rev.head) ?? 0;
    }
    return {
      current,
      versions: r.manifests.length,
      behind,
      symbols: mapSymbols(current.data, changes),
      changedComponents: componentsTouched(current.data.components, touched),
    };
  }

  /** Position d'un fil dans la révision courante. Un fil ciblé n'a pas de lignes : seule compte l'existence de sa cible. */
  position(
    t: Thread,
    rev: Revision,
    files: FileDiff[],
    cache = new Map<string, Map<string, FileDiff>>(),
    manifest: Manifest | null = null,
  ): ThreadPosition {
    if (t.target) return { side: "new", path: "", start: 0, end: 0, outdated: false, missing: !targetExists(manifest, t.target) };
    const target = t.side === "new" ? rev.head : rev.base;
    const inDiff = (path: string) =>
      files.some((f) => (t.side === "new" ? f.path === path && f.status !== "deleted" : f.oldPath === path && f.status !== "added"));
    if (t.sha === target) return { side: t.side, path: t.path, start: t.start, end: t.end, outdated: false, missing: !inDiff(t.path) };
    const key = `${t.sha}..${target}`;
    let changes = cache.get(key);
    if (!changes) {
      changes = new Map(parseDiff(g.diff(this.root, t.sha, target, { context: 0 })).map((f) => [f.oldPath, f]));
      cache.set(key, changes);
    }
    // Le fichier a pu être renommé entre l'ancrage du fil et la révision courante.
    const change = changes.get(t.path);
    const path = change && change.status !== "deleted" ? change.path : t.path;
    const m = mapRange(change?.hunks ?? [], t.start, t.end);
    return { side: t.side, path, start: m.start, end: m.end, outdated: m.outdated, missing: !inDiff(path) };
  }
}
