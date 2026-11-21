import { reviewTypeOf } from "./manifest.ts";
import type { Actor, Participant, Review, ReviewerInfo, ReviewSummary, Round, Verdict } from "./model.ts";

/**
 * Règles de publication et d'approbation, sans accès à git : ce qui est publié, qui compte pour
 * l'approbation, quand la revue est prête pour la PR et quand l'humain doit trancher.
 */

/** Même auteur : par pid quand les deux sont des participants ; un agent participant n'est jamais un humain ; sinon par nom. */
export function sameActor(a: Actor, b: Actor): boolean {
  if (a.pid || b.pid) return a.pid === b.pid;
  return a.name === b.name;
}

/** Nom affiché d'un auteur : celui de son participant (renommé à la fusion s'il le fallait), sinon le nom écrit. */
export function nameIn(participants: Participant[] | undefined, a: Actor): string {
  return (a.pid && participants?.find((p) => p.pid === a.pid)?.name) || a.name;
}
export const displayName = (r: Pick<Review, "participants">, a: Actor) => nameIn(r.participants, a);
/** Clé de regroupement d'un auteur : son pid s'il en a un, jamais un nom qui peut se répéter. */
export const actorKey = (a: Actor) => (a.pid ? `pid:${a.pid}` : `name:${a.name}`);

export const ownerOf = (r: Review): Participant | null => r.participants?.find((p) => p.role === "owner") ?? null;
export const reviewersOf = (r: Review): Participant[] => (r.participants ?? []).filter((p) => p.role === "reviewer");

/** Publications de l'owner, dans l'ordre (un round owner = une publication). */
export function publications(r: Review): Round[] {
  const o = ownerOf(r);
  return o ? r.rounds.filter((x) => x.role === "author" && x.author.pid === o.pid) : [];
}

export const lastPublication = (r: Review): Round | null => publications(r).at(-1) ?? null;

/**
 * Publications qui comptent pour la limite de rounds : celles qui suivent le dernier « relancer les
 * revues ». Relancer à la limite donne à l'owner et à ses nouveaux reviewers une nouvelle série de
 * `maxRounds` publications, sinon la relance n'aurait aucun effet (l'humain devrait trancher à nouveau).
 */
export function limitedPublications(r: Review): number {
  const pubs = publications(r);
  return r.relaunchedAt ? pubs.filter((x) => x.at >= r.relaunchedAt!).length : pubs.length;
}

/** Révision publiée : celle de la dernière publication. Sans owner (revue créée depuis l'interface), la dernière révision. */
export function publishedRevision(r: Review): number {
  return lastPublication(r)?.revision ?? r.revisions[r.revisions.length - 1]!.n;
}

/** Révisions publiées, sans doublon, dans l'ordre. */
export function publishedRevisions(r: Review): number[] {
  return [...new Set(publications(r).map((x) => x.revision))].sort((a, b) => a - b);
}

/**
 * Un round compte pour la dernière publication s'il suit le dernier « relancer les revues » et :
 * - round d'un reviewer agent : il porte l'uid de cette publication (celle qu'il a relue) ;
 * - sinon (humain, round écrit avant ce champ) : il est arrivé après elle, porte sur sa révision (ou
 *   une plus récente : l'humain relit la dernière révision) et a sa portée. Un verdict sur une
 *   architecture ne vaut jamais pour le code, même arrivé par synchronisation après une publication
 *   du code sur la même tête.
 */
export function onLastPublication(r: Review, x: Round): boolean {
  if (r.relaunchedAt && x.at < r.relaunchedAt) return false;
  const pub = lastPublication(r);
  if (x.publication) return x.publication === pub?.uid;
  if (pub && r.rounds.indexOf(x) <= r.rounds.indexOf(pub)) return false;
  if (pub && (x.scope ?? "code") !== (pub.scope ?? "code")) return false;
  return x.revision >= publishedRevision(r);
}

