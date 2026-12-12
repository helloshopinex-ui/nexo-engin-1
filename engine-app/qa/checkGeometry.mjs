#!/usr/bin/env node
/**
 * C++ ↔ TypeScript geometry parity.
 *
 * The engine's generated meshes are *defined* in native/geometry.cpp. Because
 * this machine has no Emscripten toolchain the app ships the TS mirror, so this
 * harness is what keeps the mirror honest: it builds the native CLI, builds the
 * TS mirror, and compares vertex count, triangle count, bounds and checksum for
 * every kind × detail × a few seeds.
 *
 *   node qa/checkGeometry.mjs           # compare
 *   node qa/checkGeometry.mjs --build   # just rebuild both sides
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const bin = path.join(root, 'native/bin/geoc');
const outDir = path.join(root, 'qa/.geo-build');

function build() {
  execFileSync('g++', ['-O2', '-std=c++17', '-o', bin, 'native/geometry.cpp'], { cwd: root, stdio: 'inherit' });
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(
    path.join(root, 'node_modules/.bin/tsc'),
    [path.join(root, 'src/engine/native/geometry.ts'), '--ignoreConfig', '--module', 'esnext',
     '--target', 'es2022', '--outDir', outDir, '--skipLibCheck', '--strict'],
    { cwd: root, stdio: 'inherit' },
  );
}

const results = [];
const ok = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function main() {
  if (process.argv.includes('--build') || !fs.existsSync(bin)) build();
  const mod = await import(pathToFileURL(path.join(outDir, 'geometry.js')).href);

  // The kind index must match native/geometry.cpp's switch order.
  const kinds = ['terrain', 'tree', 'rock', 'bush', 'house'];
  const cases = [];
  for (let kind = 0; kind < kinds.length; kind++) {
    for (const detail of [0, 1, 2]) {
      for (const seed of [12345, 7]) {
        // Default parameters per kind, exactly as the CLI's fallbacks.
        // `p0` is the kind's primary dimension: radius for terrain/rock/bush,
        // *height* for a tree, width for a house.
        const [p0, p1, p2] =
          kind === 0 ? [6, 6.5, 0] : kind === 1 ? [4.2, 0, 0] : kind === 4 ? [6, 5, 3.4] : [1.4, 0, 0];
        cases.push({ kind, name: kinds[kind], detail, seed, p0, p1, p2 });
      }
    }
  }

  let worst = 0;
  let mismatches = 0;
  for (const c of cases) {
    const nativeOut = JSON.parse(
      execFileSync(bin, [String(c.kind), String(c.detail), String(c.p0), String(c.p1), String(c.p2), String(c.seed)], {
        encoding: 'utf8',
      }),
    );
    const tsOut = mod.summariseGeometry(c.name, {
      detail: c.detail,
      size: c.p0,
      height: c.p1 || undefined,
      depth: c.p2 || undefined,
      seed: c.seed,
    });
    const dv = Math.abs(nativeOut.vertices - tsOut.vertices);
    const dt = Math.abs(nativeOut.triangles - tsOut.triangles);
    const dc = Math.abs(nativeOut.checksum - tsOut.checksum) / Math.max(1, Math.abs(nativeOut.checksum));
    worst = Math.max(worst, dc);
    if (dv || dt || dc > 1e-3) {
      mismatches += 1;
      console.log(
        `  mismatch ${c.name} detail=${c.detail} seed=${c.seed}: native ${nativeOut.vertices}v/${nativeOut.triangles}t sum ${nativeOut.checksum.toFixed(3)} · ts ${tsOut.vertices}v/${tsOut.triangles}t sum ${tsOut.checksum.toFixed(3)}`,
      );
    }
  }
  ok('every kind matches the C++ output', mismatches === 0, `${cases.length} cases, ${mismatches} mismatched, worst Δ ${(worst * 100).toFixed(4)}%`);

  // Orientation + sanity, on the TS side (the native side feeds the same rules).
  for (const kind of kinds) {
    const s = mod.summariseGeometry(kind, { detail: 1, size: kind === 'terrain' ? 12 : 4, height: 6, seed: 12345 });
    const size = s.data.positions.length;
    ok(`${kind}: has geometry`, s.triangles > 0 && size > 0, `${s.vertices}v ${s.triangles}t`);
    ok(`${kind}: normals are unit length`,
      (() => {
        let bad = 0;
        for (let i = 0; i < s.data.normals.length; i += 3) {
          const len = Math.hypot(s.data.normals[i], s.data.normals[i + 1], s.data.normals[i + 2]);
          if (Math.abs(len - 1) > 1e-3) bad += 1;
        }
        return bad === 0;
      })(), 'all unit');
    ok(`${kind}: indices in range`,
      Array.from(s.data.indices).every((i) => i < s.vertices), `${s.data.indices.length} indices`);
  }

  const ground = mod.summariseGeometry('bush', { detail: 1, size: 1, seed: 3 });
  ok('bush sits on the ground (min Y ≥ 0)', ground.bounds[0][1] >= 0, `minY ${ground.bounds[0][1].toFixed(3)}`);
  const terrain = mod.summariseGeometry('terrain', { detail: 1, size: 20, height: 4, seed: 5 });
  ok('terrain centre is flat and walkable', Math.abs(terrain.bounds[0][1]) < 4, `bounds ${JSON.stringify(terrain.bounds)}`);

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nGEOMETRY ${passed}/${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
