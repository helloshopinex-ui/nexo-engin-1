#!/usr/bin/env node
/**
 * Copies the standalone player bundle into the editor's public folder.
 *
 * The exporter reads `/player-dist/player.js` at export time, so the editor must
 * be able to serve the *built* player. Run after `npm run build:player`:
 *
 *   npm run build:player && node scripts/sync-player.mjs
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'dist-player/player.js');
const target = resolve(root, 'public/player-dist/player.js');

if (!existsSync(source)) {
  console.error(`[sync-player] ${source} is missing — run "npm run build:player" first.`);
  process.exit(1);
}

mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
const size = statSync(target).size;
console.log(`[sync-player] player.js → public/player-dist (${(size / 1024 / 1024).toFixed(2)} MB)`);
