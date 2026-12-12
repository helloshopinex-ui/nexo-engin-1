import { strToU8, zipSync } from 'fflate';
import type { ProjectDocument } from '../engine/types';

/**
 * Web game export.
 *
 * The exporter produces a **real, runnable build**: a zip containing
 *   index.html        — player shell
 *   player.js         — the compiled Nexo Player runtime (fetched at runtime)
 *   scene.json        — the serialised scene document
 *   assets/…          — referenced textures / audio / models
 *   README.txt        — how to run and host it
 *
 * Native targets (Windows / Android) are *not* advertised as working: they are
 * surfaced in the Build panel as "unsupported in this build" with the intended
 * cloud build-service architecture documented, rather than as fake buttons.
 */

export interface ExportOptions {
  project: ProjectDocument;
  /** URL of the compiled player bundle (defaults to `/player.js`). */
  playerUrl?: string;
  includeAssets?: boolean;
  onProgress?: (pct: number, message: string) => void;
}

export interface ExportResult {
  blob: Blob;
  fileName: string;
  size: number;
  fileCount: number;
  warnings: string[];
}

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no" />
    <title>__TITLE__</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      html, body { margin: 0; height: 100%; background: #05070a; overflow: hidden; }
      #renderCanvas { width: 100%; height: 100%; display: block; outline: none; touch-action: none; }
      #hud { position: fixed; inset: 0; pointer-events: none; z-index: 2; }
      #loading {
        position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
        background: radial-gradient(circle at 50% 45%, #12161d 0%, #05070a 70%);
        color: #c7d0e0; font: 500 13px/1.6 ui-sans-serif, system-ui, sans-serif;
        letter-spacing: 0.18em; text-transform: uppercase; z-index: 10; transition: opacity .4s ease;
      }
      #loading.hidden { opacity: 0; pointer-events: none; }
      #paused {
        position: fixed; inset: 0; display: none; align-items: center; justify-content: center;
        flex-direction: column; gap: 10px; background: rgba(5,8,12,.72); z-index: 5;
        color: #e8ecf4; font: 500 14px/1.5 ui-sans-serif, system-ui, sans-serif; letter-spacing: .16em;
      }
      #paused small { color: #7e8a9e; letter-spacing: .06em; font-size: 12px; }
      #err {
        position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
        background: #3a1418; border: 1px solid #7d2733; color: #ffd9de; padding: 10px 14px;
        border-radius: 8px; font: 500 12px/1.5 ui-sans-serif, system-ui, sans-serif; display: none; z-index: 20;
      }
      .brand { position: fixed; right: 14px; bottom: 12px; color: #4b5567; font: 600 10px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: .28em; z-index: 3; }
    </style>
  </head>
  <body>
    <canvas id="renderCanvas" tabindex="0" aria-label="Game viewport"></canvas>
    <div id="hud" role="status" aria-live="polite"></div>
    <div id="loading">Loading</div>
    <div id="paused" role="dialog" aria-label="Paused">PAUSED<small>Press Esc to resume</small></div>
    <div id="err" role="alert"></div>
    <div class="brand">NEXO</div>
    <script type="module" src="./player.js"></script>
  </body>
</html>
`;

function sceneFile(doc: ProjectDocument) {
  return {
    schema: 1 as const,
    project: { id: doc.id, name: doc.name },
    entities: doc.entities.map((e) => ({
      id: e.id,
      name: e.name,
      parentId: e.parentId,
      visible: e.visible,
      transform: e.transform,
      mesh: {
        enabled: e.mesh.enabled,
        primitive: e.mesh.primitive,
        castShadow: e.mesh.castShadow,
        receiveShadow: e.mesh.receiveShadow,
        segments: e.mesh.segments,
      },
      material: e.material,
      light: e.light,
      particles: e.particles,
      terrain: e.terrain,
      water: e.water,
      physics: e.physics,
    })),
    environment: doc.environment,
    physics: { gravity: doc.physics.gravity },
    assets: doc.assets
      .filter((a) => a.url)
      .map((a) => ({ id: a.id, name: a.name, kind: a.kind, url: `assets/${a.name}` })),
    // The HTML game's source ships as index.html; keeping a second copy in
    // scene.json would double the zip for nothing.
    game: { ...doc.game, htmlGame: undefined },
    startMode: doc.entities.some((e) => e.physics?.character && e.physics.character.controller !== 'none')
      ? doc.entities.find((e) => e.physics?.character && e.physics.character.controller !== 'none')?.physics?.character?.controller ?? 'thirdPerson'
      : 'thirdPerson',
  };
}

/**
 * Resolves the player bundle via fetch. In the editor this returns the
 * player build that ships with the app; a production deployment serves it from
 * the same origin.
 */
async function fetchPlayerBundle(playerUrl: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(playerUrl, { cache: 'force-cache' });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * The uploaded HTML game becomes the site's entry document.
 *
 * `index.html` in an exported build *is* the game the user made: if they
 * uploaded `somudrer-par-ban-realistic-v7.html`, opening the zip's index.html
 * must open *that* game, not the Nexo player shell. The original file name is
 * kept alongside (`game.html`) so it can be replaced without re-exporting the
 * engine, and the raw source is preserved byte-for-byte — a game that patches
 * its own HTML or reads `document.documentElement.outerHTML` still behaves.
 *
 * Relative asset paths keep working because everything lands at the site root,
 * and `assets/` from the project is still written next to it.
 */
export function gameEntryDocument(game: { name: string; source: string }, title: string): string {
  const banner = `<!-- ${game.name} · exported from Nexo Engine · ${new Date().toISOString()} -->\n`;
  const source = game.source;
  if (/<html[^>]*>/i.test(source)) return source.replace(/<html[^>]*>/i, (m) => `${m}\n${banner}`);
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1" />\n<title>${escapeHtml(title)}</title>\n${banner}</head>\n<body>\n${source}\n</body>\n</html>\n`;
}

