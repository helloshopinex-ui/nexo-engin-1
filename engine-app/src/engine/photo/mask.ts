/**
 * Reference-photo analysis.
 *
 * This is the browser port of `native/mask.cpp` (the engine's C++ core). The two
 * must agree; `qa/checkMask.mjs` runs the same synthetic photo through the native
 * binary and through this file and fails if the numbers drift.
 *
 * Why a port instead of only WASM: the app has to work offline on a machine with
 * no Emscripten toolchain, and the analysis is ~5 ms on a 512 px proxy, so a
 * mirrored implementation is the pragmatic choice. The C++ file stays the
 * reference implementation (and is what a native build would call).
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface PhotoSeed {
  /** Horizontal position in metres from the frame centre (≈ ±10 m at z ≈ 2–18). */
  x: number;
  /** Depth in metres in front of the camera. */
  z: number;
  scale: number;
}

export interface PhotoAnalysis {
  width: number;
  height: number;
  skyFraction: number;
  horizonY: number;
  palette: Rgb[];
  seeds: PhotoSeed[];
  sky: Rgb;
  ground: Rgb;
  /** Mean luminance of the frame, 0..1 — what a light meter would read. */
  meanLuma: number;
  /** The proxy RGBA buffer, so callers can sample regions the mask left out. */
  image: Uint8ClampedArray;
  mask: Uint8Array;
}

const lumaOf = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Weighted colour distance, same weights as the C++ core. */
function chromaDistance(px: Uint8ClampedArray, i: number, ref: Rgb): number {
  const dr = px[i] / 255 - ref.r;
  const dg = px[i + 1] / 255 - ref.g;
  const db = px[i + 2] / 255 - ref.b;
  return 0.35 * Math.abs(dr) + 0.45 * Math.abs(dg) + 0.2 * Math.abs(db);
}

/**
 * Flood fill from the top edge. The reference colour is the running average of
 * the top row and fades as the fill walks down, so a gradient sky stays in one
 * piece while a white wall under it does not get eaten.
 */
export function segmentSky(data: Uint8ClampedArray, w: number, h: number, tolerance = 0.18): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (w <= 0 || h <= 0) return mask;

  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let x = 0; x < w; x++) {
    const i = x * 4;
    sr += data[i];
    sg += data[i + 1];
    sb += data[i + 2];
  }
  const avg: Rgb = { r: sr / w / 255, g: sg / w / 255, b: sb / w / 255 };

  // Sky is blue-dominant or bright neutral haze; requiring that up front is what
  // stops the fill leaking into warm sand once the reference has faded.
  const topBlue = avg.b - avg.r;
  const topIsBright = (avg.r + avg.g + avg.b) / 3 > 0.55;

  const stack: number[] = [];
  for (let x = 0; x < w; x++) stack.push(x);
  const maxIterations = w * h * 2;
  let iterations = 0;

  while (stack.length && iterations++ < maxIterations) {
    const index = stack.pop()!;
    const x = index % w;
    const y = (index - x) / w;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    if (mask[index]) continue;
    const i = index * 4;
    const mix = y / h;
    const local: Rgb = {
      r: avg.r * (1 - 0.18 * mix),
      g: avg.g * (1 - 0.18 * mix),
      b: avg.b * (1 - 0.12 * mix),
    };
    const pr = data[i] / 255;
    const pg = data[i + 1] / 255;
    const pb = data[i + 2] / 255;
    const blueDominance = pb - pr;
    const skyTinted = topBlue > 0.06 ? blueDominance >= topBlue * 0.55 : (pr + pg + pb) / 3 >= 0.62;
    if (!skyTinted) continue;
    if (chromaDistance(data, i, local) > tolerance) continue;
    if (topIsBright && (pr + pg + pb) / 3 < 0.25) continue;
    mask[index] = 255;
    if (x > 0) stack.push(index - 1);
    if (x + 1 < w) stack.push(index + 1);
    if (y + 1 < h) stack.push(index + w);
  }

  // Close one-pixel holes along the skyline.
  for (let y = 1; y + 1 < h; y++) {
    for (let x = 1; x + 1 < w; x++) {
      const i = y * w + x;
      if (mask[i]) continue;
      if (mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]) mask[i] = 255;
    }
  }
  return mask;
}

/** Median of the per-column sky bottom, i.e. the horizon as a 0..1 fraction. */
export function horizonFraction(mask: Uint8Array, w: number, h: number): number {
  const perColumn: number[] = [];
  for (let x = 0; x < w; x++) {
    let last = -1;
    for (let y = 0; y < h; y++) {
      if (mask[y * w + x]) last = y;
      else if (last >= 0 && y > last + 2) break;
    }
    if (last >= 0) perColumn.push((last + 1) / h);
  }
  if (!perColumn.length) return 0.5;
  perColumn.sort((a, b) => a - b);
  return perColumn[Math.floor(perColumn.length / 2)];
}

