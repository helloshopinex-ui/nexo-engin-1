/** Builds a synthetic reference photo (gradient sky, ridge line, ground) as PPM + PNG-free RGBA. */
import fs from 'node:fs';
const w = 320, h = 200;
const buf = Buffer.alloc(w * h * 3);
const write = (path) => {
  const header = Buffer.from(`P6\n${w} ${h}\n255\n`, 'ascii');
  fs.writeFileSync(path, Buffer.concat([header, buf]));
};
const horizon = 0.42, ridge = 0.36;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    const t = y / h;
    let r, g, b;
    const ridgeAt = ridge + 0.04 * Math.sin((x / w) * Math.PI * 3);
    if (t < ridgeAt) {
      // blue gradient sky
      r = 60 + 120 * t; g = 110 + 110 * t; b = 200 + 40 * t;
    } else if (t < horizon) {
      // distant hills: dark green
      r = 52; g = 74; b = 55;
    } else {
      // ground: warm sand/soil, slightly noisier
      const n = ((x * 37 + y * 91) % 23) - 11;
      r = 128 + n; g = 106 + n; b = 76 + n;
    }
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b;
  }
}
write('/home/user/engine-app/qa/fixtures-photo.ppm');
// Dump the same pixels as JSON RGBA for the TS side.
const rgba = [];
for (let i = 0; i < w * h; i++) rgba.push(buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2], 255);
fs.writeFileSync('/home/user/engine-app/qa/fixtures-photo.json', JSON.stringify({ w, h, rgba }));
console.log('wrote fixtures', w, h);
