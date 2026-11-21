import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_NAMES, COMMAND_OPTIONS, COMMON_OPTIONS } from "../src/cli/main.ts";
import type { ParticipantView, ReviewSummary, ThreadView } from "../src/core/model.ts";
import {
  alertPillsHTML, approveEffect, bannersHTML, decisionHTML, otherReasons, participantChipsHTML, participantsHTML, participantTone, prBlocked, sendPlan, shownReady,
  type StatusView,
} from "../web/status.ts";

const summary = (o: Partial<ReviewSummary> = {}): ReviewSummary => ({
  id: 1,
  uid: "aaaaaaaaaa",
  title: "Export CSV",
  base: "main",
  head: "feat/csv",
  author: { name: "owner", agent: true, pid: "pppppppppp" },
  state: "open",
  revision: 2,
  published: 1,
  unpublishedCommits: 0,
  publishedHeadLost: false,
  branchBehind: false,
  round: 1,
  maxRounds: 5,
  counts: { open: 0, fixed: 0, disputed: 0, resolved: 0 },
  blocking: 0,
  approvedBy: [],
  needsHuman: null,
  readyForPr: false,
  notReady: "en attente de l'approbation de reviewer 1",
  owner: { pid: "pppppppppp", name: "owner" },
  ownerUnreachable: null,
  reviewers: [],
  architecture: { state: "none", by: [] },
  updatedAt: "2026-11-20T10:00:00.000Z",
  lastActivity: null,
  branchMissing: false,
  ...o,
});

const participant = (o: Partial<ParticipantView>): ParticipantView => ({
  pid: "rrrrrrrrrr",
  role: "reviewer",
  name: "reviewer 1",
  joinedAt: "2026-11-20T10:00:00.000Z",
  state: "active",
  stoppedAt: null,
  counted: true,
  verdict: null,
  here: true,
  relayed: false,
  lastError: null,
  ...o,
});

const view = (o: { summary?: Partial<ReviewSummary>; participants?: ParticipantView[]; drafts?: number; architecture?: boolean; state?: "open" | "closed" } = {}): StatusView => ({
  me: { name: "Humain Test", agent: false },
  summary: summary({ state: o.state ?? "open", ...o.summary }),
  participants: o.participants ?? [participant({ role: "owner", name: "owner", pid: "pppppppppp" }), participant({})],
  publication: { uid: "pubpubpub1", n: 1, revision: 1, review: o.architecture ? "architecture" : "code", at: "2026-11-20T10:00:00.000Z" },
  drafts: o.drafts ?? 0,
  review: {
    id: 1,
    state: o.state ?? "open",
    head: "feat/csv",
    base: "main",
    revisions: [
      { n: 1, head: "1111111111aaaaaaaaaa", base: "0000", at: "" },
      { n: 2, head: "2222222222bbbbbbbbbb", base: "0000", at: "" },
    ],
  },
});

const noLink = { link: null, linkError: null, busy: false };
const titles = (list: string[]) => list.map((h) => /<b>(.*?)<\/b>/.exec(h)?.[1]);

