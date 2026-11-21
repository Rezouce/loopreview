import type { Actor, CommentAction, Kind, ReviewSummary, ReviewView, Round, RoundScope, Side, Thread, ThreadTarget, Verdict } from "../src/core/model.ts";
import type { UpdateStatus } from "../src/core/update.ts";

export type { UpdateStatus };

/**
 * Identifiant de cet onglet, envoyé avec chaque requête : le serveur le renvoie dans le signal de
 * changement, et l'onglet ignore les signaux de ses propres écritures (il s'est déjà mis à jour).
 */
export const CLIENT_ID = Math.random().toString(36).slice(2, 12);

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "x-loopreview": "1", "x-loopreview-client": CLIENT_ID, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? res.statusText);
  return data as T;
}

export interface ProjectInfo {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  missing: boolean;
  branch: string | null;
  open: number;
  needsHuman: number;
  ready: number;
}

export interface DirListing {
  path: string;
  parent: string | null;
  repo: boolean;
  dirs: { name: string; path: string; repo: boolean }[];
  /** Sous-dossiers non listés (dossier trop grand). */
  hidden: number;
  roots: string[];
}

export interface BranchList {
  branches: { name: string; sha: string; date: string }[];
  current: string | null;
  defaultBase: string | null;
}

export interface SyncResult {
  /** null : aucun remote origin, les snapshots restent locaux. */
  remote: string | null;
  imported: number;
  updated: number;
  pushed: number;
  saved: number;
  errors: { uid: string; message: string }[];
}

export interface PrPreview {
  /** La commande gh, avec `--body-file <corps>`. */
  command: string;
  body: string;
  /** Ce qui manque à la branche (pas poussée, pas à jour), ou null. */
  notPushed: string | null;
}

export interface PrCreated {
  url: string;
  share: { remote: string | null } | { error: string };
}

export interface LinkCandidates {
  branches: { name: string; contains: boolean; takenBy: number | null }[];
  current: string | null;
}

export const projectsApi = {
  list: () => call<ProjectInfo[]>("GET", "/api/projects"),
  add: (path: string) => call<{ project: ProjectInfo; existing: boolean }>("POST", "/api/projects", { path }),
  remove: (id: string) => call("DELETE", `/api/projects/${id}`),
  browse: (path?: string) => call<DirListing>("GET", `/api/fs${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  /** Dernière vérification des mises à jour de lr serve (null : rien de connu, ou désactivée). */
  update: () => call<UpdateStatus | null>("GET", "/api/update"),
};

/** Les appels d'un projet : tout passe par /api/p/<id>. */
export function projectApi(pid: string) {
  const P = `/api/p/${pid}`;
  return {
    me: () => call<{ me: Actor; project: ProjectInfo }>("GET", `${P}/me`),
    branches: () => call<BranchList>("GET", `${P}/branches`),
    list: () => call<ReviewSummary[]>("GET", `${P}/reviews`),
    /** Pull puis push de toutes les revues (refs/loopreview/<uid>). */
    sync: () => call<SyncResult>("POST", `${P}/sync`),
    create: (b: { base: string; head: string; title?: string; description?: string; maxRounds?: number; author?: Actor }) =>
      call<{ id: number; existing: boolean }>("POST", `${P}/reviews`, b),
    view: (id: number) => call<ReviewView>("GET", `${P}/reviews/${id}`),
    patch: (id: number, b: { title?: string; description?: string; maxRounds?: number; state?: "open" | "closed" }) =>
      call("PATCH", `${P}/reviews/${id}`, b),
    file: (id: number, path: string, side: Side, rev?: number) =>
      call<{ lines: string[] }>("GET", `${P}/reviews/${id}/file?path=${encodeURIComponent(path)}&side=${side}${rev ? `&rev=${rev}` : ""}`),
    addThread: (
      id: number,
      b:
        | { path: string; side: Side; start: number; end: number; kind: Kind; body: string; suggestion?: string; quote?: string; revision?: number }
        | { target: ThreadTarget; kind: Kind; body: string },
    ) => call<Thread>("POST", `${P}/reviews/${id}/threads`, b),
    editThread: (id: number, tid: number, b: { body?: string; kind?: Kind; suggestion?: string | null }) =>
      call<Thread>("PATCH", `${P}/reviews/${id}/threads/${tid}`, b),
    deleteThread: (id: number, tid: number) => call("DELETE", `${P}/reviews/${id}/threads/${tid}`),
    reply: (id: number, tid: number, b: { body?: string; action?: CommentAction }) => call("POST", `${P}/reviews/${id}/threads/${tid}/comments`, b),
    deleteComment: (id: number, tid: number, cid: number) => call("DELETE", `${P}/reviews/${id}/threads/${tid}/comments/${cid}`),
    viewed: (id: number, path: string, blob: string | null) => call("POST", `${P}/reviews/${id}/viewed`, { path, blob }),
    preview: (id: number, verdict: Verdict | undefined, body: string, scope?: RoundScope) =>
      call<{ markdown: string }>("POST", `${P}/reviews/${id}/preview`, { verdict, body, ...(scope ? { scope } : {}) }),
    submit: (id: number, verdict: Verdict | undefined, body: string, scope?: RoundScope) =>
      call<Round>("POST", `${P}/reviews/${id}/submit`, { verdict, body, ...(scope ? { scope } : {}) }),
    /** Adresse d'un média du manifeste (images et vidéos, lecture partielle acceptée). */
    mediaUrl: (id: number, mediaId: string) => `${P}/reviews/${id}/media/${encodeURIComponent(mediaId)}`,
    feedback: (id: number, roundId: number) => call<{ markdown: string }>("GET", `${P}/reviews/${id}/rounds/${roundId}/feedback`),
    /** Décision humaine : approuver la publication affichée (refusé si l'owner a publié depuis). */
    approve: (id: number, publication: string, body = "") => call<Round>("POST", `${P}/reviews/${id}/approve`, { publication, body }),
    /** Décision humaine : relancer les revues (les reviewers actuels ne comptent plus). */
    relaunch: (id: number) => call<{ relaunchedAt: string }>("POST", `${P}/reviews/${id}/relaunch`, {}),
    /** Aperçu de la PR, comme lr create-pr --dry-run. */
    prPreview: (id: number) => call<PrPreview>("POST", `${P}/reviews/${id}/pr/preview`, {}),
    createPr: (id: number) => call<PrCreated>("POST", `${P}/reviews/${id}/pr`, {}),
    /** Branches locales auxquelles rattacher une revue dont la branche a disparu. */
    linkCandidates: (id: number) => call<LinkCandidates>("GET", `${P}/reviews/${id}/branches`),
    link: (id: number, branch: string) => call<{ head: string }>("POST", `${P}/reviews/${id}/link`, { branch }),
  };
}

export type ProjectApi = ReturnType<typeof projectApi>;
