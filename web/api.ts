import type { CriterionId, EvaluationSummary, EvaluationView, RunnerId } from "../src/core/model.ts";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${url}`, {
    method,
    headers: { "x-loopreview": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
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
  worktree: string | null;
  missing: boolean;
  evaluations: number;
  running: number;
}

export interface BranchList {
  branches: { name: string; sha: string; date: string }[];
  current: string | null;
  defaultBase: string | null;
}

export interface NewAgentInput {
  runner: RunnerId;
  model: string | null;
  effort: string | null;
  criteria: CriterionId[];
}

export const api = {
  projects: () => call<{ projects: ProjectInfo[] }>("GET", "/projects").then((r) => r.projects),
  project: (pid: string) => call<ProjectInfo>("GET", `/projects/${pid}`),
  addProject: (path: string) => call<{ project: ProjectInfo }>("POST", "/projects", { path }),
  removeProject: (pid: string) => call("DELETE", `/projects/${pid}`),
  branches: (pid: string) => call<BranchList>("GET", `/projects/${pid}/branches`),
  commits: (pid: string, base: string, head: string) =>
    call<{ commits: { sha: string; subject: string }[] }>("GET", `/projects/${pid}/commits?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`).then((r) => r.commits),
  evaluations: (pid: string) => call<{ evaluations: EvaluationSummary[] }>("GET", `/projects/${pid}/evals`).then((r) => r.evaluations),
  evaluation: (pid: string, id: number) => call<EvaluationView>("GET", `/projects/${pid}/evals/${id}`),
  create: (pid: string, body: { base: string; head: string; intent: string; agents?: NewAgentInput[]; manifest?: unknown }) => call<{ id: number }>("POST", `/projects/${pid}/evals`, body),
  start: (pid: string, id: number, agents: NewAgentInput[]) => call("POST", `/projects/${pid}/evals/${id}/start`, { agents }),
  remove: (pid: string, id: number) => call("DELETE", `/projects/${pid}/evals/${id}`),
  rerun: (pid: string, id: number, agent: string) => call("POST", `/projects/${pid}/evals/${id}/agents/${agent}/rerun`),
  cancel: (pid: string, id: number, agent: string) => call("POST", `/projects/${pid}/evals/${id}/agents/${agent}/cancel`),
  log: (pid: string, id: number, agent: string) => call<{ log: string }>("GET", `/projects/${pid}/evals/${id}/agents/${agent}/log`).then((r) => r.log),
};
