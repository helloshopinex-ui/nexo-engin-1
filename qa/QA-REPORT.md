# Kosmos Engine — test & QA report

_Last full run: 2026-12-04 (dev server on :5173, headless Chromium + SwiftShader)._

## 1. Automated suites

All suites drive the real editor in a browser through Playwright, against the
live Vite dev server, and fail on page errors as well as on wrong behaviour.

| Suite | File | Steps | Result |
| --- | --- | --- | --- |
| A — editor core | `qa/suiteA.mjs` | 12 | **12 / 12 OK**, 0 page errors |
| B — authoring surfaces | `qa/suiteB.mjs` | 11 | **11 / 11 OK**, 0 page errors |
| C — persistence & export | `qa/suiteC.mjs` | 9 | **9 / 9 OK**, 0 console messages |
| Player smoke test | `qa/smokePlayer.mjs` | 1 | **OK** — exported zip plays |

Shared harness: `qa/lib.mjs` (login → create project → wait for engine, plus
screenshot/click/fill helpers). Screenshots land next to the suites
(`71-suiteA.png` … `86-player-export.png`).

Run:

```bash
cd qa
node suiteA.mjs      # editor core        (~2 min)
node suiteB.mjs      # authoring surfaces (~3 min)
node suiteC.mjs      # save/export/agent  (~3 min, writes export-build.zip)
node smokePlayer.mjs # unpacks + plays the exported build
```

### What each suite proves

**A — editor core**
1. Hierarchy lists the 10 starter objects.
2. Row click loads the inspector (Chrome Block).
3. `position.y` edit writes through to the document (0.75 → 2.4).
4. Undo restores 0.75, redo re-applies 2.4 (history is snapshot-based).
5. Rename in the inspector updates the hierarchy (`QA Block`).
6. `+` add-object popover creates a Cylinder (10 → 11).
7. `Delete` removes it (11 → 10).
8. `W`/`R` switch the gizmo (`aria-pressed`).
9. Console command creates and selects `QA Sphere`.
10. Palette/weather changes do not throw.
11. Autosave chip reports `saved … ago`.
12. No page errors.

**B — authoring surfaces**
1. Material tab edits the base colour (`#22AA88`).
2. World panel drives time of day and weather (→ snow).
3. Quality preset → `low` drops the render scale 1.00 → 0.55.
4. Physics panel reports a Havok status.
5. Terrain regenerate runs in a worker.
6. Play mode renders through a runtime camera, then Stop restores the editor
   camera and `kosmos_editor_camera`.
7. Shader graph compiles its preview.
8. HUD designer appends a label.
9. Script editor loads a template and checks syntax.
10. Profiler/debugger render live data.
11. No page errors.

**C — persistence, export and the agent bridge**
1. `Kosmos.call` without a grant is denied.
2. A scoped grant reads `scene.list` (10 objects) but is denied `project.export`.
3. Export → **Build web game** → download produces `*-web.zip` (≈626 KB).
4. The zip really contains `index.html`, `player.js`, `scene.json`, `README.txt`
   (`qa/export-listing.txt`), and `scene.json` carries all 10 entities plus world,
   game and start-mode data.
5. Builds panel → **Queue HTML5** ends in a `succeeded` job.
6. Settings shows General / Account / Shortcuts / About, with the shortcut table.
7. Save + reload returns to the hub with the project listed.
8. Reopening the project restores all 10 objects.
9. No console noise.

**Player smoke test** — `qa/export-run/` is served over `python3 -m http.server`
and opened in Chromium: WebGL2 context up, Babylon 9.38 boots, scene builds,
HUD renders, `[kosmos-player] scene ready · 10 entities` in the console, zero
failed requests, screenshot `86-player-export.png`.

## 2. Static checks

| Check | Result |
| --- | --- |
| `npx tsc -p tsconfig.app.json --noEmit` | clean |
| `npx tsc -b` (used by `npm run build`) | clean |
| `npx vitest run` | 22 / 22 passing |
| `npx oxlint` | 0 errors (warnings only, incl. the 2.5 MB prebuilt player bundle) |
| `npx vite build` | OK — `dist/` (8.7 MB incl. `player-dist/player.js`) |
| `npm run build:player` + `node scripts/sync-player.mjs` | OK — `player.js` 2.57 MB |

## 3. Bugs found and fixed by this test round

| # | Symptom | Root cause | Fix |
| --- | --- | --- | --- |
| 1 | Undo/redo buttons never enabled | `useEditor((s) => s.canUndo)` subscribes to a stable function reference, so `disabled` was frozen at mount | subscribe to `historyVersion`, read `canUndo()` at render (`TopBar.tsx`) |
| 2 | First edit of a drag burst could not be undone | merge branch of `HistoryStack.push` overwrote the stored snapshot with the *new* doc | keep the pre-burst snapshot, only advance `at` (`state/history.ts`) |
| 3 | Crash on an unknown sky preset — `Cannot read properties of undefined (reading 'zenith')` | `SKY_PRESETS[settings.skybox]` used unguarded | `?? SKY_PRESETS.studio` fallbacks (`EnvironmentRig.ts`) |
| 4 | Inspector colour fields were unaddressable | `ColorField` had no hook | optional `dataProp` → `data-prop="material.baseColor" / "material.emissive"` |
| 5 | Export stalled at "Bundling player runtime" | dev server proxied `/player-dist/player.js` **to itself** for 2.5 MB; a restart left it `EADDRNOTAVAIL` and the build hung forever | file is under `public/`, so the self-proxy was deleted (`vite.config.ts`) |
| 6 | Builds panel "Queue HTML5" did nothing locally | called `cloud.queueBuild()` (transport only) instead of the local-first wrapper | `cloud.queueBuildFor(doc, target)` + local artifact regeneration in `BottomPanels.tsx` |
| 7 | Exported build never left "Loading scene…" | (a) `Vector3.TransformNormal` got a `Float32Array` shim instead of a Babylon matrix → `TypeError` in `createLight`, and `start()` had no error handling so the overlay stayed up; (b) IBL/particle textures pointed at `env/*.png` files that are not in the zip | real `Matrix.RotationYawPitchRoll`, try/catch around scene build, procedural equirect IBL + canvas dot texture |
| 8 | Exported scene framed the empty back of the level | third-person camera always pivoted on a non-existent player, and at yaw −π/2 it looked along −Z | frame the mesh bounds and look from +Z when there is no character (`frameScene`) |
| 9 | Sky dome was washed out by fog | `disableDepthWrite` only; fog still applied | `skyMat.fogEnabled = false` |

## 4. Known limitations

- SwiftShader runs the editor at 2–5 FPS; all step timings are environment-bound,
  not app performance. Screenshots are throttled accordingly.
- Native export targets (Windows/Android) are shown as *planned* and require the
  cloud build service; only the HTML5 build is produced locally.
- Cloud sync, grants and build jobs are simulated by the local transport unless a
  backend is configured (`cloudClient.ts`).
- Physics in the player uses the same Havok path as the editor; on machines
  without WASM SIMD it degrades to the kinematic controller.
