export interface SettleIo {
  /** How far the target is from where it should be, in pixels (positive: below); null when it is gone. */
  offset(): number | null;
  scrollBy(px: number): void;
  nextFrame(fn: () => void): void;
}

/**
 * Scrolls a target to its place and keeps it there while the layout settles. Files off screen
 * have an estimated height (content-visibility: auto): once scrolled there, the files around get
 * their real height on the next frames and push the target away. A frame is calm when the target
 * is in place, or has not moved since the last frame (the box cannot scroll further, as for a
 * target near the top or the end of the diff). Stops after `still` calm frames, after `max`
 * frames, or when the returned cancel is called (another scroll of the diff).
 */
export function settleScroll(io: SettleIo, { still = 3, max = 30 } = {}): () => void {
  let live = true;
  let frames = 0;
  let calm = 0;
  let last: number | null = null;
  const step = () => {
    if (!live) return;
    const d = io.offset();
    if (d === null) return;
    const placed = Math.abs(d) <= 1;
    const stuck = last !== null && Math.abs(d - last) <= 1;
    if (!placed) io.scrollBy(d);
    calm = placed || stuck ? calm + 1 : 0;
    last = d;
    if (calm < still && ++frames < max) io.nextFrame(step);
  };
  step();
  return () => {
    live = false;
  };
}
