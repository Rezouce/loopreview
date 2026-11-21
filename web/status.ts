import { prBlocked, shownReady } from "../src/core/approval.ts";
import type { Actor, ParticipantView, ReviewView, RoundScope, ThreadView, Verdict } from "../src/core/model.ts";
import type { LinkCandidates } from "./api.ts";
import { avatar, VERDICT_CLASS, VERDICT_LABEL } from "./ui.ts";
import { ago, esc, plural } from "./util.ts";

/**
 * État de la revue côté agents, en fonctions pures : panneau des participants, son résumé compact,
 * bandeaux (branche, commits non publiés, owner injoignable, prête pour la PR) et décision humaine.
 * Les textes ne citent que des commandes qui existent (lr publish, lr resume --key, lr create-pr --key).
 */

export type StatusView = Pick<ReviewView, "me" | "summary" | "participants" | "publication" | "drafts"> & {
  review: Pick<ReviewView["review"], "id" | "state" | "head" | "base" | "revisions">;
};

const short = (sha: string) => sha.slice(0, 8);

const STATE_LABEL: Record<ParticipantView["state"], string> = {
  active: "actif",
  stopped: "arrêté",
  unreachable: "injoignable",
  relaunched: "relancé",
};
const STATE_CLASS: Record<ParticipantView["state"], string> = { active: "k-ok", stopped: "", unreachable: "k-fix", relaunched: "k-warn" };

/** État affiché : un owner dont la dernière notification a échoué est injoignable (il ne s'arrête jamais). */
export const shownState = (p: ParticipantView): ParticipantView["state"] => (p.role === "owner" && p.lastError ? "unreachable" : p.state);

/** Couleur du point d'un participant dans le résumé compact : son verdict, sinon son état. */
export function participantTone(p: ParticipantView): "ok" | "fix" | "info" | "off" {
  if (shownState(p) === "unreachable") return "fix";
  if (p.state !== "active" || !p.counted) return "off";
  if (p.role === "owner") return "info";
  if (p.verdict === "approve") return "ok";
  if (p.verdict === "changes") return "fix";
  return "info";
}

/** Une ligne de texte par participant (infobulle du résumé compact, lecteurs d'écran). */
export function participantLine(p: ParticipantView): string {
  const bits = [p.role === "owner" ? "owner" : "reviewer", STATE_LABEL[shownState(p)]];
  if (p.role === "reviewer") bits.push(p.verdict ? VERDICT_LABEL[p.verdict].toLowerCase() : "pas de verdict sur la dernière publication");
  if (p.role === "reviewer" && !p.counted && p.state !== "relaunched") bits.push("ne compte plus");
  if (!p.here) bits.push("sa clé est sur une autre machine");
  return `${p.name} : ${bits.join(", ")}`;
}

/** Résumé compact, visible depuis tous les onglets : un avatar par participant, avec la couleur de son verdict. */
export function participantChipsHTML(v: StatusView): string {
  if (!v.participants.length) return "";
  const title = v.participants.map(participantLine).join("\n");
  return `<button class="pchips" data-act="tab" data-tab="activity" title="${esc(title)}" aria-label="Participants : ${esc(v.participants.map(participantLine).join(" ; "))}">${v.participants
    .map((p) => `<span class="pchip t-${participantTone(p)}">${avatar({ name: p.name, agent: true }, true)}</span>`)
    .join("")}</button>`;
}

/** Pastilles d'alerte du bandeau du haut : elles mènent à l'onglet Activité, où sont les bandeaux complets. */
export function alertPillsHTML(v: StatusView): string {
  const s = v.summary;
  if (v.review.state !== "open") return "";
  const pill = (cls: string, text: string, title: string) =>
    `<button class="pill ${cls}" data-act="tab" data-tab="activity" title="${esc(title)}">${esc(text)}</button>`;
  return [
    s.branchMissing ? pill("k-fix", "branche introuvable", `La branche ${v.review.head} n'existe plus ici : rattachez la revue à une branche locale.`) : "",
    s.publishedHeadLost ? pill("k-fix", "tête publiée perdue", "La branche ne contient plus ce qui a été relu.") : "",
    !s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits > 0
      ? pill("k-info", `${s.unpublishedCommits} non publié${s.unpublishedCommits > 1 ? "s" : ""}`, unpublishedText(s.unpublishedCommits))
      : "",
  ].join("");
}

const unpublishedText = (n: number) => `${plural(n, "commit pas encore publié", "commits pas encore publiés")} par l'owner`;

