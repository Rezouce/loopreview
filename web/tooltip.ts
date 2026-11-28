import { termText } from "./terms.ts";

// One floating tooltip for every element marked with `data-term` (see terms.ts). It shows on
// hover, on keyboard focus and on a tap, and hides on Escape. It lives on the body, with a fixed
// position, so no scrolling box clips it, and it survives the page's re-renders.
export function mountTips(scope: HTMLElement): () => void {
  const tip = document.createElement("div");
  tip.id = "lr-tip";
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.appendChild(tip);
  let owner: HTMLElement | null = null;

  const termOf = (el: EventTarget | null): HTMLElement | null => {
    if (!(el instanceof Element) || !scope.contains(el)) return null;
    return el.closest<HTMLElement>("[data-term]") ?? (el instanceof HTMLButtonElement ? el.querySelector<HTMLElement>("[data-term]") : null);
  };

  function show(el: HTMLElement) {
    const text = termText(el.dataset.term ?? "");
    if (!text) return;
    owner = el;
    tip.textContent = text;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    const below = r.bottom + 6 + h <= window.innerHeight - 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - h)}px`;
  }

  function hide() {
    owner = null;
    tip.hidden = true;
  }

  const onOver = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const el = termOf(e.target);
    if (el) show(el);
  };
  const onOut = (e: PointerEvent) => {
    if (e.pointerType === "touch" || !owner) return;
    const to = e.relatedTarget;
    if (!(to instanceof Node) || !owner.contains(to)) hide();
  };
  const onFocus = (e: FocusEvent) => {
    const el = termOf(e.target);
    if (el) show(el);
    else hide();
  };
  const onBlur = () => hide();
  // A tap shows a term (its focus may already have), a second tap on the same term hides it.
  let wasShown = false;
  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "touch") wasShown = !tip.hidden && owner === termOf(e.target);
  };
  const onTap = (e: PointerEvent) => {
    if (e.pointerType !== "touch") return;
    const el = termOf(e.target);
    if (!el || wasShown) return hide();
    show(el);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !tip.hidden) hide();
  };
  const onScroll = () => {
    if (owner && !owner.isConnected) hide();
    else if (owner) show(owner);
  };

  document.addEventListener("pointerover", onOver);
  document.addEventListener("pointerout", onOut);
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", onBlur);
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("pointerup", onTap);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  return () => {
    document.removeEventListener("pointerover", onOver);
    document.removeEventListener("pointerout", onOut);
    document.removeEventListener("focusin", onFocus);
    document.removeEventListener("focusout", onBlur);
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("pointerup", onTap);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    tip.remove();
  };
}
