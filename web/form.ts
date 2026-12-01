import { CRITERIA, RUNNERS, type CriterionId, type RunnerId } from "../src/core/model.ts";
import { api } from "./api.ts";
import { contextItems, formatIssues, validateManifest } from "../src/core/manifest.ts";
import { esc, plural, toast, topbar } from "./util.ts";

interface AgentDraft {
  runner: RunnerId;
  model: string;
  criteria: Set<CriterionId>;
}

export interface FormState {
  criteria: Set<CriterionId>;
  agents: AgentDraft[];
}

/** One agent per chosen criterion, keeping the runner and model of the first agent. */
export function splitAgents(s: FormState): AgentDraft[] {
  const first = s.agents[0] ?? { runner: "claude", model: "" };
  return CRITERIA.filter((c) => s.criteria.has(c.id)).map((c) => ({ runner: first.runner, model: first.model, criteria: new Set([c.id]) }));
}

export function mergeAgents(s: FormState): AgentDraft[] {
  const first = s.agents[0] ?? { runner: "claude", model: "" };
  return [{ runner: first.runner, model: first.model, criteria: new Set(s.criteria) }];
}

/** What blocks the start: a chosen criterion no agent evaluates, an agent with nothing to evaluate. */
export function problems(s: FormState, hasManifest = true): string[] {
  const out: string[] = [];
  if (!hasManifest) out.push("Load the owner's manifest, with at least one proof that the change works.");
  if (!s.criteria.size) out.push("Choose at least one thing to evaluate.");
  for (const c of CRITERIA) if (s.criteria.has(c.id) && !s.agents.some((a) => a.criteria.has(c.id))) out.push(`No agent evaluates “${c.name}”.`);
  s.agents.forEach((a, i) => {
    if (![...a.criteria].some((c) => s.criteria.has(c))) out.push(`Agent ${i + 1} has nothing to evaluate.`);
  });
  return out;
}

