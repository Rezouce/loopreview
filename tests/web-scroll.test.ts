import { describe, expect, it } from "vitest";
import { settleScroll } from "../web/scroll.ts";

// A scroll box whose target sits at `target`; `shifts[n]` moves the target before frame n, as the
// files around it get their real height (content-visibility: auto). `room` is how far the box
// can scroll, like a real scroll box clamps scrollTop.
function layout(target: number, shifts: number[] = [], room = Infinity) {
  const s = { scrollTop: 0, target, frame: 0, scrolls: 0, pending: null as (() => void) | null, gone: false };
  const io = {
    offset: () => (s.gone ? null : s.target - s.scrollTop),
    scrollBy: (px: number) => {
      s.scrollTop = Math.max(0, Math.min(room, s.scrollTop + px));
      s.scrolls++;
    },
    nextFrame: (fn: () => void) => {
      s.pending = fn;
    },
  };
  const run = (limit = 100) => {
    while (s.pending && limit--) {
      const fn = s.pending;
      s.pending = null;
      s.target += shifts[s.frame++] ?? 0;
      fn();
    }
  };
  return { s, io, run };
}

describe("settleScroll", () => {
  it("scrolls the target to its place at once", () => {
    const { s, io } = layout(5000);
    settleScroll(io);
    expect(s.scrollTop).toBe(5000);
  });

  it("follows the target when the layout moves it after the first scroll", () => {
    const { s, io, run } = layout(5000, [2774, 0, -300]);
    settleScroll(io);
    run();
    expect(s.scrollTop).toBe(5000 + 2774 - 300);
    expect(s.target - s.scrollTop).toBe(0);
  });

  it("stops once the target holds still for a few frames", () => {
    const { s, io, run } = layout(5000);
    settleScroll(io, { still: 3 });
    run();
    expect(s.frame).toBe(3);
    expect(s.pending).toBeNull();
  });

  it("stops soon when the box cannot scroll far enough to place the target", () => {
    const { s, io, run } = layout(5000, [], 1200);
    settleScroll(io, { still: 3 });
    run();
    expect(s.scrollTop).toBe(1200);
    // One frame to see the target no longer moves, then three calm ones: not the 30 frames max.
    expect(s.frame).toBe(4);
    expect(s.pending).toBeNull();
  });

  it("gives up after max frames when the layout keeps moving", () => {
    const { s, io, run } = layout(0, Array(100).fill(10));
    settleScroll(io, { max: 5 });
    run();
    expect(s.frame).toBe(4);
    expect(s.pending).toBeNull();
  });

  it("stops when cancelled, so a newer scroll is not fought", () => {
    const { s, io, run } = layout(5000, [400]);
    const cancel = settleScroll(io);
    cancel();
    run();
    expect(s.scrollTop).toBe(5000);
  });

  it("stops when the target is gone", () => {
    const { s, io, run } = layout(5000, [400]);
    settleScroll(io);
    s.gone = true;
    run();
    expect(s.scrollTop).toBe(5000);
  });
});