/**
 * Le reviewer a rejoint avant la dernière relance : la relance que sa machine connaissait à son
 * arrivée (`knownRelaunch`, absente s'il n'y en avait pas) est plus ancienne. Jamais par `joinedAt` :
 * les horloges des machines de l'humain et du reviewer peuvent différer.
 */
export const beforeRelaunch = (r: Pick<Review, "relaunchedAt">, p: Participant) =>
  p.role === "reviewer" && !!r.relaunchedAt && (p.knownRelaunch ?? "") < r.relaunchedAt;

/** Un reviewer compte pour l'approbation : ni relancé, ni arrivé avant le dernier « relancer les revues ». */
export const counted = (r: Review, p: Participant) => p.stopped?.reason !== "relaunched" && !beforeRelaunch(r, p);

/** Dernier verdict de `match` sur la dernière publication ; « Commentaires » ne remplace pas un verdict. */
function lastVerdict(r: Review, match: (x: Round) => boolean): Verdict | null {
  let v: Verdict | null = null;
  for (const x of r.rounds) {
    if (x.role !== "reviewer" || !match(x) || !onLastPublication(r, x)) continue;
    if (x.verdict !== "comment" || v === null) v = x.verdict;
  }
  return v;
}

export function reviewerInfos(r: Review): ReviewerInfo[] {
  return reviewersOf(r).map((p) => ({
    pid: p.pid,
    name: p.name,
    state: p.stopped?.reason ?? "active",
    counted: counted(r, p),
    verdict: lastVerdict(r, (x) => x.author.pid === p.pid),
  }));
}

/**
 * Dernier verdict d'un humain (hors « Commentaires ») sur la dernière publication, avec son auteur.
 * Un verdict sur l'architecture (case « Revue d'architecture » de l'interface) ne vaut pas pour le code.
 */
