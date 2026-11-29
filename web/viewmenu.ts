import type { CodeMode } from "./code.ts";
import { esc, UI_SCALE } from "./util.ts";

/** The layout the viewer picked in the View menu; "auto" lets the room left for the diff decide. */
export type LayoutChoice = "auto" | "unified" | "split";
/** The layout the diff is actually drawn with. */
export type DiffLayout = "unified" | "split";

export const LAYOUT_KEY = "loopreview.diffLayout";
export const WRAP_KEY = "loopreview.wrap";
export const HINT_KEY = "loopreview.shortcutsHint";

/**
 * The narrowest diff, in CSS pixels, that still fits two readable columns: each side keeps its
 * line-number gutter and about 60 characters of monospace code: 1000px at the design base, scaled
 * with the UI.
 */
export const MIN_SPLIT_WIDTH = Math.round(1000 * UI_SCALE);

type Store = () => Storage | undefined;
const local: Store = () => globalThis.localStorage;

function read(key: string, storage: Store): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string, storage: Store) {
  try {
    storage()?.setItem(key, value);
  } catch {}
}

export function readLayout(storage: Store = local): LayoutChoice {
  const v = read(LAYOUT_KEY, storage);
  return v === "unified" || v === "split" ? v : "auto";
}

export const saveLayout = (choice: LayoutChoice, storage: Store = local) => write(LAYOUT_KEY, choice, storage);

export const readWrap = (storage: Store = local) => read(WRAP_KEY, storage) !== "0";

export const saveWrap = (wrap: boolean, storage: Store = local) => write(WRAP_KEY, wrap ? "1" : "0", storage);

/** Whether the one-line shortcuts hint still has to be shown to this viewer. */
export const hintPending = (storage: Store = local) => read(HINT_KEY, storage) === null;

export const markHintSeen = (storage: Store = local) => write(HINT_KEY, "1", storage);

/** The layout to draw: the forced one, or in "auto" side by side only when the diff has room for it. */
export function shownLayout(choice: LayoutChoice, diffWidth: number): DiffLayout {
  if (choice !== "auto") return choice;
  return diffWidth >= MIN_SPLIT_WIDTH ? "split" : "unified";
}

/** The `u` key forces the layout opposite to the one on screen. */
export const toggledLayout = (shown: DiffLayout): LayoutChoice => (shown === "split" ? "unified" : "split");

export interface ViewMenuState {
  open: boolean;
  /** null when the review has no components to group by. */
  mode: CodeMode | null;
  layout: LayoutChoice;
  shown: DiffLayout;
  wrap: boolean;
  panel: boolean;
  comments: number;
}

const LAYOUT_LABEL: Record<LayoutChoice, string> = { auto: "Auto", unified: "Unified", split: "Side by side" };

function radio(act: string, attr: string, value: string, label: string, on: boolean, title = "") {
  return `<button role="menuitemradio" aria-checked="${on}" class="vm-opt${on ? " on" : ""}" data-act="${act}" data-${attr}="${value}"${title ? ` title="${esc(title)}"` : ""}>${label}</button>`;
}

function check(act: string, label: string, on: boolean, extra = "") {
  return `<button role="menuitemcheckbox" aria-checked="${on}" class="vm-opt${on ? " on" : ""}" data-act="${act}">${label}${extra}</button>`;
}

/** The "View" button and, when open, its popover: grouping, diff layout, wrap, comments panel, shortcuts. */
export function viewMenuHTML(s: ViewMenuState): string {
  const summary = `${s.layout === "auto" ? `Auto · ${s.shown === "split" ? "side by side" : "unified"}` : LAYOUT_LABEL[s.layout]}`;
  const btn = `<button class="ib vm-btn${s.open ? " on" : ""}" data-act="view-menu" aria-haspopup="menu" aria-expanded="${s.open}" aria-controls="view-pop" title="Grouping, diff layout, line wrap">View <span aria-hidden="true">▾</span></button>`;
  if (!s.open) return `<div class="vm">${btn}</div>`;
  const rows: string[] = [];
  if (s.mode) {
    rows.push(
      `<div class="vm-row" role="group" aria-label="Group files"><span class="vm-l">Group files</span><span class="vm-seg">${radio("code-mode", "mode", "components", "By component", s.mode === "components", "In the order the owner gave the components")}${radio("code-mode", "mode", "files", "By file", s.mode === "files", "All files, in diff order")}</span></div>`,
    );
  }
  rows.push(
    `<div class="vm-row" role="group" aria-label="Diff layout"><span class="vm-l">Diff <span class="mut">${esc(summary)}</span></span><span class="vm-seg">${(["auto", "unified", "split"] as const)
      .map((v) => radio("view", "v", v, LAYOUT_LABEL[v], s.layout === v, v === "auto" ? "Side by side when the diff has room for two columns, unified otherwise" : ""))
      .join("")}</span></div>`,
    `<div class="vm-row"><span class="vm-l">Lines</span><span class="vm-seg">${check("wrap", "Wrap lines <kbd>w</kbd>", s.wrap)}</span></div>`,
    `<div class="vm-row"><span class="vm-l">Panel</span><span class="vm-seg">${check("panel", "Comments", s.panel, ` <span class="mut">${s.comments}</span>`)}</span></div>`,
    `<div class="vm-row"><span class="vm-seg"><button role="menuitem" class="vm-opt" data-act="help">Help and shortcuts <kbd>?</kbd></button></span></div>`,
  );
  return `<div class="vm">${btn}<div class="vm-pop" id="view-pop" role="menu" aria-label="View">${rows.join("")}</div></div>`;
}