/** Dominant colours from a 4-bit-per-channel histogram. */
export function extractPalette(data: Uint8ClampedArray, w: number, h: number, maxColors = 6): Rgb[] {
  const buckets = Array.from({ length: 16 * 16 * 16 }, () => ({ r: 0, g: 0, b: 0, count: 0 }));
  const pixels = w * h;
  for (let i = 0; i < pixels; i++) {
    const p = i * 4;
    const key = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4);
    const bucket = buckets[key];
    bucket.r += data[p];
    bucket.g += data[p + 1];
    bucket.b += data[p + 2];
    bucket.count++;
  }
  const order = buckets
    .map((_, i) => i)
    .sort((a, b) => buckets[b].count - buckets[a].count);

  const out: Rgb[] = [];
  for (const key of order) {
    if (out.length >= maxColors) break;
    const bucket = buckets[key];
    if (bucket.count < pixels / 400) continue;
    const c: Rgb = {
      r: bucket.r / bucket.count / 255,
      g: bucket.g / bucket.count / 255,
      b: bucket.b / bucket.count / 255,
    };
    const duplicate = out.some((o) => Math.abs(o.r - c.r) + Math.abs(o.g - c.g) + Math.abs(o.b - c.b) < 0.12);
    if (!duplicate) out.push(c);
  }
  return out;
}

/** Deterministic LCG, identical to the C++ one. */
function lcg(seed: number) {
  let s = (seed || 1) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 8) / 16777216;
  };
}

const ZONES: Record<string, [number, number]> = {
  all: [0, 1],
  left: [0, 0.4],
  center: [0.3, 0.7],
  right: [0.6, 1],
};

/** Places props on ground pixels, never in the sky; nearer to the camera = bigger. */
export function seedProps(
  mask: Uint8Array,
  w: number,
  h: number,
  count: number,
  zone: 'left' | 'center' | 'right' | 'all',
  seed: number,
): PhotoSeed[] {
  if (w <= 0 || h <= 0 || count <= 0) return [];
  const horizon = horizonFraction(mask, w, h);
  const rand = lcg(seed);
  const [lo, hi] = ZONES[zone] ?? ZONES.all;
  // Bottom of the sky per column: a ridge or tree line sits above the median
  // horizon, so sampling "below the horizon" alone would still land in sky.
  const skyBottom = new Int32Array(w).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (mask[y * w + x]) skyBottom[x] = y;
  }
  const medianRow = Math.floor(horizon * h);
  const out: PhotoSeed[] = [];
  let attempts = 0;
  while (out.length < count && attempts++ < count * 400) {
    const x = Math.min(w - 1, Math.floor((lo + (hi - lo) * rand()) * w));
    const yStart = Math.min(h - 1, Math.max(skyBottom[x], medianRow) + 1);
    const band = Math.max(1, h - yStart);
    const depth = rand(); // 0 = just below the sky, 1 = bottom of frame
    // Bias toward the near ground (the bottom of the frame) so props actually
    // land where the camera can see them, then clamp into the ground band.
    const biased = Math.pow(depth, 1.6);
    const y = Math.min(h - 1, yStart + Math.floor(biased * band));
    // Mask: 255 = sky, 0 = ground. Reject sky pixels, keep ground.
    if (y >= h || mask[y * w + x] !== 0) continue;
    out.push({ x: (x / w - 0.5) * 20, z: 1.6 + (y - yStart) / band * 16, scale: 0.55 + depth * 1.45 });
  }
  return out;
}

/** Average colour of a masked region (mask value 255 = include). */
function average(data: Uint8ClampedArray, mask: Uint8Array, w: number, h: number, want: 0 | 255): Rgb {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (mask[i] !== want) continue;
    const p = i * 4;
    r += data[p];
    g += data[p + 1];
    b += data[p + 2];
    n++;
  }
  if (!n) return { r: 0.5, g: 0.5, b: 0.5 };
  return { r: r / n / 255, g: g / n / 255, b: b / n / 255 };
}

/**
 * Full analysis of one image.
 *
 * `data` is the RGBA buffer of a *proxy* image (the caller downscales to ≤512 px
 * first — the analysis does not need the full resolution and the user's upload
 * may be a 6000 px photo).
 */
export function analysePhoto(data: Uint8ClampedArray, w: number, h: number, seed = 12345): PhotoAnalysis {
  const mask = segmentSky(data, w, h);
  const horizonY = horizonFraction(mask, w, h);
  const palette = extractPalette(data, w, h, 6);
  const seeds = seedProps(mask, w, h, 6, 'all', seed);
  let skyCount = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) skyCount++;
  return {
    width: w,
    height: h,
    skyFraction: skyCount / (w * h),
    horizonY,
    palette,
    seeds,
    sky: average(data, mask, w, h, 255),
    ground: average(data, mask, w, h, 0),
    meanLuma: meanLuma(data),
    image: data,
    mask,
  };
}

/** Mean luma 0..1, used for exposure matching. */
export function meanLuma(data: Uint8ClampedArray): number {
  let sum = 0;
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) sum += lumaOf(data[i], data[i + 1], data[i + 2]);
  return sum / pixels;
}

export const rgbToHex = (c: Rgb): string => {
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
};