describe("interface : bandeaux de l'état de la revue", () => {
  it("garde un ordre stable et ne répète pas dans « Approuvée » ce qu'un bandeau dit déjà", () => {
    const v = view({
      summary: {
        unpublishedCommits: 2,
        ownerUnreachable: { at: "", error: "réponse HTTP 503" },
        approvedBy: ["reviewer 1"],
        notReady: "en attente de l'approbation de reviewer 2 ; 2 commits pas encore publiés par l'owner",
      },
    });
    const b = bannersHTML(v, noLink);
    expect(titles(b)).toEqual(["2 commits pas encore publiés par l&#39;owner", "L'owner n'a pas pu être prévenu", "Approuvée"]);
    expect(b[0]).toContain("lr publish");
    expect(b[2]).toContain("en attente de l&#39;approbation de reviewer 2.");
    expect(b[2]).not.toContain("commits pas encore");
    expect(otherReasons(v)).toEqual(["en attente de l'approbation de reviewer 2"]);
  });

  it("explique une tête publiée perdue sans compter de commits non publiés, et une branche en retard", () => {
    const lost = bannersHTML(view({ summary: { publishedHeadLost: true, unpublishedCommits: 3 } }), noLink);
    expect(titles(lost)).toEqual(["La branche ne contient plus ce qui a été relu"]);
    expect(lost[0]).toContain("reset ou rebase");
    expect(lost[0]).toContain("11111111");
    const behind = bannersHTML(view({ summary: { branchBehind: true } }), noLink);
    expect(titles(behind)).toEqual(["Branche locale en retard"]);
    expect(behind[0]).toContain("git merge --ff-only 11111111");
  });

  it("propose « Créer la PR » quand la revue est prête", () => {
    const b = bannersHTML(view({ summary: { readyForPr: true, notReady: null, approvedBy: ["Humain Test"] } }), noLink);
    expect(titles(b)).toEqual(["Prête pour la PR"]);
    expect(b[0]).toContain('data-act="pr-open"');
    expect(b[0]).toContain("lr create-pr --key &lt;clé&gt;");
  });

  it("ne présente pas comme prête une revue dont la branche est introuvable ou en retard", () => {
    const ready = { readyForPr: true, notReady: null, approvedBy: ["Humain Test"] };
    for (const [extra, first, why] of [
      [{ branchMissing: true }, "Branche introuvable", "la branche est introuvable"],
      [{ branchBehind: true }, "Branche locale en retard", "en retard sur la tête publiée"],
    ] as const) {
      const v = view({ summary: { ...ready, ...extra } });
      const b = bannersHTML(v, noLink);
      expect(titles(b)).toEqual([first, "Approuvée"]);
      expect(b.join("")).not.toContain('data-act="pr-open"');
      expect(b[1]).toContain("la PR ne peut pas être créée d'ici");
      expect(b[1]).toContain(why);
      expect(shownReady(v.summary)).toBe(false);
      expect(approveEffect(v).text).toContain("la PR ne pourra pas être créée d'ici");
    }
    expect(shownReady(view({ summary: ready }).summary)).toBe(true);
    expect(prBlocked(summary())).toBeNull();
  });

  it("propose les branches locales d'une revue dont la branche a disparu, sans celles déjà suivies", () => {
    // Les commits non publiés, comptés sur la dernière révision connue, ne font pas un second bandeau.
    const v = view({ summary: { branchMissing: true, unpublishedCommits: 1 } });
    expect(bannersHTML(v, noLink)).toHaveLength(1);
    expect(bannersHTML(v, noLink)[0]).toContain("Chargement des branches");
    const html = bannersHTML(v, {
      link: { branches: [{ name: "feat/csv-v2", contains: true, takenBy: null }, { name: "autre", contains: false, takenBy: 4 }], current: "main" },
      linkError: null,
      busy: false,
    })[0]!;
    expect(html).toContain('<option value="feat/csv-v2">feat/csv-v2 · contient la tête publiée</option>');
    expect(html).toContain('<option value="autre" disabled>autre · suivie par #4</option>');
    expect(html).toContain('data-act="link"');
    const none = bannersHTML(v, { link: { branches: [], current: null }, linkError: null, busy: false })[0]!;
    expect(none).toContain("Aucune branche locale disponible");
    expect(bannersHTML(view({ summary: { branchMissing: true }, state: "closed" }), noLink)).toEqual([]);
  });

  it("montre des pastilles d'alerte qui mènent à l'onglet Activité", () => {
    expect(alertPillsHTML(view({ summary: { unpublishedCommits: 2 } }))).toContain(">2 non publiés</button>");
    expect(alertPillsHTML(view({ summary: { unpublishedCommits: 2, branchMissing: true } }))).toMatch(/^<button[^>]*>branche introuvable<\/button>$/);
    expect(alertPillsHTML(view())).toBe("");
  });
});

describe("interface : décision humaine", () => {
  it("met la décision en avant quand les agents attendent l'humain", () => {
    const html = decisionHTML(view({ summary: { needsHuman: "pas de consensus : reviewer 1 a arrêté sans approuver" } }), false);
    expect(html).toContain("Arbitrage humain nécessaire");
    expect(html).toContain("urgent");
    expect(html).toMatch(/data-act="approve"\s*>/);
    expect(html).toContain('data-act="relaunch"');
  });

  it("la propose aussi sans arbitrage, mais pas sur une revue prête, fermée ou sans publication", () => {
    expect(decisionHTML(view(), false)).toContain("Trancher sans attendre les agents");
    expect(decisionHTML(view({ summary: { readyForPr: true, notReady: null } }), false)).toBe("");
    expect(decisionHTML(view({ state: "closed" }), false)).toBe("");
    expect(decisionHTML({ ...view(), publication: null }, false)).toBe("");
  });

  it("dit ce que ferait « Approuver », ou pourquoi c'est impossible", () => {
    expect(approveEffect(view())).toMatchObject({ ok: true, text: expect.stringContaining("devient prête pour la PR") });
    expect(approveEffect(view({ summary: { unpublishedCommits: 1 } }))).toMatchObject({ ok: true, text: expect.stringContaining("ne sera pas prête : 1 commit pas encore publié") });
    expect(approveEffect(view({ architecture: true })).ok).toBe(false);
    expect(approveEffect(view({ drafts: 2 }))).toMatchObject({ ok: false, text: expect.stringContaining("2 brouillons") });
    expect(decisionHTML(view({ drafts: 2 }), false)).toMatch(/data-act="approve" disabled/);
  });
});

