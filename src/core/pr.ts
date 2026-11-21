import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behindAdvice, prBody } from "./agents.ts";
import * as g from "./git.ts";
import type { Review, ReviewSummary } from "./model.ts";
import { ReviewError, type Reviews } from "./reviews.ts";
import { Share } from "./share.ts";

/**
 * Création de la pull request GitHub (§7), commune à `lr create-pr` et au bouton « Créer la PR » de
 * l'interface : mêmes refus, même corps, même commande gh, puis partage de la revue.
 */

export interface PrPlan {
  review: Review;
  summary: ReviewSummary;
  /** Corps de la PR (Markdown). */
  body: string;
  /** Arguments de gh, sans le corps (`--body-file` est ajouté à la création). */
  args: string[];
  /** La commande telle qu'affichée, avec `--body-file <corps>`. */
  command: string;
  /** Pourquoi la branche n'est pas prête à servir de tête de PR (pas poussée, pas à jour), ou null. */
  notPushed: string | null;
}

/** Lance gh : remplacé dans les tests, qui n'ont pas de GitHub. */
export type GhRunner = (args: string[], cwd: string) => { status: number | null; stdout: string; stderr: string; error?: NodeJS.ErrnoException };

export const runGh: GhRunner = (args, cwd) => {
  const res = spawnSync("gh", args, { cwd, encoding: "utf8", windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error as NodeJS.ErrnoException | undefined };
};

/** La branche est-elle poussée et à jour sur son upstream ? Sinon, la commande qui le fait. */
export function branchPushed(root: string, branch: string): string | null {
  let upstream: string;
  try {
    upstream = g.git(root, ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`]).trim();
  } catch (e) {
    if (e instanceof g.GitError && e.status !== null) return `la branche ${branch} n'est pas poussée : git push -u origin ${branch}`;
    throw e;
  }
  if (g.revParse(root, upstream) !== g.revParse(root, branch)) return `la branche ${branch} n'est pas à jour sur ${upstream} : git push`;
  return null;
}

/**
 * Ce que ferait la création de la PR : refus si la branche locale est en retard sur la tête publiée
 * ou si la revue n'est pas prête (règle du §5 : le message dit pourquoi). La branche non poussée
 * n'est pas un refus ici (l'aperçu la signale), seulement à la création.
 */
export function planPr(reviews: Reviews, r: Review): PrPlan {
  const s = reviews.summary(r);
  // Sans branche, ni upstream ni tête de PR : il faut d'abord la rattacher.
  if (s.branchMissing) {
    throw new ReviewError(
      `La branche ${r.head} n'existe plus ici : rattachez la revue à une branche locale (onglet Activité de lr serve, ` +
        "ou lr publish --key <clé> --file p.json --branch <branche>), puis créez la PR.",
      409,
    );
  }
  // Rien n'est perdu, mais la PR partirait d'une branche qui n'a pas ce qui a été relu.
  if (s.branchBehind) {
    const head = r.revisions.find((x) => x.n === s.published)!.head;
    throw new ReviewError(`La branche locale ${r.head} est en retard sur la tête publiée. ${behindAdvice(head)}`, 409);
  }
  if (!s.readyForPr) throw new ReviewError(`La revue #${r.id} n'est pas prête pour la PR : ${s.notReady}.`, 409);
  const args = ["pr", "create", "--base", r.base, "--head", r.head, "--title", r.title];
  return {
    review: r,
    summary: s,
    body: prBody(r, s),
    args,
    command: `gh ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")} --body-file <corps>`,
    notPushed: branchPushed(reviews.root, r.head),
  };
}

export interface PrResult {
  url: string;
  /** Partage de la revue après la PR : un échec est signalé, il n'annule pas la PR. */
  share: { remote: string | null } | { error: string };
}

/** Crée la PR avec gh, puis pousse la revue (`Share.push`). */
export function createPr(reviews: Reviews, r: Review, gh: GhRunner = runGh): PrResult {
  const plan = planPr(reviews, r);
  if (plan.notPushed) throw new ReviewError(plan.notPushed, 409);
  const dir = mkdtempSync(join(tmpdir(), "lr-pr-"));
  const file = join(dir, "body.md");
  writeFileSync(file, plan.body);
  let url: string;
  try {
    const res = gh([...plan.args, "--body-file", file], reviews.root);
    if (res.error?.code === "ENOENT") {
      throw new ReviewError("gh (GitHub CLI) est introuvable : installez-le (https://cli.github.com), connectez-vous avec gh auth login, puis réessayez.", 503);
    }
    if (res.error) throw new ReviewError(`Impossible de lancer gh : ${res.error.message}`, 503);
    if (res.status !== 0) throw new ReviewError(res.stderr.trim() || "gh pr create a échoué.", 502);
    url = res.stdout.trim().split("\n").pop()?.trim() ?? "";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  let share: PrResult["share"];
  try {
    const report = new Share(reviews).push([r.id]);
    share = report.errors.length ? { error: report.errors[0]!.message } : { remote: report.remote };
  } catch (e) {
    share = { error: (e as Error).message };
  }
  return { url, share };
}