function humanVerdict(r: Review): { verdict: Verdict; name: string } | null {
  let found: { verdict: Verdict; name: string } | null = null;
  for (const x of r.rounds) {
    if (x.role === "reviewer" && !x.author.agent && !x.author.pid && x.verdict !== "comment" && x.scope !== "architecture" && onLastPublication(r, x)) {
      found = { verdict: x.verdict, name: x.author.name };
    }
  }
  return found;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n > 1 ? many : one}`;
const names = (l: { name: string }[]) => l.map((x) => x.name).join(", ");

export interface Decision {
  ready: boolean;
  /** Pourquoi la revue n'est pas prête, en une ligne (null si elle l'est). */
  notReady: string | null;
  needsHuman: string | null;
  approvedBy: string[];
  reviewers: ReviewerInfo[];
}

/**
 * Prête pour la PR, sur la dernière publication (§5) :
 * 1. le dernier verdict humain l'emporte (`approve` : prête, `changes` : pas prête) ;
 * 2. sinon, au moins un reviewer, tous les reviewers comptés ont approuvé, aucun fil bloquant ni
 *    contesté ;
 * 3. dans tous les cas : la dernière publication est celle du code (un verdict sur une revue
 *    d'architecture ne vaut jamais pour le code), aucun commit non publié, et la branche contient
 *    encore la tête publiée (`headLost` : reset ou rebase depuis la publication).
 */
export function decide(
  r: Review,
  counts: { blocking: number; disputed: number; unpublished: number; headLost?: boolean },
): Decision {
  const reviewers = reviewerInfos(r);
  const human = humanVerdict(r);
  const approvedBy = [
    ...reviewers.filter((x) => x.counted && x.verdict === "approve").map((x) => x.name),
    ...(human?.verdict === "approve" ? [human.name] : []),
  ];
  const unpublished = counts.unpublished
    ? `${plural(counts.unpublished, "commit pas encore publié", "commits pas encore publiés")} par l'owner`
    : null;
  const open = r.state === "open";
  // Ce qui bloque dans tous les cas, même après une approbation humaine.
  const always: string[] = [];
  const last = lastPublication(r);
  if (last && last.scope === "architecture") always.push("la dernière publication est une revue d'architecture : publiez le code (review: \"code\")");
  if (counts.headLost) {
    const head = r.revisions.find((x) => x.n === publishedRevision(r))?.head.slice(0, 8) ?? "";
    always.push(`la branche ne contient plus la tête publiée (${head}, reset ou rebase depuis la publication) : publiez l'état actuel (lr publish)`);
  }
  if (unpublished) always.push(unpublished);
  if (human?.verdict === "approve") {
    const reasons = [...(open ? [] : ["la revue est fermée"]), ...always];
    return { ready: !reasons.length, notReady: reasons.length ? reasons.join(" ; ") : null, needsHuman: null, approvedBy, reviewers };
  }

  const reasons: string[] = [];
  if (!open) reasons.push("la revue est fermée");
  const active = reviewers.filter((x) => x.counted);
  if (human?.verdict === "changes") reasons.push(`${human.name} (humain) a demandé des changements`);
  else {
    if (!active.length) reasons.push("aucun reviewer");
    const waiting = active.filter((x) => x.verdict !== "approve");
    const stopped = waiting.filter((x) => x.state !== "active");
    const pending = waiting.filter((x) => x.state === "active");
    if (stopped.length) reasons.push(`${names(stopped)} ${stopped.length > 1 ? "ont" : "a"} arrêté sans approuver`);
    const changes = pending.filter((x) => x.verdict === "changes");
    const waitingFor = pending.filter((x) => x.verdict !== "changes");
    if (changes.length) reasons.push(`${names(changes)} ${changes.length > 1 ? "demandent" : "demande"} des changements`);
    if (waitingFor.length) reasons.push(`en attente de l'approbation de ${names(waitingFor)}`);
    if (counts.blocking) reasons.push(plural(counts.blocking, "fil bloquant", "fils bloquants"));
    if (counts.disputed) reasons.push(plural(counts.disputed, "fil contesté", "fils contestés"));
  }
  reasons.push(...always);

  let needsHuman: string | null = null;
  if (open) {
    const gaveUp = active.filter((x) => x.state !== "active" && x.verdict !== "approve");
    if (counts.disputed) needsHuman = `${plural(counts.disputed, "fil contesté", "fils contestés")} à arbitrer`;
    else if (gaveUp.length && human?.verdict !== "changes") {
      const why = (x: ReviewerInfo) => (x.state === "unreachable" ? `${x.name} est injoignable` : `${x.name} a arrêté`);
      needsHuman = `pas de consensus : ${gaveUp.map(why).join(", ")} sans approuver`;
    } else if (limitedPublications(r) >= r.maxRounds && reasons.length) needsHuman = `limite de ${r.maxRounds} publications atteinte`;
  }
  return { ready: !reasons.length, notReady: reasons.length ? reasons.join(" ; ") : null, needsHuman, approvedBy, reviewers };
}

/** Portée de la publication : celle du manifeste courant. */
export const publicationScope = (r: Review) => (reviewTypeOf(r.manifests.at(-1)?.data) === "architecture" ? "architecture" : undefined);

/**
 * Pourquoi la PR ne peut pas être créée d'ici alors que la règle d'approbation est satisfaite :
 * branche introuvable ou en retard sur la tête publiée (null sinon). La revue n'est alors pas
 * présentée comme prête (interface, compteur des projets).
 */
export function prBlocked(s: Pick<ReviewSummary, "branchMissing" | "branchBehind" | "state">): string | null {
  if (s.state !== "open") return null;
  if (s.branchMissing) return "la branche est introuvable, rattachez-la";
  if (s.branchBehind) return "la branche locale est en retard sur la tête publiée, mettez-la à jour";
  return null;
}

/** La revue est présentée comme prête pour la PR : la règle du §5, et une branche d'où la créer. */
export const shownReady = (s: Pick<ReviewSummary, "readyForPr" | "branchMissing" | "branchBehind" | "state">) => s.readyForPr && !prBlocked(s);
