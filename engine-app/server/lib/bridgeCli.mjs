#!/usr/bin/env node
/**
 * `npm run bridge` — the standalone NEXO Local Bridge.
 *
 * Runs on loopback only (127.0.0.1) because the Blender add-on connects from the
 * same machine. Nothing here listens on a public interface, and nothing here
 * accepts an unauthenticated command: see BlenderBridge#callCommand.
 *
 *   npm run bridge                 # port 8787, data in /tmp/nexo-bridge
 *   NEXO_BRIDGE_PORT=9000 npm run bridge
 *   NEXO_BRIDGE_DATA=~/NexoBridge npm run bridge
 */
import { BlenderBridge } from './blenderBridge.mjs';

const port = Number(process.env.NEXO_BRIDGE_PORT || 8787);
const dataDir = process.env.NEXO_BRIDGE_DATA || '/tmp/nexo-bridge';
const host = process.env.NEXO_BRIDGE_HOST || '127.0.0.1';

const bridge = new BlenderBridge({ port, host, dataDir });

const shutdown = async (signal) => {
  // eslint-disable-next-line no-console
  console.log(`\n[bridge] ${signal} — closing`);
  try {
    await bridge.stop();
  } finally {
    process.exit(0);
  }
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

await bridge.start();
// eslint-disable-next-line no-console
console.log(
  [
    `[bridge] NEXO Local Bridge 1.0.0 → http://${host}:${port}`,
    `[bridge] Blender socket      → ws://${host}:${port}/blender`,
    `[bridge] workspace           → ${dataDir}`,
    '[bridge] waiting for Blender… (install blender/nexo_blender_addon.py, then Connect)',
  ].join('\n'),
);