/** Panneau des participants (onglet Activité). */
export function participantsHTML(v: StatusView): string {
  if (!v.participants.length) return "";
  const rows = v.participants.map((p) => {
    // Déjà échappées : chaque note est du HTML.
    const notes: string[] = [];
    if (p.role === "owner" && v.publication) {
      notes.push(esc(`publication ${v.publication.n} (revue ${v.publication.review}) · révision ${v.publication.revision} · ${ago(v.publication.at)}`));
    }
    if (p.role === "reviewer" && !p.counted && p.state !== "relaunched") notes.push("arrivé avant la relance : ne compte plus");
    if (p.state !== "active" && p.stoppedAt) notes.push(esc(`${STATE_LABEL[p.state]} ${ago(p.stoppedAt)}`));
    if (p.relayed) notes.push("subagent : ses notifications passent par l'owner");
    if (!p.here) notes.push("sa clé est sur une autre machine : il y est prévenu par lr sync");
    if (p.lastError) notes.push(`<span class="minus">contact injoignable : ${esc(p.lastError.error)}${p.lastError.at ? ` · ${ago(p.lastError.at)}` : ""}</span>`);
    const verdict =
      p.role === "owner"
        ? ""
        : p.verdict
          ? `<span class="pill ${VERDICT_CLASS[p.verdict]}">${VERDICT_LABEL[p.verdict]}</span>`
          : '<span class="mut">pas de verdict sur la dernière publication</span>';
    return `<div class="part"><div class="pl1">${avatar({ name: p.name, agent: true }, true)}<b>${esc(p.name)}</b><span class="tag">${p.role}</span>
      <span class="pill ${STATE_CLASS[shownState(p)]}">${STATE_LABEL[shownState(p)]}</span>${verdict}</div>
      ${notes.length ? `<div class="pl2">${notes.join(" · ")}</div>` : ""}</div>`;
  });
  const n = v.publication?.n;
  return `<div class="card"><h2>Participants${n ? ` <span class="c">verdicts sur la publication ${n}</span>` : ""}</h2><div class="parts">${rows.join("")}</div></div>`;
}

/**
 * Raisons de `notReady` qui ne sont pas déjà dans un bandeau (commits non publiés, tête publiée
 * perdue, revue fermée) : le bandeau « Approuvée, mais pas prête » ne les répète pas.
 */
