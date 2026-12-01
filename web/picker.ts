// Choosing the agents of an evaluation: the criteria to evaluate, then one row per agent (runner,
// model, reasoning level) and one column per chosen criterion.

import { CRITERIA, EFFORTS, RUNNERS, type CriterionId, type RunnerId } from "../src/core/model.ts";
import type { NewAgentInput } from "./api.ts";
import { esc } from "./util.ts";

export interface AgentDraft {
  runner: RunnerId;
  model: string;
  effort: string;
  criteria: Set<CriterionId>;
}

export interface PickerState {
  criteria: Set<CriterionId>;
  agents: AgentDraft[];
}

/** Model names offered for each runner; any other name can be typed. */
export const MODEL_HINTS: Record<RunnerId, string[]> = {
  claude: ["opus", "sonnet", "haiku"],
  codex: [],
};

const blank = (from?: AgentDraft): Omit<AgentDraft, "criteria"> => ({ runner: from?.runner ?? "claude", model: from?.model ?? "", effort: from?.effort ?? "" });

/** One agent per chosen criterion, keeping the runner, model and reasoning level of the first agent. */
export function splitAgents(s: PickerState): AgentDraft[] {
  return CRITERIA.filter((c) => s.criteria.has(c.id)).map((c) => ({ ...blank(s.agents[0]), criteria: new Set([c.id]) }));
}

export function mergeAgents(s: PickerState): AgentDraft[] {
  return [{ ...blank(s.agents[0]), criteria: new Set(s.criteria) }];
}

/** Every criterion, one claude agent each. */
export function newPicker(): PickerState {
  const s: PickerState = { criteria: new Set(CRITERIA.map((c) => c.id)), agents: [] };
  s.agents = splitAgents(s);
  return s;
}

/** What blocks the start: no criterion, a chosen criterion no agent evaluates, an agent with nothing to evaluate. */
export function problems(s: PickerState): string[] {
  const out: string[] = [];
  if (!s.criteria.size) out.push("Choose at least one thing to evaluate.");
  for (const c of CRITERIA) if (s.criteria.has(c.id) && !s.agents.some((a) => a.criteria.has(c.id))) out.push(`No agent evaluates “${c.name}”.`);
  s.agents.forEach((a, i) => {
    if (![...a.criteria].some((c) => s.criteria.has(c))) out.push(`Agent ${i + 1} has nothing to evaluate.`);
  });
  return out;
}

export function pickerAgents(s: PickerState): NewAgentInput[] {
  return s.agents.map((a) => ({
    runner: a.runner,
    model: a.model.trim() || null,
    effort: a.effort || null,
    criteria: CRITERIA.map((c) => c.id).filter((c) => a.criteria.has(c) && s.criteria.has(c)),
  }));
}

function gridHTML(s: PickerState): string {
  const chosen = CRITERIA.filter((c) => s.criteria.has(c.id));
  const rows = s.agents
    .map((a, i) => {
      const hints = MODEL_HINTS[a.runner];
      return `<div class="ag-who">
        <select data-agent="${i}" data-prop="runner" aria-label="Agent ${i + 1} runner">${RUNNERS.map((r) => `<option value="${r.id}"${r.id === a.runner ? " selected" : ""}>${esc(r.name)}</option>`).join("")}</select>
        <input data-agent="${i}" data-prop="model" value="${esc(a.model)}" placeholder="default model" aria-label="Agent ${i + 1} model"${hints.length ? ` list="models-${a.runner}"` : ""}>
        <select data-agent="${i}" data-prop="effort" aria-label="Agent ${i + 1} reasoning level"><option value="">default reasoning</option>${EFFORTS[a.runner]
          .map((e) => `<option value="${e}"${e === a.effort ? " selected" : ""}>${e}</option>`)
          .join("")}</select>
      </div>
      ${chosen.map((c) => `<label class="ag-c ag-cell"><input type="checkbox" data-agent="${i}" data-crit="${c.id}"${a.criteria.has(c.id) ? " checked" : ""} aria-label="Agent ${i + 1}: ${esc(c.name)}"><span class="ag-m">${esc(c.name)}</span></label>`).join("")}
      <button type="button" class="btn sm ghost" data-pick="remove-agent" data-agent="${i}" ${s.agents.length < 2 ? "disabled" : ""} aria-label="Remove agent ${i + 1}">✕</button>`;
    })
    .join("");
  return `<div class="agents-grid" style="--cols:${chosen.length}">
      <div class="ag-h">Agent</div>${chosen.map((c) => `<div class="ag-h ag-c" title="${esc(c.question)}">${esc(c.name)}</div>`).join("")}<div class="ag-h"></div>
      ${rows}
    </div>
    ${RUNNERS.filter((r) => MODEL_HINTS[r.id].length)
      .map((r) => `<datalist id="models-${r.id}">${MODEL_HINTS[r.id].map((m) => `<option value="${m}">`).join("")}</datalist>`)
      .join("")}
    <button type="button" class="btn sm" data-pick="add-agent">+ Add an agent</button>`;
}