export async function exportWebBuild(options: ExportOptions): Promise<ExportResult> {
  const { project, onProgress } = options;
  const warnings: string[] = [];
  onProgress?.(5, 'Serialising scene');

  const scene = sceneFile(project);
  const files: Record<string, Uint8Array> = {};

  // An uploaded HTML game owns the entry point (see `gameEntryDocument`).
  const htmlGame = project.game?.htmlGame;
  if (htmlGame?.source) {
    files['index.html'] = strToU8(gameEntryDocument(htmlGame, project.name || htmlGame.name));
    files[htmlGame.name.replace(/[^\w.-]+/g, '-')] = strToU8(htmlGame.source);
    onProgress?.(12, 'Wrote the uploaded HTML game as index.html');
  } else {
    files['index.html'] = strToU8(INDEX_HTML.replace('__TITLE__', escapeHtml(project.name || 'Nexo Game')));
  }
  files['scene.json'] = strToU8(JSON.stringify(scene, null, 2));

  onProgress?.(25, 'Bundling player runtime');
  // The player bundle is served from `public/player-dist/player.js` in both dev
  // and production builds, and is written into the zip as `player.js` (which is
  // what index.html loads). A stale/missing bundle produces an explicit warning.
  const playerUrl = options.playerUrl ?? '/player-dist/player.js';
  let player = await fetchPlayerBundle(playerUrl);
  if (!player && options.playerUrl) player = await fetchPlayerBundle('./player-runtime.js');
  if (player) {
    files['player.js'] = player;
  } else {
    warnings.push(
      'The compiled player runtime was not available, so player.js could not be included. ' +
        'Build it with `npm run build:player` and copy dist-player/player.js to public/player-dist/player.js, then export again.',
    );
    files['MISSING-player.js.txt'] = strToU8(
      'This build is missing player.js.\n\nRun: npm run build:player\nThen copy dist-player/player.js into the editor public/player-dist/ folder and export again.\n',
    );
  }

  onProgress?.(55, 'Packing assets');
  let assetCount = 0;
  for (const asset of project.assets) {
    if (!asset.url) continue;
    try {
      const res = await fetch(asset.url);
      if (!res.ok) continue;
      files[`assets/${asset.name}`] = new Uint8Array(await res.arrayBuffer());
      assetCount++;
    } catch {
      warnings.push(`Asset "${asset.name}" was referenced but could not be read.`);
    }
  }

  files['README.txt'] = strToU8(
    [
      `${project.name} — exported from Nexo Engine`,
      '',
      'Contents',
      htmlGame?.source ? `  index.html   Your uploaded game (${htmlGame.name})` : '  index.html   Player shell',
      '  player.js    Nexo Player runtime (WebGL2 + WebGPU where available)',
      '  scene.json   Serialised scene document',
      '  assets/      Referenced project assets',
      '',
      'Running',
      '  ES modules and fetch() require an http(s) origin.',
      '  From this folder run:  python3 -m http.server 8080',
      '  Then open:             http://localhost:8080',
      '',
      'Hosting',
      '  Upload the folder contents to any static host (S3 + CloudFront, Netlify, Vercel, GitHub Pages).',
      '  Serve with correct MIME types; .js must be application/javascript.',
      '',
      `Exported ${new Date().toISOString()}`,
      `Nexo Engine build · scene schema v${scene.schema}`,
    ].join('\n'),
  );

  onProgress?.(80, 'Compressing build');
  const zipped = zipSync(files, { level: 6 });
  onProgress?.(100, 'Build complete');

  const safeName = (project.name || 'nexo-game')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'nexo-game';
  const fileName = `${safeName}-web.zip`;
  const blob = new Blob([zipped as unknown as BlobPart], { type: 'application/zip' });

  return {
    blob,
    fileName,
    size: blob.size,
    fileCount: Object.keys(files).length,
    warnings: warnings.concat(assetCount === 0 && project.assets.length > 0 ? ['No asset files were embedded (asset URLs missing).'] : []),
  };
}

