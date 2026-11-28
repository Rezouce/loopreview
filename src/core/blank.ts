// Is a screenshot empty? A pure function on RGBA pixels, shared by `lr publish` (PNG files it can
// decode) and the web UI (any image, read back from a canvas). See ADR 0026.

/** Two pixels whose channels all differ by at most this much look the same. */
export const BLANK_TOLERANCE = 24;
/** An image is blank when at most this share of its pixels differs from its dominant color. */
export const BLANK_MAX_SHARE = 0.005;
/** Pixels looked at, at most: a grid sample keeps a 4K screenshot cheap. */
export const BLANK_SAMPLES = 1 << 18;

/**
 * The share of pixels (0 to 1) that differ from the image's dominant color by more than
 * `BLANK_TOLERANCE` on any channel, alpha included. `rgba` holds `width * height * 4` bytes.
 */
export function busyShare(rgba: ArrayLike<number>, width: number, height: number): number {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return 1;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / BLANK_SAMPLES)));
  const offsets: number[] = [];
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) offsets.push((y * width + x) * 4);
  // The dominant color: the most frequent one once each channel is rounded to 16 levels, then the
  // exact color of its first pixel, so a light grey page is compared with its own grey.
  const keyOf = (o: number) => ((rgba[o]! >> 4) << 12) | ((rgba[o + 1]! >> 4) << 8) | ((rgba[o + 2]! >> 4) << 4) | (rgba[o + 3]! >> 4);
  const counts = new Map<number, number>();
  let best = 0;
  let bestKey = -1;
  for (const o of offsets) {
    const key = keyOf(o);
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n > best) [best, bestKey] = [n, key];
  }
  const ref = offsets.find((o) => keyOf(o) === bestKey)!;
  const transparent = rgba[ref + 3] === 0;
  let busy = 0;
  for (const o of offsets) {
    // Fully transparent pixels are the same whatever their color bytes hold.
    if (transparent && rgba[o + 3] === 0) continue;
    for (let c = 0; c < 4; c++) {
      if (Math.abs(rgba[o + c]! - rgba[ref + c]!) > BLANK_TOLERANCE) {
        busy++;
        break;
      }
    }
  }
  return busy / offsets.length;
}

/** One uniform or nearly uniform color: a capture taken before the page drew, or of the wrong window. */
export const isBlankImage = (rgba: ArrayLike<number>, width: number, height: number) => busyShare(rgba, width, height) <= BLANK_MAX_SHARE;