export async function renderNewForm(app: HTMLElement, pid: string) {
  const [project, branches] = await Promise.all([api.project(pid), api.branches(pid)]);
  document.title = `New evaluation · ${project.name}`;
  const names = branches.branches.map((b) => b.name);
  const base = branches.defaultBase ?? names[0] ?? "";
  const head = (branches.current && branches.current !== base ? branches.current : names.find((n) => n !== base)) ?? base;
  const state: FormState = { criteria: new Set(CRITERIA.map((c) => c.id)), agents: [] };
  state.agents = splitAgents({ ...state, agents: [{ runner: "claude", model: "", criteria: new Set() }] });

  const options = (selected: string) => names.map((n) => `<option${n === selected ? " selected" : ""}>${esc(n)}</option>`).join("");
  app.innerHTML = `${topbar([`<a href="#/p/${pid}">${esc(project.name)}</a>`, "New evaluation"])}
  <main class="page narrow">
    <h1>New evaluation</h1>
    <form data-form="new-eval" class="stack">
      <section class="card stack">
        <h2>The change</h2>
        <div class="two">
          <label class="field"><span>Branch to evaluate</span><select name="head">${options(head)}</select></label>
          <label class="field"><span>Compared to</span><select name="base">${options(base)}</select></label>
        </div>
        <div class="commits mut" data-slot="commits"></div>
        <label class="field"><span>What should it do?</span>
          <textarea name="intent" placeholder="The feature, the bug it fixes, the ticket… Agents check the code against it."></textarea></label>
        <button type="button" class="btn sm self-start" data-act="use-commits">Use the commit messages</button>
      </section>
      <section class="card stack">
        <h2>From the owner</h2>
        <p class="mut">A manifest gives what is not code. It is required, with at least one proof that shows at a glance that the change works (a before/after screenshot, a test red on the base and green on the branch, a command and its output); then, as needed, the task, the decisions taken, the risks, the proofs and checks, screenshots, diagrams, notes and documents. The agents check it against the code and score it. Its file paths start from the repository root. Run <code>lr help manifest</code> for the format.</p>
        <div class="mload"><input type="file" name="manifest" accept=".json,application/json"><button type="button" class="btn sm" data-act="clear-manifest" hidden>Remove</button></div>
        <div data-slot="manifest"></div>
      </section>
      <section class="card stack">
        <h2>What to evaluate</h2>
        <div class="crits">${CRITERIA.map(
          (c) => `<label class="crit"><input type="checkbox" name="crit" value="${c.id}" checked><span><b>${esc(c.name)}</b><span class="mut">${esc(c.question)}</span></span></label>`,
        ).join("")}</div>
      </section>
      <section class="card stack">
        <div class="hrow"><h2>Agents</h2><span class="sp"></span>
          <button type="button" class="btn sm" data-act="split">One agent per criterion</button>
          <button type="button" class="btn sm" data-act="merge">One agent for all</button></div>
        <p class="mut">Each agent reads the whole change and scores every part of it on its criteria. Fewer agents cost less; one agent per criterion looks deeper.</p>
        <div data-slot="agents"></div>
      </section>
      <div class="problems" data-slot="problems"></div>
      <div class="hrow"><span class="sp"></span><a class="btn" href="#/p/${pid}">Cancel</a><button class="btn pri" data-act="start">Start the evaluation</button></div>
    </form>
  </main>`;

  const form = app.querySelector<HTMLFormElement>("form")!;
  const field = <T extends HTMLElement>(name: string) => form.elements.namedItem(name) as unknown as T;
  let commits: { sha: string; subject: string }[] = [];
  let manifest: unknown = undefined;
  const showManifest = (html: string, loaded: boolean) => {
    form.querySelector("[data-slot='manifest']")!.innerHTML = html;
    form.querySelector<HTMLElement>("[data-act='clear-manifest']")!.hidden = !loaded;
    drawAgents();
  };
  const loadManifest = async (file: File) => {
    manifest = undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(await file.text());
    } catch (e) {
      return showManifest(`<div class="banner k-warn">Not valid JSON: ${esc((e as Error).message)}</div>`, true);
    }
    const { manifest: m, issues } = validateManifest(raw);
    if (!m) return showManifest(`<div class="banner k-warn"><div>The manifest is not valid:<pre class="mout">${esc(formatIssues(issues))}</pre></div></div>`, true);
    manifest = raw;
    const ta = field<HTMLTextAreaElement>("intent");
    if (m.task && !ta.value.trim()) ta.value = m.task;
    const counts = [
      [m.decisions.length, "decision"],
      [m.risks.length, "risk"],
      [m.proofs.length, "proof"],
      [m.checks.length, "check"],
      [m.media.length, "screenshot"],
      [m.diagrams.length, "diagram"],
      [m.notes.length, "note"],
      [m.files.length, "file"],
    ].filter(([n]) => (n as number) > 0).map(([n, w]) => plural(n as number, w as string));
    showManifest(`<div class="banner k-ok"><span>${esc(file.name)}: ${m.task ? "the task" : "no task"}${counts.length ? `, ${counts.join(", ")}` : ""}. ${plural(contextItems(m).length, "item")} for the agents to score.</span></div>`, true);
  };

  const loadCommits = async () => {
    const slot = form.querySelector("[data-slot='commits']")!;
    const h = field<HTMLSelectElement>("head").value;
    const b = field<HTMLSelectElement>("base").value;
    commits = h === b ? [] : await api.commits(pid, b, h).catch(() => []);
    slot.innerHTML = commits.length
      ? `${commits.length} commit${commits.length > 1 ? "s" : ""}: ${commits.slice(0, 5).map((c) => `<span class="mono">${esc(c.subject)}</span>`).join(" · ")}${commits.length > 5 ? " …" : ""}`
      : `<span class="warn">No commit between these branches.</span>`;
  };

  const drawAgents = () => {
    const chosen = CRITERIA.filter((c) => state.criteria.has(c.id));
    form.querySelector("[data-slot='agents']")!.innerHTML = `<div class="agents-grid" style="--cols:${chosen.length}">
      <div class="ag-h">Agent</div>${chosen.map((c) => `<div class="ag-h ag-c" title="${esc(c.question)}">${esc(c.name)}</div>`).join("")}<div class="ag-h"></div>
      ${state.agents
        .map(
          (a, i) => `<div class="ag-who">
            <select data-agent="${i}" data-prop="runner" aria-label="Agent ${i + 1} runner">${RUNNERS.map((r) => `<option value="${r.id}"${r.id === a.runner ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</select>
            <input data-agent="${i}" data-prop="model" value="${esc(a.model)}" placeholder="default model" aria-label="Agent ${i + 1} model">
          </div>
          ${chosen.map((c) => `<label class="ag-c ag-cell"><input type="checkbox" data-agent="${i}" data-crit="${c.id}"${a.criteria.has(c.id) ? " checked" : ""} aria-label="Agent ${i + 1}: ${esc(c.name)}"><span class="ag-m">${esc(c.name)}</span></label>`).join("")}
          <button type="button" class="btn sm ghost" data-act="remove-agent" data-agent="${i}" ${state.agents.length < 2 ? "disabled" : ""} aria-label="Remove agent ${i + 1}">✕</button>`,
        )
        .join("")}
    </div>
    <button type="button" class="btn sm" data-act="add-agent">+ Add an agent</button>`;
    const list = problems(state, manifest !== undefined);
    form.querySelector("[data-slot='problems']")!.innerHTML = list.map((p) => `<div class="banner k-warn">${esc(p)}</div>`).join("");
    form.querySelector<HTMLButtonElement>("[data-act='start']")!.disabled = list.length > 0;
  };

  form.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.name === "head" || t.name === "base") return void loadCommits();
    if (t.name === "manifest") {
      const f = t.files?.[0];
      if (f) void loadManifest(f);
      return;
    }
    if (t.name === "crit") {
      const id = t.value as CriterionId;
      if (t.checked) {
        state.criteria.add(id);
        if (!state.agents.some((a) => a.criteria.has(id))) {
          // A criterion turned back on goes to its own agent when agents are split, else to the first agent.
          const split = state.agents.every((a) => a.criteria.size <= 1);
          if (split) state.agents.push({ runner: state.agents[0]?.runner ?? "claude", model: state.agents[0]?.model ?? "", criteria: new Set([id]) });
          else state.agents[0]?.criteria.add(id);
        }
      } else {
        state.criteria.delete(id);
        state.agents.forEach((a) => a.criteria.delete(id));
        if (state.agents.length > 1) state.agents = state.agents.filter((a) => a.criteria.size > 0);
      }
      return drawAgents();
    }
    const i = Number(t.dataset.agent);
    const a = state.agents[i];
    if (!a) return;
    if (t.dataset.crit) {
      const c = t.dataset.crit as CriterionId;
      if (t.checked) a.criteria.add(c);
      else a.criteria.delete(c);
      drawAgents();
    } else if (t.dataset.prop === "runner") a.runner = t.value as RunnerId;
  });
  form.addEventListener("input", (ev) => {
    const t = ev.target as HTMLInputElement;
    const a = state.agents[Number(t.dataset.agent)];
    if (a && t.dataset.prop === "model") a.model = t.value;
  });
  form.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "split") state.agents = splitAgents(state);
    else if (act === "merge") state.agents = mergeAgents(state);
    else if (act === "add-agent") state.agents.push({ runner: state.agents[0]?.runner ?? "claude", model: "", criteria: new Set() });
    else if (act === "remove-agent") state.agents.splice(Number(b.dataset.agent), 1);
    else if (act === "clear-manifest") {
      manifest = undefined;
      field<HTMLInputElement>("manifest").value = "";
      showManifest("", false);
      return;
    } else if (act === "use-commits") {
      const ta = field<HTMLTextAreaElement>("intent");
      ta.value = commits.map((c) => `- ${c.subject}`).join("\n");
      return;
    } else return;
    drawAgents();
  });
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (problems(state, manifest !== undefined).length) return;
    const btn = form.querySelector<HTMLButtonElement>("[data-act='start']")!;
    btn.disabled = true;
    try {
      const { id } = await api.create(pid, {
        head: field<HTMLSelectElement>("head").value,
        base: field<HTMLSelectElement>("base").value,
        intent: field<HTMLTextAreaElement>("intent").value,
        agents: state.agents.map((a) => ({ runner: a.runner, model: a.model.trim() || null, criteria: [...a.criteria].filter((c) => state.criteria.has(c)) })),
        ...(manifest !== undefined ? { manifest } : {}),
      });
      location.hash = `#/p/${pid}/e/${id}`;
    } catch (e) {
      toast((e as Error).message, true);
      btn.disabled = false;
    }
  });

  drawAgents();
  await loadCommits();
}