/** Project archive (editor-importable .nexo.json) for source control. */
export function exportProjectFile(project: ProjectDocument): Blob {
  return new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
}

/**
 * Reads a `.nexo` project file back into a document.
 *
 * Validation is deliberately strict about the schema version and the shape of
 * the parts the renderer depends on, so a hand-edited or truncated file fails
 * with a readable error instead of corrupting the workspace.
 */
export function importProjectFile(text: string): ProjectDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  const doc = parsed as Partial<ProjectDocument>;
  if (!doc || typeof doc !== 'object') throw new Error('Project file is empty.');
  if (doc.schema !== 1) throw new Error(`Unsupported project schema ${String(doc.schema)} — this editor reads schema 1.`);
  if (!Array.isArray(doc.entities)) throw new Error('Project file has no entity list.');
  if (!doc.environment || !doc.renderer) throw new Error('Project file is missing world settings.');

  const now = Date.now();
  return {
    ...(doc as ProjectDocument),
    // Re-key on import so an incoming file never overwrites an existing project.
    id: `prj_${Math.random().toString(36).slice(2, 12)}`,
    name: (doc.name ?? 'Imported project').slice(0, 120),
    createdAt: doc.createdAt ?? now,
    updatedAt: now,
    game: doc.game ?? { inputActions: [], uiScreens: [] },
    animations: doc.animations ?? [],
    shaderGraphs: doc.shaderGraphs ?? [],
    assets: doc.assets ?? [],
    materials: doc.materials ?? [],
    physics: doc.physics ?? { gravity: [0, -9.81, 0], substeps: 2, fixedTimestep: 1 / 60, enableCCD: false },
    editor: doc.editor ?? { cameraPosition: [7.4, 4, 10.2], cameraTarget: [0.4, 1.15, 0.2], activeTool: 'move' },
  };
}

/** Triggers a browser download for a blob. */
export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );
}
