/**
 * Minimal PNG decoder for QA assertions.
 *
 * Why this exists: the render check used to spawn a *second* Blender just to read
 * the PNG back. On the 8 GB target that second `bpy` competes with the add-on's own
 * Blender, which then died — turning one correct render into four failures. Node has
 * zlib built in, so decode here and leave Blender alone.
 *
 * Supports what Blender actually writes: 8-bit, non-interlaced, colour types 0/2/4/6.
 */
import { inflateSync } from 'node:zlib';

export function decodePng(buffer) {
  if (buffer.subarray(0, 8).toString('binary') !== '\x89PNG\r\n\x1a\n') {
    throw new Error('not a PNG (bad signature)');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
    offset += 12 + length;
  }

  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  if (interlace !== 0) throw new Error('interlaced PNG not supported');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  let pos = 0;

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[pos + x];
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[prevStart + x - channels] : 0;
      let recon;
      switch (filter) {
        case 0: recon = value; break;
        case 1: recon = value + left; break;
        case 2: recon = value + up; break;
        case 3: recon = value + ((left + up) >> 1); break;
        case 4: recon = value + paeth(left, up, upLeft); break;
        default: throw new Error(`bad row filter ${filter}`);
      }
      out[rowStart + x] = recon & 0xff;
    }
    pos += stride;
  }

  return { width, height, channels, colorType, pixels: out };
}

/** Mean luminance (0–1) and the fraction of pixels brighter than `threshold`. */
export function imageStats(png, threshold = 0.05) {
  const { width, height, channels, pixels } = png;
  const total = width * height;
  let sum = 0;
  let bright = 0;
  for (let i = 0; i < total; i += 1) {
    const p = i * channels;
    let luminance;
    if (channels >= 3) luminance = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3 / 255;
    else luminance = pixels[p] / 255;
    sum += luminance;
    if (luminance > threshold) bright += 1;
  }
  return { width, height, mean: sum / total, brightFraction: bright / total, total };
}