export function otherReasons(v: StatusView): string[] {
  const s = v.summary;
  return (s.notReady ?? "")
    .split(" ; ")
    .filter(Boolean)
    .filter((x) => !/commits? pas encore publiés? par l'owner$/.test(x))
    .filter((x) => !x.startsWith("la branche ne contient plus la tête publiée"))
    .filter((x) => x !== "la revue est fermée");
}

/** Même règle que le serveur (compteur « prêtes » de la liste des projets). */
export { prBlocked, shownReady };

/** Tête publiée (celle de la dernière publication de l'owner). */
const publishedHead = (v: StatusView) => v.review.revisions.find((x) => x.n === v.summary.published)?.head ?? "";

export interface BannerOptions {
  /** Branches proposées pour rattacher une revue dont la branche a disparu (null : en chargement). */
  link: LinkCandidates | null;
  linkError: string | null;
  busy: boolean;
}

/**
 * Bandeaux de l'onglet Activité, dans un ordre stable : branche introuvable, tête publiée perdue,
 * branche en retard, commits non publiés (sans objet quand la branche a disparu : compté sur sa
 * dernière révision connue), owner injoignable, puis prête pour la PR (ou approuvée
 * mais pas prête). L'arbitrage humain a sa propre carte (`decisionHTML`).
 */
export function bannersHTML(v: StatusView, o: BannerOptions): string[] {
  const s = v.summary;
  const out: string[] = [];
  const open = v.review.state === "open";
  const banner = (color: string, title: string, text: string, extra = "") =>
    `<div class="banner" style="--kc:var(--${color})"><b>${title}</b><span>${text}</span>${extra}</div>`;
  if (open && s.branchMissing) out.push(linkBannerHTML(v, o));
  const head = publishedHead(v);
  const pub = v.publication ? `la publication ${v.publication.n}` : "la dernière publication";
  if (open && s.publishedHeadLost) {
    out.push(
      banner(
        "destructive",
        "La branche ne contient plus ce qui a été relu",
        `${esc(v.review.head)} a été réécrite (reset ou rebase) depuis ${pub} : son commit <code class="mono">${esc(short(head))}</code> n'y est plus. ` +
          `Les verdicts portent sur un code que la PR ne contiendrait pas : l'owner doit publier l'état actuel (<code class="mono">lr publish</code>).`,
      ),
    );
  }
  if (open && s.branchBehind) {
    out.push(
      banner(
        "warning",
        "Branche locale en retard",
        `${esc(v.review.head)} n'a pas encore le commit publié <code class="mono">${esc(short(head))}</code> : rien n'est perdu, mais la PR ne peut pas être créée d'ici. ` +
          `Mettez la branche à jour : <code class="mono">git merge --ff-only ${esc(short(head))}</code> (ou <code class="mono">git pull</code>).`,
      ),
    );
  }
  if (open && !s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits > 0) {
    out.push(
      banner(
        "info",
        esc(unpublishedText(s.unpublishedCommits)),
        `Ils ne sont ni notifiés ni relus tant que l'owner ne les publie pas (<code class="mono">lr publish</code>) : la revue ne peut pas être prête avant.`,
      ),
    );
  }
  // La dernière notification vers l'owner a échoué : il ne sait pas qu'une revue l'attend.
  if (s.ownerUnreachable) {
    const when = s.ownerUnreachable.at ? ` · ${ago(s.ownerUnreachable.at)}` : "";
    out.push(
      banner(
        "destructive",
        "L'owner n'a pas pu être prévenu",
        `${esc(s.ownerUnreachable.error)}${when}. Le prochain événement réessaiera ; l'owner peut aussi reprendre avec <code class="mono">lr resume --key &lt;clé&gt;</code>.`,
      ),
    );
  }
  const blocked = prBlocked(s);
  if (s.readyForPr && blocked) {
    // Approuvée, mais la PR partirait d'une branche absente ou en retard : pas de bouton.
    out.push(banner("info", "Approuvée", `par ${esc(s.approvedBy.join(", "))}, mais la PR ne peut pas être créée d'ici : ${esc(blocked)} (voir ci-dessus).`));
  } else if (s.readyForPr) {
    out.push(
      banner(
        "success",
        "Prête pour la PR",
        `Approuvée par ${esc(s.approvedBy.join(", "))}. Créez-la d'ici, ou l'owner avec <code class="mono">lr create-pr --key &lt;clé&gt;</code>.`,
        `<span class="sp"></span><button class="btn sm pri" data-act="pr-open" ${o.busy ? "disabled" : ""}>Créer la PR…</button>`,
      ),
    );
  } else if (s.approvedBy.length) {
    // La raison vient de la règle d'approbation (summary.notReady), sans ce qu'un bandeau dit déjà.
    const rest = otherReasons(v);
    out.push(banner("info", "Approuvée", `par ${esc(s.approvedBy.join(", "))}, mais pas encore prête${rest.length ? ` : ${esc(rest.join(" ; "))}` : " (voir ci-dessus)"}.`));
  }
  return out;
}

/** Bandeau d'une revue dont la branche a disparu : choisir la branche locale qui la remplace. */
function linkBannerHTML(v: StatusView, o: BannerOptions): string {
  const intro = `La branche <span class="br">${esc(v.review.head)}</span> n'existe plus ici (supprimée ou renommée). Rattachez la revue à la branche locale qui la remplace : elle la suivra désormais.`;
  let form: string;
  if (o.linkError) form = `<span class="minus">${esc(o.linkError)}</span>`;
  else if (!o.link) form = '<span class="mut">Chargement des branches…</span>';
  else {
    const usable = o.link.branches.filter((b) => b.takenBy === null);
    form = usable.length
      ? `<select class="lsel" id="link-branch" aria-label="Branche locale">${o.link.branches
          .map(
            (b) =>
              `<option value="${esc(b.name)}"${b.takenBy !== null ? " disabled" : ""}>${esc(b.name)}${b.contains ? " · contient la tête publiée" : ""}${b.takenBy !== null ? ` · suivie par #${b.takenBy}` : ""}</option>`,
          )
          .join("")}</select><button class="btn sm pri" data-act="link" ${o.busy ? "disabled" : ""}>Rattacher</button>`
      : '<span class="mut">Aucune branche locale disponible : récupérez-la (<code class="mono">git fetch</code>, puis <code class="mono">git switch &lt;branche&gt;</code>) et rechargez.</span>';
  }
  return `<div class="banner wrap" style="--kc:var(--destructive)"><b>Branche introuvable</b><span>${intro}</span><div class="lform">${form}</div></div>`;
}

/** Ce que ferait « Approuver », ou pourquoi c'est impossible. */
export function approveEffect(v: StatusView): { ok: boolean; text: string } {
  const s = v.summary;
  const pub = v.publication;
  if (!pub) return { ok: false, text: "Aucune publication de l'owner à approuver." };
  if (pub.review === "architecture") {
    return { ok: false, text: "La dernière publication est une revue d'architecture : une approbation humaine n'y vaut pas pour le code. L'owner doit publier le code." };
  }
  if (v.drafts) return { ok: false, text: `Vous avez ${plural(v.drafts, "brouillon")} : envoyez-les avec votre revue ou supprimez-les avant d'approuver.` };
  const blockers = [
    ...(s.publishedHeadLost ? ["la branche ne contient plus la tête publiée"] : []),
    ...(!s.branchMissing && !s.publishedHeadLost && s.unpublishedCommits ? [unpublishedText(s.unpublishedCommits)] : []),
  ];
  if (blockers.length) return { ok: true, text: `Votre approbation vaudra pour la publication ${pub.n}, mais la revue ne sera pas prête : ${blockers.join(" ; ")}.` };
  const blocked = prBlocked(s);
  if (blocked) return { ok: true, text: `La publication ${pub.n} (révision ${pub.revision}) sera approuvée, mais la PR ne pourra pas être créée d'ici : ${blocked}. L'owner est prévenu.` };
  return { ok: true, text: `La publication ${pub.n} (révision ${pub.revision}) est approuvée et la revue devient prête pour la PR, quels que soient les fils ouverts. L'owner est prévenu.` };
}

/**
 * Carte de décision humaine. Mise en avant quand les agents attendent l'humain (`needsHuman`), et
 * proposée aussi quand la revue n'est simplement pas encore prête : l'humain peut trancher sans
 * attendre (approuver tout de suite, ou relancer des reviewers qui tournent en rond).
 */
export function decisionHTML(v: StatusView, busy: boolean): string {
  const s = v.summary;
  if (v.review.state !== "open" || !v.publication || s.readyForPr) return "";
  const urgent = !!s.needsHuman;
  const a = approveEffect(v);
  const title = urgent ? "Arbitrage humain nécessaire" : "Trancher sans attendre les agents";
  const why = urgent
    ? `${esc(s.needsHuman!)}. Les agents s'arrêtent ici : à vous de décider.`
    : `Pas encore prête : ${esc(s.notReady ?? "")}. Vous pouvez trancher maintenant.`;
  return `<div class="card decide${urgent ? " urgent" : ""}" style="--kc:var(--${urgent ? "warning" : "border"})"><h2>${title}</h2>
    <p class="dwhy">${why}</p>
    <div class="dopts">
      <div class="dopt"><button class="btn${urgent ? " pri" : ""}" data-act="approve" ${a.ok && !busy ? "" : "disabled"}>Approuver</button><span class="mut">${esc(a.text)}</span></div>
      <div class="dopt"><button class="btn" data-act="relaunch" ${busy ? "disabled" : ""}>Relancer les revues…</button><span class="mut">Les verdicts actuels ne comptent plus, les reviewers qui relisent s'arrêtent, et la limite de rounds repart de zéro. L'owner est prévenu pour lancer de nouveaux reviewers.</span></div>
    </div></div>`;
}

/** Ce que fait le bouton d'envoi : son libellé, le verdict et la portée envoyés, sans fenêtre de confirmation. */
export interface SendPlan {
  label: string;
  verdict?: Verdict;
  scope?: RoundScope;
}

/**
 * Bouton d'envoi d'une revue. L'auteur envoie ses réponses. Un relecteur qui a des commentaires en
 * brouillon (nouveaux fils, ou réponses autres que « résolu ») demande des changements ; sans
 * commentaire, il approuve (en envoyant ses éventuels « résolu »). Si l'auteur attend un avis sur
 * l'architecture, le verdict porte sur elle.
 */
export function sendPlan(o: { author: boolean; archRequested: boolean; threads: ThreadView[]; me: Actor }): SendPlan {
  if (o.author) return { label: "Envoyer la réponse" };
  const mine = (a: Actor) => a.name === o.me.name;
  const commented = o.threads.some((t) => (t.draft && mine(t.author)) || t.comments.some((c) => c.draft && mine(c.author) && c.action !== "resolve"));
  const scope: RoundScope | undefined = o.archRequested ? "architecture" : undefined;
  if (commented) return { label: scope ? "Envoyer la revue d'architecture" : "Envoyer la revue", verdict: "changes", scope };
  return { label: scope ? "Approuver l'architecture" : "Approuver la revue", verdict: "approve", scope };
}
