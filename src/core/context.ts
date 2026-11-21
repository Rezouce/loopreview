import { displayName, lastPublication, onLastPublication, ownerOf, publications } from "./approval.ts";
import { ACTION_LABEL, KIND_LABEL, langOf, lineLabel, VERDICT_LABEL } from "./feedback.ts";
import { notifyLabel, type KeyRef } from "./keys.ts";
import { formatTarget, targetExists, targetLabel } from "./manifest.ts";
import type { ReviewSummary, ReviewType, Round, Thread, ThreadStatus } from "./model.ts";
import type { Reviews } from "./reviews.ts";
import { behindAdvice, STOP_LABEL } from "./agents.ts";

/**
 * Tout ce qu'un participant doit savoir, en un seul message (lr start-reviewing, lr resume) : état
 * de la revue, manifeste, révision publiée et commandes git pour la lire, fils non résolus, ce qui
 * est arrivé depuis son dernier envoi, et la commande suivante attendue.
 */

const STATUS_LABEL: Record<ThreadStatus, string> = { open: "ouvert", fixed: "corrigé selon l'owner", disputed: "contesté", resolved: "résolu" };
const short = (sha: string) => sha.slice(0, 8);
const fence = (s: string) => (s.includes("```") ? "~~~~" : "```");
/** Le Markdown d'un round, avec ses titres descendus de deux niveaux pour tenir sous une section. */
const demote = (md: string) => md.replace(/^(#{1,4}) /gm, "##$1 ");

export interface ContextThread {
  id: string;
  kind: Thread["kind"];
  status: ThreadStatus;
  author: string;
  /** Fil ouvert par le participant de ce contexte : lui seul (ou un humain) le résout ou le rouvre. */
  mine: boolean;
  /** Le dernier commentaire publié est de l'owner : il a répondu, le fil attend le reviewer. */
  answered: boolean;
  target?: string;
  label?: string;
  path: string;
  side: Thread["side"];
  line: number;
  endLine: number;
  outdated: boolean;
  missing: boolean;
  snippet: Thread["snippet"];
  comments: { author: string; body: string; action?: string; fixedIn?: string; suggestion?: string; at: string }[];
}

export interface ContextData {
  review: { id: number; uid: string; title: string; description: string; head: string; base: string; state: string };
  you: { role: "owner" | "reviewer"; name: string; pid: string; key: string; notify: string; stopped: string | null };
  summary: ReviewSummary;
  manifest: { version: number; revision: number; data: unknown } | null;
  /** La dernière publication de l'owner : son numéro (à renvoyer dans `publication`), sa révision et sa portée. */
  published: {
    publication: number;
    review: ReviewType;
    revision: number;
    head: string;
    mergeBase: string;
    lastReviewed: { revision: number; head: string } | null;
    commands: string[];
  };
  missingCommits: string | null;
  threads: ContextThread[];
  /** Owner : revues reçues depuis sa dernière publication. Reviewer : publications de l'owner depuis sa dernière revue. */
  rounds: { author: string; role: Round["role"]; verdict: Round["verdict"]; publication: number | null; revision: number; at: string; markdown: string }[];
  next: { text: string; command: string | null; file: string | null; example: unknown };
}

export interface AgentContext {
  markdown: string;
  data: ContextData;
}

export function buildContext(reviews: Reviews, ref: KeyRef): AgentContext {
  const r = ref.review;
  const p = ref.participant;
  const s = reviews.summary(r);
  const rev = r.revisions.find((x) => x.n === s.published) ?? r.revisions.at(-1)!;
  const mine = r.rounds.filter((x) => x.author.pid === p.pid);
  const myLast = p.role === "reviewer" ? mine.filter((x) => x.role === "reviewer").at(-1) : undefined;
  const lastRev = myLast ? r.revisions.find((x) => x.n === myLast.revision) : undefined;
  const lastReviewed = lastRev && lastRev.head !== rev.head ? { revision: lastRev.n, head: lastRev.head } : null;
  const commands = [
    `git diff ${rev.base}..${rev.head}`,
    ...(lastReviewed ? [`git diff ${lastReviewed.head}..${rev.head}`] : []),
    `git log --oneline ${rev.base}..${rev.head}`,
    `git show ${rev.head}:<chemin>`,
  ];

  const manifest = r.manifests.at(-1) ?? null;
  const owner = ownerOf(r);
  const place = reviews.placer(r, rev.n);
  const threads: ContextThread[] = r.threads
    .filter((t) => !t.draft && t.status !== "resolved")
    .map((t) => {
      const pos = place(t);
      return {
        id: `T${t.id}`,
        kind: t.kind,
        status: t.status,
        author: displayName(r, t.author),
        mine: t.author.pid === p.pid,
        answered: !!owner && t.comments.filter((c) => !c.draft).at(-1)?.author.pid === owner.pid,
        ...(t.target ? { target: formatTarget(t.target), label: targetLabel(t.target, manifest?.data) } : {}),
        path: pos.path,
        side: pos.side,
        line: pos.start,
        endLine: pos.end,
        outdated: pos.outdated,
        // Une cible absente du manifeste courant ; pour du code, la position suffit.
        missing: t.target ? !targetExists(manifest?.data, t.target) : false,
        snippet: t.snippet,
        comments: t.comments
          .filter((c) => !c.draft)
          .map((c) => ({
            author: displayName(r, c.author),
            body: c.body,
            ...(c.action ? { action: c.action } : {}),
            ...(c.fixedIn ? { fixedIn: c.fixedIn } : {}),
            ...(c.suggestion !== undefined ? { suggestion: c.suggestion } : {}),
            at: c.at,
          })),
      };
    });

  // Owner : revues reçues depuis sa dernière publication. Reviewer : publications depuis sa dernière revue.
  const pubs = publications(r);
  let rounds: Round[];
  if (p.role === "owner") {
    const last = lastPublication(r);
    const from = last ? r.rounds.indexOf(last) : -1;
    rounds = r.rounds.filter((x, i) => i > from && x.role === "reviewer");
  } else {
    const from = myLast ? r.rounds.indexOf(myLast) : -1;
    rounds = pubs.filter((x) => r.rounds.indexOf(x) > from);
  }
  const roundItems = rounds.map((x) => ({
    author: displayName(r, x.author),
    role: x.role,
    verdict: x.verdict,
    publication: x.role === "author" && pubs.includes(x) ? pubs.indexOf(x) + 1 : null,
    revision: x.revision,
    at: x.at,
    markdown: reviews.feedback(r, x),
  }));

  const published = {
    publication: pubs.length,
    review: (lastPublication(r)?.scope === "architecture" ? "architecture" : "code") as ReviewType,
    revision: rev.n,
    head: rev.head,
    mergeBase: rev.base,
    lastReviewed,
    commands,
  };
  const next =
    p.role === "owner"
      ? ownerNext(ref, s, threads, published.review)
      : reviewerNext(ref, threads, published.publication, mine.some((x) => x.role === "reviewer" && onLastPublication(r, x)));
  const data: ContextData = {
    review: { id: r.id, uid: r.uid, title: r.title, description: r.description, head: r.head, base: r.base, state: r.state },
    you: {
      role: p.role,
      name: p.name,
      pid: p.pid,
      key: ref.key,
      notify: notifyLabel(ref.local.notify),
      stopped: p.stopped ? STOP_LABEL[p.stopped.reason] : null,
    },
    summary: s,
    manifest: manifest ? { version: manifest.n, revision: manifest.revision, data: manifest.data } : null,
    published,
    missingCommits: reviews.missingCommits(r),
    threads,
    rounds: roundItems,
    next,
  };
  return { markdown: renderContext(data), data };
}

function verdictLabel(v: ReviewSummary["reviewers"][number]) {
  const state = v.state === "active" ? "actif" : STOP_LABEL[v.state];
  const verdict = v.verdict ? VERDICT_LABEL[v.verdict].toLowerCase() : "aucun verdict sur la dernière publication";
  return `${v.name} (${state}${v.counted ? "" : ", ne compte plus"}, ${verdict})`;
}

function renderContext(d: ContextData): string {
  const s = d.summary;
  const o: string[] = [];
  o.push(`# LoopReview · revue #${d.review.id} : ${d.review.title}`, "");
  o.push(`- Revue : #${d.review.id} · uid ${d.review.uid} · ${d.review.head} → ${d.review.base} · ${d.review.state === "open" ? "ouverte" : "fermée"}`);
  o.push(`- Vous : ${d.you.role} « ${d.you.name} »${d.you.stopped ? ` (ne relit plus : ${d.you.stopped})` : ""} · clé \`${d.you.key}\``);
  o.push(`- Contact : ${d.you.notify}`);
  o.push(
    `- Publications : ${s.round}/${s.maxRounds} · dernière : publication ${d.published.publication} (revue ${d.published.review}), ` +
      `révision ${d.published.revision} (${short(d.published.head)})`,
  );
  o.push(`- Prête pour la PR : ${s.readyForPr ? "oui" : `non (${s.notReady})`}`);
  o.push(`- Arbitrage humain : ${s.needsHuman ?? "aucun"}`);
  o.push(`- Reviewers : ${s.reviewers.length ? s.reviewers.map(verdictLabel).join(" ; ") : "aucun"}`);
  o.push(`- Commits pas encore publiés : ${s.unpublishedCommits}`);
  if (d.missingCommits) o.push(`- ${d.missingCommits}`);
  if (d.review.description) o.push("", d.review.description);

  o.push("", `## Manifeste`);
  if (d.manifest) {
    const json = JSON.stringify(d.manifest.data, null, 2);
    o.push("", `Version ${d.manifest.version}, envoyée à la révision ${d.manifest.revision}.`, "", `${fence(json)}json`, json, fence(json));
  } else o.push("", "Aucun manifeste.");

  o.push("", `## Code à relire : publication ${d.published.publication}, révision ${d.published.revision}`, "");
  o.push("Lisez le code de la révision publiée avec git, pas dans une copie de travail (elle peut être sur un autre commit) :", "");
  const notes = [
    "tout le diff de la revue",
    ...(d.published.lastReviewed ? [`ce qui a changé depuis votre dernière revue (révision ${d.published.lastReviewed.revision})`] : []),
    "les commits publiés",
    "un fichier à cette révision",
  ];
  o.push("```sh", ...d.published.commands.map((c, i) => `${c}   # ${notes[i]}`), "```");

  o.push("", `## Fils non résolus (${d.threads.length})`);
  if (!d.threads.length) o.push("", "Aucun.");
  for (const t of d.threads) {
    const where = t.label ?? `${t.path} ${lineLabel({ start: t.line, end: t.endLine, side: t.side })}`;
    o.push("", `### ${t.id} · ${where} · ${KIND_LABEL[t.kind]}${t.kind === "fix" ? " (bloquant)" : ""} · ${STATUS_LABEL[t.status]}`);
    if (t.target) o.push(`Cible : \`${t.target}\``);
    if (t.outdated) o.push("_Le code sous ce fil a changé depuis : l'extrait est celui de l'ancrage._");
    if (t.snippet.length) {
      const code = t.snippet.map((x) => x.text).join("\n");
      o.push(`${fence(code)}${langOf(t.path)}`, code, fence(code));
    }
    for (const c of t.comments) {
      const action = c.action ? ` [${ACTION_LABEL[c.action as keyof typeof ACTION_LABEL]}${c.fixedIn ? ` dans ${short(c.fixedIn)}` : ""}]` : "";
      o.push(`- **${c.author}**${action} : ${c.body.replace(/\n/g, "\n  ")}`);
      if (c.suggestion !== undefined) o.push(`  Modification proposée :`, `  ${fence(c.suggestion)}`, ...c.suggestion.split("\n").map((l) => `  ${l}`), `  ${fence(c.suggestion)}`);
    }
  }

  const title = d.you.role === "owner" ? "Revues reçues depuis votre dernière publication" : "Publications de l'owner depuis votre dernière revue";
  o.push("", `## ${title} (${d.rounds.length})`);
  if (!d.rounds.length) o.push("", "Aucune.");
  for (const x of d.rounds) o.push("", demote(x.markdown).trimEnd());

  o.push("", "## Prochaine étape", "", d.next.text);
  if (d.next.example !== null) {
    const json = JSON.stringify(d.next.example, null, 2);
    o.push("", `Exemple de ${d.next.file} :`, "", "```json", json, "```");
  }
  if (d.next.command) o.push("", "```sh", d.next.command, "```");
  return o.join("\n") + "\n";
}

/** Manifeste d'exemple : on reprend le manifeste courant et on change ce qu'il faut. */
const manifestExample = (review: ReviewType) =>
  review === "code"
    ? {
        version: 1,
        review: "code",
        summary: "Le manifeste courant ci-dessus, mis à jour pour le code.",
        components: ["… (ceux du manifeste courant)"],
        symbols: [
          {
            path: "src/fichier.ts", name: "fonction", line: 12, endLine: 40, summary: "Ce qu'elle fait.",
            tests: [{ path: "tests/fichier.test.ts", name: "nom du test", line: 5, endLine: 20, explanation: "Ce qu'il vérifie." }],
          },
        ],
      }
    : { version: 1, review: "architecture", summary: "Le manifeste courant ci-dessus, corrigé.", components: ["… (corrigés)"] };

function ownerNext(ref: KeyRef, s: ReviewSummary, threads: ContextThread[], review: ReviewType): ContextData["next"] {
  const k = ref.key;
  const r = ref.review;
  const arch = review === "architecture";
  if (r.state !== "open") return { text: "La revue est fermée. Pour la rouvrir :", command: `lr close --key ${k} --undo`, file: null, example: null };
  if (s.branchBehind) {
    const head = r.revisions.find((x) => x.n === s.published)!.head;
    return {
      text:
        `La branche locale ${r.head} est en retard sur la tête publiée : rien n'est perdu, mais lr publish et lr create-pr la refusent. ` +
        `${behindAdvice(head)} Pour rattraper :`,
      command: `git merge --ff-only ${head}`,
      file: null,
      example: null,
    };
  }
  if (s.readyForPr) return { text: "La revue est prête pour la PR. Créez-la (la branche doit être poussée) :", command: `lr create-pr --key ${k}`, file: null, example: null };
  if (s.needsHuman) {
    return {
      text: `Arbitrage humain nécessaire : ${s.needsHuman}. Ne relancez rien : l'humain décide dans l'interface (lr serve). Pour revoir l'état ensuite :`,
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
  // À traiter : les fils ouverts où l'owner n'a pas encore répondu (une question répondue attend le reviewer).
  const toAnswer = threads.filter((t) => t.status === "open" && !t.answered);
  const counted = s.reviewers.filter((x) => x.counted);
  const archApproved = arch && counted.length > 0 && counted.every((x) => x.verdict === "approve");
  const replies = toAnswer.slice(0, 3).map((t, i) =>
      i === 0
        ? arch
          ? { thread: t.id, action: "fixed", body: "Ce qui a changé dans le manifeste." }
          : { thread: t.id, action: "fixed", commit: "<sha du correctif>", body: "Ce qui a été corrigé." }
        : i === 1
          ? { thread: t.id, action: "dispute", body: "Pourquoi ce n'est pas à corriger." }
          : { thread: t.id, body: "Réponse à la question." },
    );
  if (toAnswer.length && !archApproved) {
    return {
      text: arch
        ? "Revue d'architecture : traitez chaque fil ouvert (corrigez le manifeste, contestez en expliquant pourquoi, ou répondez), " +
          "puis republiez l'architecture corrigée en un seul appel, avec le manifeste complet (review: \"architecture\") :"
        : "Traitez chaque fil ouvert : corrigez et committez, ou contestez en expliquant pourquoi, ou répondez à une question. " +
          "Puis publiez tout en un seul appel (vos commits sont publiés avec) :",
      command: `lr publish --key ${k} --file reponse.json`,
      file: "reponse.json",
      example: arch
        ? { manifest: manifestExample("architecture"), replies, message: "Architecture corrigée." }
        : { replies, message: "Ce que contient cette publication." },
    };
  }
  if (!s.reviewers.some((x) => x.counted && x.state === "active")) {
    return {
      text: "Aucun reviewer actif : lancez-en un ou plusieurs (des subagents), chacun avec sa commande. Un subagent éphémère prend --notify owner.",
      command: `lr start-reviewing ${r.uid} --notify owner`,
      file: null,
      example: null,
    };
  }
  if (arch) {
    if (archApproved) {
      return {
        text:
          "L'architecture est approuvée. Implémentez-la et committez, puis publiez la revue du code : un manifeste " +
          "review: \"code\" (le manifeste courant, avec les symboles et leurs tests). Sans ce manifeste, " +
          "une publication redemanderait une revue d'architecture.",
        command: `lr publish --key ${k} --file code.json`,
        file: "code.json",
        example: {
          manifest: manifestExample("code"),
          ...(toAnswer.length ? { replies: replies.map((x) => ({ thread: x.thread, body: "Réponse." })) } : {}),
          message: "Le code de l'architecture approuvée.",
        },
      };
    }
    if (counted.some((x) => x.verdict === "changes")) {
      return {
        text: "Des changements d'architecture sont demandés : corrigez le manifeste, puis republiez l'architecture (review: \"architecture\") :",
        command: `lr publish --key ${k} --file architecture.json`,
        file: "architecture.json",
        example: { manifest: manifestExample("architecture"), message: "Architecture corrigée." },
      };
    }
    return {
      text:
        "Revue d'architecture en cours : attendez les avis des reviewers (vous serez prévenu). Vous pouvez continuer à coder : " +
        "vos commits ne sont pas relus avant la publication du code (review: \"code\"). Sans nouvelle, l'état complet est ici :",
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
  if (s.unpublishedCommits || s.publishedHeadLost) {
    return {
      text: s.publishedHeadLost
        ? "La branche ne contient plus la tête publiée (reset ou rebase) : ce que les reviewers ont relu n'est plus ce que la PR contiendrait. Publiez l'état actuel :"
        : `${s.unpublishedCommits} commit(s) pas encore publiés : les reviewers ne les voient pas. Publiez-les quand ils sont prêts :`,
      command: `lr publish --key ${k} --file publication.json`,
      file: "publication.json",
      example: { message: "Ce que contient cette publication." },
    };
  }
  return {
    text: "Attendez les revues : vous serez prévenu sur votre contact. Sans nouvelle, l'état complet est ici :",
    command: `lr resume --key ${k}`,
    file: null,
    example: null,
  };
}

function reviewerNext(ref: KeyRef, threads: ContextThread[], publication: number, reviewed: boolean): ContextData["next"] {
  const k = ref.key;
  if (ref.participant.stopped) return { text: "Vous ne relisez plus cette revue : votre clé n'accepte plus que lr resume.", command: null, file: null, example: null };
  if (ref.review.state !== "open") return { text: "La revue est fermée : rien à relire.", command: null, file: null, example: null };
  if (reviewed) {
    return {
      text:
        `Votre revue de la publication ${publication} est envoyée. Attendez la prochaine publication de l'owner (vous serez prévenu), ` +
        `ou relisez l'état avec lr resume. Pour arrêter de relire : lr stop-reviewing --key ${k}.`,
      command: `lr resume --key ${k}`,
      file: null,
      example: null,
    };
  }
  // Seuls vos fils se résolvent ou se rouvrent : l'exemple n'en propose pas d'autres.
  const mine = threads.filter((t) => t.mine && (t.status === "fixed" || t.status === "disputed"));
  const replies = mine
    .slice(0, 2)
    .map((t, i) => (i === 0 ? { thread: t.id, action: "resolve", body: "Le correctif convient." } : { thread: t.id, action: "reopen", body: "Toujours là : …" }));
  return {
    text:
      `Relisez la publication ${publication} (commandes git ci-dessus), puis envoyez toute votre revue en un seul appel. ` +
      "`publication` est celle de ce contexte : vos lignes et vos cibles s'y rapportent. `verdict` : approve, changes ou comment " +
      "(approve seulement sur la dernière publication). `kind` : fix (bloquant), suggest, question, nit, praise. " +
      "Vous ne résolvez (resolve) ou ne rouvrez (reopen) que vos propres fils ; une simple réponse est possible sur tous.",
    command: `lr publish --key ${k} --file revue.json`,
    file: "revue.json",
    example: {
      publication,
      verdict: "changes",
      body: "Résumé de votre revue.",
      comments: [
        { path: "src/fichier.ts", line: 12, endLine: 14, kind: "fix", body: "Ce qui ne va pas et pourquoi." },
        { target: "@summary", kind: "question", body: "Question sur le manifeste." },
      ],
      ...(replies.length ? { replies } : {}),
    },
  };
}