export function pickerHTML(s: PickerState): string {
  return `<div class="picker stack">
    <div class="crits">${CRITERIA.map(
      (c) => `<label class="crit"><input type="checkbox" data-pick="crit" value="${c.id}"${s.criteria.has(c.id) ? " checked" : ""}><span><b>${esc(c.name)}</b><span class="mut">${esc(c.question)}</span></span></label>`,
    ).join("")}</div>
    <div class="hrow wrap"><h3>Agents</h3><span class="sp"></span>
      <button type="button" class="btn sm" data-pick="split">One agent per criterion</button>
      <button type="button" class="btn sm" data-pick="merge">One agent for all</button></div>
    <p class="mut">Each agent reads the whole change and scores every part of it on its criteria. Fewer agents cost less; one agent per criterion looks deeper. A higher reasoning level looks harder and costs more.</p>
    <div data-slot="grid">${gridHTML(s)}</div>
    <div class="problems" data-slot="problems">${problems(s).map((p) => `<div class="banner k-warn">${esc(p)}</div>`).join("")}</div>
  </div>`;
}

/** Wires the picker drawn in `root` to its state; `changed` runs after every change. */
export function bindPicker(root: HTMLElement, s: PickerState, changed: () => void) {
  const redraw = () => {
    root.querySelector("[data-slot='grid']")!.innerHTML = gridHTML(s);
    root.querySelector("[data-slot='problems']")!.innerHTML = problems(s).map((p) => `<div class="banner k-warn">${esc(p)}</div>`).join("");
    changed();
  };
  root.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.dataset.pick === "crit") {
      const id = t.value as CriterionId;
      if (t.checked) {
        s.criteria.add(id);
        if (!s.agents.some((a) => a.criteria.has(id))) {
          // A criterion turned back on goes to its own agent when agents are split, else to the first agent.
          if (s.agents.every((a) => a.criteria.size <= 1)) s.agents.push({ ...blank(s.agents[0]), criteria: new Set([id]) });
          else s.agents[0]?.criteria.add(id);
        }
      } else {
        s.criteria.delete(id);
        s.agents.forEach((a) => a.criteria.delete(id));
        if (s.agents.length > 1) s.agents = s.agents.filter((a) => a.criteria.size > 0);
      }
      return redraw();
    }
    const a = s.agents[Number(t.dataset.agent)];
    if (!a) return;
    if (t.dataset.crit) {
      if (t.checked) a.criteria.add(t.dataset.crit as CriterionId);
      else a.criteria.delete(t.dataset.crit as CriterionId);
      redraw();
    } else if (t.dataset.prop === "runner") {
      a.runner = t.value as RunnerId;
      a.effort = "";
      redraw();
    } else if (t.dataset.prop === "effort") a.effort = t.value;
  });
  root.addEventListener("input", (ev) => {
    const t = ev.target as HTMLInputElement;
    const a = s.agents[Number(t.dataset.agent)];
    if (a && t.dataset.prop === "model") a.model = t.value;
  });
  root.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-pick]");
    const act = b?.dataset.pick;
    if (!b || act === "crit") return;
    if (act === "split") s.agents = splitAgents(s);
    else if (act === "merge") s.agents = mergeAgents(s);
    else if (act === "add-agent") s.agents.push({ ...blank(s.agents[0]), model: "", criteria: new Set() });
    else if (act === "remove-agent") s.agents.splice(Number(b.dataset.agent), 1);
    else return;
    redraw();
  });
}