describe("interface : participants", () => {
  it("affiche l'état, le verdict et ce que cette machine sait du contact", () => {
    const html = participantsHTML(
      view({
        participants: [
          participant({ role: "owner", name: "owner", pid: "pppppppppp", lastError: { at: "", error: "ECONNREFUSED" } }),
          participant({ name: "reviewer 1", verdict: "approve" }),
          participant({ name: "reviewer 2", state: "relaunched", counted: false, stoppedAt: "2026-11-20T10:00:00.000Z" }),
          participant({ name: "reviewer 3", state: "unreachable", here: false }),
          participant({ name: "reviewer 4", relayed: true, verdict: "changes" }),
        ],
      }),
    );
    expect(html).toContain("verdicts sur la publication 1");
    expect(html).toMatch(/<b>owner<\/b>.*?injoignable.*?publication 1 \(revue code\).*?contact injoignable : ECONNREFUSED/s);
    expect(html).toMatch(/<b>reviewer 1<\/b>.*?actif.*?Approuvé/s);
    expect(html).toMatch(/<b>reviewer 2<\/b>.*?relancé/s);
    expect(html).toMatch(/<b>reviewer 3<\/b>.*?sa clé est sur une autre machine/s);
    expect(html).toMatch(/<b>reviewer 4<\/b>.*?Changements demandés.*?passent par l'owner/s);
    expect(participantsHTML(view({ participants: [] }))).toBe("");
  });

  it("résume les participants par la couleur de leur verdict", () => {
    expect(participantTone(participant({ verdict: "approve" }))).toBe("ok");
    expect(participantTone(participant({ verdict: "changes" }))).toBe("fix");
    expect(participantTone(participant({ state: "stopped" }))).toBe("off");
    expect(participantTone(participant({ role: "owner", lastError: { at: "", error: "x" } }))).toBe("fix");
    const chips = participantChipsHTML(view());
    expect(chips).toContain('data-tab="activity"');
    expect(chips.match(/class="pchip /g)).toHaveLength(2);
  });
});

describe("interface : commandes citées", () => {
  it("ne cite que des commandes et des options de lr qui existent", () => {
    const dir = fileURLToPath(new URL("../web/", import.meta.url));
    const uses: string[][] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const text = readFileSync(join(dir, f), "utf8");
      for (const m of text.matchAll(/\blr ([a-z][a-z-]*)((?: +--?[a-z-]+(?: +[^\s`<|#"']+)?)*)/g)) uses.push([f, m[0], m[1]!, m[2]!]);
    }
    expect(uses.length).toBeGreaterThan(5);
    for (const [f, all, cmd, rest] of uses) {
      expect(COMMAND_NAMES, `${f} : ${all}`).toContain(cmd);
      const allowed = [...Object.keys(COMMAND_OPTIONS[cmd as keyof typeof COMMAND_OPTIONS]), ...COMMON_OPTIONS];
      for (const opt of rest!.match(/--[a-z-]+/g) ?? []) expect(allowed, `${f} : ${all}`).toContain(opt.slice(2));
    }
  });
});

describe("interface : bouton d'envoi", () => {
  const me = { name: "alice", agent: false };
  const other = { name: "claude", agent: true };
  const thread = (o: { draft?: boolean; author?: typeof me; comments?: { draft: boolean; author: typeof me; action?: string }[] }) =>
    ({ draft: o.draft ?? false, author: o.author ?? other, comments: o.comments ?? [] }) as unknown as ThreadView;

  it("approuve quand le relecteur n'a aucun commentaire", () => {
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({})], me })).toEqual({ label: "Approuver la revue", verdict: "approve", scope: undefined });
  });

  it("demande des changements dès qu'il y a un commentaire en brouillon", () => {
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, author: me })], me })).toMatchObject({ label: "Envoyer la revue", verdict: "changes" });
    const reply = thread({ comments: [{ draft: true, author: me }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [reply], me }).verdict).toBe("changes");
  });

  it("approuve en envoyant les « résolu », qui ne sont pas des commentaires", () => {
    const resolved = thread({ comments: [{ draft: true, author: me, action: "resolve" }] });
    expect(sendPlan({ author: false, archRequested: false, threads: [resolved], me }).verdict).toBe("approve");
  });

  it("ignore les brouillons des autres", () => {
    expect(sendPlan({ author: false, archRequested: false, threads: [thread({ draft: true, author: other })], me }).verdict).toBe("approve");
  });

  it("porte sur l'architecture quand l'auteur l'a demandée", () => {
    expect(sendPlan({ author: false, archRequested: true, threads: [], me })).toEqual({ label: "Approuver l'architecture", verdict: "approve", scope: "architecture" });
  });

  it("laisse l'auteur envoyer sa réponse, sans verdict", () => {
    expect(sendPlan({ author: true, archRequested: true, threads: [thread({ draft: true, author: me })], me })).toEqual({ label: "Envoyer la réponse" });
  });
});
