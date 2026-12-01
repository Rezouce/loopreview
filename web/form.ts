// "New evaluation" from the browser: the branches, the task and the owner's manifest. It prepares
// the evaluation, like lr prepare; the agents are chosen on its page.

import { contextItems, formatIssues, validateManifest } from "../src/core/manifest.ts";
import { api } from "./api.ts";
import { esc, plural, toast, topbar } from "./util.ts";

export async function renderNewForm(app: HTMLElement, pid: string) {
  const [project, branches] = await Promise.all([api.project(pid), api.branches(pid)]);
  document.title = `New evaluation · ${project.name}`;
  const names = branches.branches.map((b) => b.name);
  const base = branches.defaultBase ?? names[0] ?? "";
  const head = (branches.current && branches.current !== base ? branches.current : names.find((n) => n !== base)) ?? base;

  const options = (selected: string) => names.map((n) => `<option${n === selected ? " selected" : ""}>${esc(n)}</option>`).join("");
  app.innerHTML = `${topbar([`<a href="#/p/${pid}">${esc(project.name)}</a>`, "New evaluation"])}
  <main class="page narrow">
    <h1>New evaluation</h1>
    <p class="mut">Usually the agent that wrote the branch prepares the evaluation (<code>lr prepare</code>) and sends you its link. Here you prepare one yourself.</p>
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
        <p class="mut">A manifest gives what is not code. It is required, with at least one proof that shows at a glance that the change works (a before/after screenshot, a test red on the base and green on the branch, a command and its output); then, as needed, the task, the decisions taken, the risks, the checks, screenshots, diagrams, notes and documents. Its file paths start from the repository root. Run <code>lr help manifest</code> for the format.</p>
        <div class="mload"><input type="file" name="manifest" accept=".json,application/json"><button type="button" class="btn sm" data-act="clear-manifest" hidden>Remove</button></div>
        <div data-slot="manifest"></div>
      </section>
      <div class="hrow"><span class="sp"></span><a class="btn" href="#/p/${pid}">Cancel</a><button class="btn pri" data-act="prepare" disabled>Prepare, then choose the agents</button></div>
    </form>
  </main>`;

  const form = app.querySelector<HTMLFormElement>("form")!;
  const field = <T extends HTMLElement>(name: string) => form.elements.namedItem(name) as unknown as T;
  const submit = form.querySelector<HTMLButtonElement>("[data-act='prepare']")!;
  let commits: { sha: string; subject: string }[] = [];
  let manifest: unknown = undefined;

  const showManifest = (html: string, loaded: boolean) => {
    form.querySelector("[data-slot='manifest']")!.innerHTML = html;
    form.querySelector<HTMLElement>("[data-act='clear-manifest']")!.hidden = !loaded;
    submit.disabled = manifest === undefined;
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
    const counts = (
      [
        [m.proofs.length, "proof"],
        [m.checks.length, "check"],
        [m.decisions.length, "decision"],
        [m.risks.length, "risk"],
        [m.media.length, "screenshot"],
        [m.diagrams.length, "diagram"],
        [m.notes.length, "note"],
        [m.files.length, "file"],
      ] as [number, string][]
    )
      .filter(([n]) => n > 0)
      .map(([n, w]) => plural(n, w));
    showManifest(`<div class="banner k-ok"><span>${esc(file.name)}: ${m.task ? "the task" : "no task"}, ${counts.join(", ")}. ${plural(contextItems(m).length, "item")} for the agents to score.</span></div>`, true);
  };

  const loadCommits = async () => {
    const slot = form.querySelector("[data-slot='commits']")!;
    const h = field<HTMLSelectElement>("head").value;
    const b = field<HTMLSelectElement>("base").value;
    commits = h === b ? [] : await api.commits(pid, b, h).catch(() => []);
    slot.innerHTML = commits.length
      ? `${plural(commits.length, "commit")}: ${commits.slice(0, 5).map((c) => `<span class="mono">${esc(c.subject)}</span>`).join(" · ")}${commits.length > 5 ? " …" : ""}`
      : `<span class="warn">No commit between these branches.</span>`;
  };

  form.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.name === "head" || t.name === "base") return void loadCommits();
    if (t.name === "manifest" && t.files?.[0]) void loadManifest(t.files[0]);
  });
  form.addEventListener("click", (ev) => {
    const act = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "clear-manifest") {
      manifest = undefined;
      field<HTMLInputElement>("manifest").value = "";
      showManifest("", false);
    } else if (act === "use-commits") field<HTMLTextAreaElement>("intent").value = commits.map((c) => `- ${c.subject}`).join("\n");
  });
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (manifest === undefined) return;
    submit.disabled = true;
    try {
      const { id } = await api.create(pid, {
        head: field<HTMLSelectElement>("head").value,
        base: field<HTMLSelectElement>("base").value,
        intent: field<HTMLTextAreaElement>("intent").value,
        manifest,
      });
      location.hash = `#/p/${pid}/e/${id}`;
    } catch (e) {
      toast((e as Error).message, true);
      submit.disabled = false;
    }
  });

  await loadCommits();
}
