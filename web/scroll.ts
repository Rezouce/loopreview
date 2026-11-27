export interface SettleIo {
  /** How far the target is from where it should be, in pixels (positive: below); null when it is gone. */
  offset(): number | null;
  scrollBy(px: number): void;
  nextFrame(fn: () => void): void;
}

/**
 * Scrolls a target to its place and keeps it there while the layout settles. Files off screen
 * have an estimated height (content-visibility: auto): once scrolled there, the files around get
 * their real height on the next frames and push the target away. Stops after `still` frames
 * without movement, after `max` frames, or when the returned cancel is called (a newer scroll).
 */
export function settleScroll(io: SettleIo, { still = 3, max = 30 } = {}): () => void {
  let live = true;
  let frames = 0;
  let calm = 0;
  const step = () => {
    if (!live) return;
    const d = io.offset();
    if (d === null) return;
    if (Math.abs(d) > 1) {
      io.scrollBy(d);
      calm = 0;
    } else calm++;
    if (calm < still && ++frames < max) io.nextFrame(step);
  };
  step();
  return () => {
    live = false;
  };
}
