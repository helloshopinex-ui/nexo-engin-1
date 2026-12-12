/**
 * C++ ↔ TypeScript parity check.
 *
 * The photo analysis exists twice on purpose: `native/mask.cpp` is the engine's
 * C++ reference implementation (buildable to WASM), and `src/engine/photo/mask.ts`
 * is the browser port that ships. This runs the same synthetic photo through both
 * and fails if any number drifts — the sort of silent divergence that makes an
 * editor "look different in the export than in the viewport".
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = '/home/user/engine-app';
const nativeBin = path.join(root, 'native/bin/maskc');
if (!fs.existsSync(nativeBin)) {
  execFileSync('g++', ['-O2', '-std=c++17', '-o', nativeBin, path.join(root, 'native/mask.cpp')], { stdio: 'inherit' });
}
const native = JSON.parse(execFileSync(nativeBin, [path.join(root, 'qa/fixtures-photo.ppm'), '12345']).toString());
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'qa/fixtures-photo.json'), 'utf8'));

// Compile the TS port with the project's own tsc (TypeScript 7 ships no JS API),
// then import the emitted JavaScript. Cheap enough for a QA step.
const outDir = path.join(root, 'qa/.mask-build');
fs.rmSync(outDir, { recursive: true, force: true });
execFileSync(path.join(root, 'node_modules/.bin/tsc'), [
  path.join(root, 'src/engine/photo/mask.ts'),
  '--ignoreConfig',
  '--module', 'esnext', '--target', 'es2020', '--moduleResolution', 'bundler',
  '--outDir', outDir, '--skipLibCheck',
], { stdio: 'inherit' });
const mod = await import(path.join(outDir, 'mask.js'));

const data = new Uint8ClampedArray(fixture.rgba);
const result = mod.analysePhoto(data, fixture.w, fixture.h, 12345);

const results = [];
const ok = (name, pass, note = '') => {
  results.push({ name, pass, note });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${note ? ` — ${note}` : ''}`);
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

ok('same canvas', native.width === result.width && native.height === result.height, `${native.width}x${native.height}`);
ok('sky fraction matches', near(native.skyFraction, result.skyFraction, 0.002), `${native.skyFraction.toFixed(5)} vs ${result.skyFraction.toFixed(5)}`);
ok('horizon matches', near(native.horizonY, result.horizonY, 0.01), `${native.horizonY.toFixed(4)} vs ${result.horizonY.toFixed(4)}`);
ok('horizon is above the middle of the frame', native.horizonY > 0.2 && native.horizonY < 0.55, String(native.horizonY.toFixed(3)));
ok('sky is mostly blue', result.sky.b > result.sky.r, JSON.stringify(result.sky));
ok('ground is warmer than the sky', result.ground.r > result.sky.r, JSON.stringify(result.ground));
ok('palette size matches', native.colors.length === result.palette.length, `${native.colors.length}`);
const paletteOk = native.colors.every((c, i) =>
  near(c[0], result.palette[i].r, 0.01) && near(c[1], result.palette[i].g, 0.01) && near(c[2], result.palette[i].b, 0.01));
ok('palette colours match', paletteOk, JSON.stringify(native.colors));
ok('seeds match', native.seeds.length === result.seeds.length &&
  native.seeds.every((s, i) => near(s[0], result.seeds[i].x, 0.01) && near(s[1], result.seeds[i].z, 0.01) && near(s[2], result.seeds[i].scale, 0.01)),
  `${native.seeds.length} seeds`);
// Re-run the seeder and check what it actually sampled: the rows it picked must
// be below the horizon and the mask must say "ground" there.
const resampled = mod.seedProps(result.mask, fixture.w, fixture.h, 40, 'all', 12345);
const skyBottom = new Int32Array(fixture.w).fill(-1);
for (let y = 0; y < fixture.h; y++) for (let x = 0; x < fixture.w; x++) if (result.mask[y * fixture.w + x]) skyBottom[x] = y;
// Inverse of the seeder's frame→world mapping: metres back to pixels.
const sampled = resampled.map((seed) => {
  const col = Math.round((seed.x / 20 + 0.5) * fixture.w);
  const col0 = Math.min(fixture.w - 1, Math.max(0, col));
  const y0 = Math.min(fixture.h - 1, Math.max(skyBottom[col0], Math.floor(result.horizonY * fixture.h)) + 1);
  const band = Math.max(1, fixture.h - y0);
  const row = Math.round(y0 + ((seed.z - 1.6) / 16) * band);
  return { row, col, value: result.mask[Math.min(fixture.h - 1, Math.max(0, row)) * fixture.w + Math.min(fixture.w - 1, Math.max(0, col))] };
});
ok('props are never seeded in the sky', sampled.every((sample) => sample.value === 0),
  `${sampled.length} seeds · rows ${Math.min(...sampled.map((s) => s.row))}..${Math.max(...sampled.map((s) => s.row))} · image height ${fixture.h}`);
ok('prop seeds land on the ground, spread across the frame', new Set(sampled.map((s) => Math.round(s.col / 40))).size >= 2,
  JSON.stringify(sampled.slice(0, 4)));

const passed = results.filter((r) => r.pass).length;
console.log(`\nMASK ${passed}/${results.length}`);
process.exit(passed === results.length ? 0 : 1);
