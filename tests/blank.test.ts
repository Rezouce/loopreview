import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BLANK_MAX_SHARE, busyShare, isBlankImage } from "../src/core/blank.ts";
import { BLANK_WARNING, decodePng, inspectMedia } from "../src/core/media.ts";

/** An RGBA image filled with one color, with `paint` drawing on top. */
function image(w: number, h: number, fill: [number, number, number, number], paint?: (set: (x: number, y: number, c: number[]) => void) => void) {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(fill, i * 4);
  paint?.((x, y, c) => px.set(c, (y * w + x) * 4));
  return px;
}

/** A minimal PNG encoder: one IDAT, every row with the given filter (0 to 4), applied for real. */
function png(w: number, h: number, type: number, depth: number, samples: number[], opts: { filter?: number; palette?: number[]; trns?: number[] } = {}) {
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]!;
  const bpp = (ch * depth) / 8;
  const stride = w * bpp;
  const bytes = Buffer.alloc(stride * h);
  samples.forEach((v, i) => (depth === 16 ? bytes.writeUInt16BE(v, i * 2) : (bytes[i] = v)));
  const filter = opts.filter ?? 0;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const at = (dy: number, di: number) => (y + dy >= 0 && i + di >= 0 ? bytes[(y + dy) * stride + i + di]! : 0);
      const [a, b, c] = [at(0, -bpp), at(-1, 0), at(-1, -bpp)];
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][filter]!;
      raw[y * (stride + 1) + 1 + i] = (bytes[y * stride + i]! - pred) & 0xff;
    }
  }
  const chunk = (name: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(name, "latin1"), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  [ihdr[8], ihdr[9]] = [depth, type];
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    ...(opts.palette ? [chunk("PLTE", Buffer.from(opts.palette))] : []),
    ...(opts.trns ? [chunk("tRNS", Buffer.from(opts.trns))] : []),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const rgb = (w: number, h: number) => Array.from({ length: w * h * 3 }, (_, i) => (i * 37) % 256);

describe("blank screenshots", () => {
  it("calls one uniform color blank, whatever the color", () => {
    expect(isBlankImage(image(40, 30, [255, 255, 255, 255]), 40, 30)).toBe(true);
    expect(isBlankImage(image(40, 30, [24, 24, 27, 255]), 40, 30)).toBe(true);
    expect(isBlankImage(image(40, 30, [0, 0, 0, 0]), 40, 30)).toBe(true);
  });

  it("ignores compression noise and a faint band, like a capture of a page that had not drawn yet", () => {
    // Review #5's empty "before": white, a light grey bar at the bottom, a one-pixel border at the top.
    const px = image(200, 140, [255, 255, 255, 255], (set) => {
      for (let x = 0; x < 200; x++) for (let y = 130; y < 140; y++) set(x, y, [245, 245, 245, 255]);
      for (let x = 0; x < 60; x++) set(x, 0, [220, 220, 220, 255]);
      for (let x = 0; x < 200; x += 7) set(x, 50, [250, 252, 255, 255]);
    });
    expect(busyShare(px, 200, 140)).toBeLessThanOrEqual(BLANK_MAX_SHARE);
    expect(isBlankImage(px, 200, 140)).toBe(true);
  });

  it("calls a page with content not blank, even a sparse one", () => {
    // A line of text: 1% of the pixels, far from the background.
    const px = image(200, 100, [255, 255, 255, 255], (set) => {
      for (let x = 20; x < 120; x++) for (let y = 40; y < 42; y++) set(x, y, [30, 30, 30, 255]);
    });
    expect(busyShare(px, 200, 100)).toBeCloseTo(0.01, 3);
    expect(isBlankImage(px, 200, 100)).toBe(false);
  });

  it("compares with the dominant color, not the first pixel", () => {
    const px = image(50, 50, [250, 250, 250, 255], (set) => set(0, 0, [0, 0, 0, 255]));
    expect(busyShare(px, 50, 50)).toBeCloseTo(1 / 2500, 6);
  });

  it("samples a large image on a grid and treats bad input as busy", () => {
    expect(isBlankImage(image(1200, 900, [255, 255, 255, 255]), 1200, 900)).toBe(true);
    expect(busyShare(new Uint8Array(10), 4, 4)).toBe(1);
    expect(busyShare(new Uint8Array(0), 0, 0)).toBe(1);
  });
});

describe("PNG decoding for the publish check", () => {
  it("decodes RGB rows with each of the five filters to the same pixels", () => {
    const want = decodePng(png(5, 4, 2, 8, rgb(5, 4)))!;
    expect(want.width).toBe(5);
    expect([...want.rgba.subarray(0, 8)]).toEqual([0, 37, 74, 255, 111, 148, 185, 255]);
    for (const filter of [1, 2, 3, 4]) expect(decodePng(png(5, 4, 2, 8, rgb(5, 4), { filter }))!.rgba).toEqual(want.rgba);
  });

  it("decodes grey, grey with alpha, RGBA, 16 bits and palettes to RGBA", () => {
    expect([...decodePng(png(1, 1, 0, 8, [9]))!.rgba]).toEqual([9, 9, 9, 255]);
    expect([...decodePng(png(1, 1, 4, 8, [9, 128]))!.rgba]).toEqual([9, 9, 9, 128]);
    expect([...decodePng(png(1, 1, 6, 8, [1, 2, 3, 4]))!.rgba]).toEqual([1, 2, 3, 4]);
    expect([...decodePng(png(1, 1, 2, 16, [0x1234, 0xabcd, 0xff00]))!.rgba]).toEqual([0x12, 0xab, 0xff, 255]);
    expect([...decodePng(png(2, 1, 3, 8, [1, 0], { palette: [10, 20, 30, 40, 50, 60], trns: [7] }))!.rgba]).toEqual([40, 50, 60, 255, 10, 20, 30, 7]);
  });

  it("gives null for what it does not decode, rather than a wrong answer", () => {
    expect(decodePng(Buffer.from("not a png"))).toBeNull();
    expect(decodePng(png(2, 2, 0, 4, [0, 0]))).toBeNull(); // 4 bits per sample
    expect(decodePng(png(2, 2, 2, 8, rgb(2, 2)).subarray(0, 40))).toBeNull(); // cut short
  });
});

describe("lr publish warns about an empty screenshot", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "lr-blank-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("warns for a uniform PNG and stays silent for one with content", () => {
    writeFileSync(join(dir, "empty.png"), png(60, 40, 2, 8, Array(60 * 40 * 3).fill(250)));
    writeFileSync(join(dir, "page.png"), png(60, 40, 2, 8, rgb(60, 40)));
    expect(inspectMedia(join(dir, "empty.png"))).toEqual({ warning: BLANK_WARNING });
    expect(inspectMedia(join(dir, "page.png"))).toEqual({});
  });
});
