# NEXO Engine

A browser-native 3D game engine and editor: scene authoring, PBR materials and
IBL, Havok physics, terrain, a script editor, a shader graph, a HUD designer,
profiler/debugger, cloud projects and a one-click **HTML5 export that really
runs**.

![Editor](qa/93-editor-nexo.png)

_A village staged in the editor with the node library (WebGPU):_ `qa/handover-village.png`
· _the AI adding and framing a tree:_ `qa/k1-after-tree.png`

**The 3D library.** Every model you upload becomes a card that *is* the model —
a thumbnail rendered from its own geometry, with no file name anywhere. Add as
many as you like: they live in this browser's IndexedDB, the app asks for
persistent storage on first open, and there is no delete button. A reload, a hard
reload or a browser restart leaves every model in place, and dragging a card into
the viewport inserts it.

_Models uploaded and shown by themselves:_ `qa/library-grid.png`

**Scene from a photo.** Drop a reference photo into the viewport and the engine
measures its sky, horizon, palette and light, then rebuilds the place as a real
3D scene: the photo's sky is painted on the sky dome, its near ground is tiled
into the floor and the ridge, the skyline becomes a heightmap, and the camera is
solved to the photo's own horizon so the framing matches.

_Reference photo_ `qa/reference-photo.png` — _rebuilt scene in the editor_ `qa/photo-rebuild.png`.
The whole pipeline is covered by suite M (`qa/suiteM.mjs`, 10/10).

> **Brand:** NEXO Engine (renamed from Kosmos). The mark is `public/nexo-mark.svg`, traced from the supplied artwork; icons and the PWA manifest live beside it.

## Quick start

```bash
npm install
cp .env.example .env   # this repo's .env already points at project bymijbcvgwbvyglewlip
npm run dev:full       # editor (:5173) + local AI orchestrator (:8790)
# or separately:
npm run dev            # http://localhost:5173 (bind 0.0.0.0)
npm run ai:server      # AI orchestrator on :8790 (needs provider keys)
```

Sign-in has two paths:

- **Cloud account** — real **Supabase Auth** with **Google OAuth 2.0 (PKCE)** and
  email/password verified server-side. Setup (Google Cloud client, redirect URLs,
  schema, RLS) is in [`docs/AUTH-SETUP.md`](docs/AUTH-SETUP.md).
- **This device** — a **local account** with no server at all: PBKDF2-SHA256
  (210 000 iterations) hash + salt in IndexedDB, no network, no sync. Works
  offline and before any backend exists. The starter scene ships eleven authored objects so
every panel has something to edit.

| Script | What it does |
| --- | --- |
| `npm run dev` | editor dev server on :5173 |
| `npm run ai:server` | local AI orchestrator on :8790 (holds the provider keys) |
| `npm run dev:full` | both of the above, with prefixed logs |
| `npm run build` | type-check (`tsc -b`) + production editor build → `dist/` |
| `npm run build:player` | standalone player runtime → `dist-player/player.js` |
| `node scripts/sync-player.mjs` | copies the player bundle into `public/player-dist/` so exports include it |
| `npm run preview` | serve `dist/` on :4173 |
| `npm run typecheck` | app-only type check |
| `npm test` | Vitest unit suite |

> **Exporting requires the player bundle.** Run `npm run build:player` and
> `node scripts/sync-player.mjs` once. Without it the exporter still produces a
> zip but flags the missing runtime as a warning instead of failing silently.

## What is in the editor

**Scene** — hierarchy with grouping, multi-select, rename, add/duplicate/delete,
transform gizmos (move/rotate/scale), frame-selection, snapshot undo/redo with
merge-coalesced drags, autosave.

**Node library** — 34 kinds. Primitives: box, sphere, cylinder, cone, capsule,
torus, **torus knot**, plane, disc, **wedge**, **hexagon**, **pyramid**, **tube**.
Props (one node, several shaded parts, nothing to model): **tree**, **pine tree**,
**bush**, **rock**, **house**, **arch**, **pillar**, **fence**, **staircase**.
World/lights/gameplay: ground, terrain, water, four light types, camera,
character, particles, trigger volume, empty, GLB model.
The in-viewport **quick-add palette** (`Shift+A`, or the **Add** button in the
corner) filters and inserts any of them without leaving the canvas, and the
new node is framed automatically.

**Rendering** — Babylon.js 9 with WebGPU where available and WebGL2 fallback
(the render loop is exception-guarded: a failing frame degrades the effect chain,
then disables it, and a watchdog restarts a genuinely frozen loop — the HUD shows
`Renderer stalled — recovering` if that ever happens),
PBR materials, procedurally generated IBL, sky presets, weather, fog, tone
mapping, shadows, post-processing (bloom, SSAO, SSR, MSAA), adaptive render
scale driven by quality presets.

**Physics & world** — Havok via WASM, colliders and character controllers,
worker-generated terrain heightmaps, water.

**Authoring surfaces** — script editor with templates and syntax checking,
node-based shader graph with live compile, HUD/UI designer, timeline and
animation panels, console with a command API, profiler and debugger.

**Runtime** — first-person, third-person and orbit controllers, physics-driven
character, HUD binding, script events. The same runtime is what ships in an
export.

**Cloud & agents** — projects, assets, build jobs and sync go through a
transport interface that is simulated locally and switches to HTTP when a
backend is configured. A scoped agent bridge (`window.Nexo`) lets an AI agent
read and drive the editor **only** after the user creates a grant in Settings →
AI agent access; grants are scoped per capability, expire and are revocable.

## Exporting a game

Editor → **Export** → **Build web game** → **Download**. The zip contains:

```
index.html    player shell (HUD container, error box, loading state)
player.js     compiled Nexo player runtime (WebGL2 + WebGPU)
scene.json    serialised document: entities, environment, physics, HUD, start mode
assets/       referenced project assets
README.txt    hosting notes
```

Serve it from any static host (`python3 -m http.server 8080` locally) — ES
modules and `fetch()` need an http(s) origin. The exported player generates its
own IBL and particle textures, so the folder is genuinely self-contained.

**If the project has an uploaded HTML game, that game *is* `index.html`.** An
export of a project whose centre tab is an HTML game does not ship the Nexo
player shell at all: `index.html` is the user's own file (verbatim source, plus a
one-line banner comment), and the original file name is written next to it
(`somudrer-par-ban-realistic-v7.html`) so it can be swapped without re-exporting.
The game's own relative asset paths keep working because both files sit at the
site root. This is what makes "I dropped my game in, now publish it" a two-step
operation instead of a rewrite.

## Dropping models, and the edit link

**Drop a model where you mean it.** Drag any card from the 3D library into the
viewport and the model lands **exactly where the pointer is released** — the
screen point is turned into a world point by the engine (whatever is under the
cursor first, then the ground plane, then a point ahead of the camera) and the
object is created there. Nothing is centred and nothing is auto-framed. The
entity is registered against `library://<entryId>` the moment the file is stored,
so it appears in the left-hand outliner and in the inspector on the same tick as
the drop, then the GLB streams in behind it. The same path is available to agents
as `scene.addModel { libraryId, position }`.

**The edit link.** The top bar has **Share edit link**: one click copies

```
https://<host>/edit/<id>#t=<token>
```

Hand it to a GPT or any other agent. For a browser it opens this editor on that
scene. For a program it is a real HTTP document with **full edit permission**:

| Method | URL | What it does |
| --- | --- | --- |
| `GET` | `/api/share/<id>?token=…` | read entities, settings and notes |
| `PATCH` | `/api/share/<id>` | `upsert[]` / `delete[]` / `settings` / `note`, merged per entity against `expectedRev` |
| `POST` | `/api/share/<id>` | replace the whole document (the editor's own publish path) |
| `GET` | `/edit/<id>` | instructions for an AI (JSON in `text/plain`), a landing page for a human |

Writes are per-entity merges with a revision counter, so an agent and the person
in the browser can both edit without silently overwriting each other; conflicts
come back in the response instead of being lost. The editor polls every 4 s and
adopts what the agent changed. Without the AI server the button still works: the
link becomes a self-contained snapshot (`#snapshot=…`), which needs no backend.

![Drop at the cursor and the edit link](qa/drop-at-cursor.png)

Documents live in `/tmp/nexo-shares/shares.json` (override with
`NEXO_SHARE_DIR`); the token is the only credential, so treat the URL as a
password.

## HTML games: upload, run, edit

The **HTML game** centre tab turns the editor into a home for a single-file web
game — the `somudrer-par-ban-realistic-v7.html` kind of file: one `.html` with
its own canvas, script and styles.

- **Drop the file anywhere in the viewport, or pick it in the tab.** It opens and
  starts running immediately; there is no separate "open" step, because the file
  you chose *is* what you asked to open.
- **The source is editable in place**, with HTML/CSS/JS highlighting (⌘/Ctrl+Tab
  and Shift+Tab indent, the editor scrolls with the code). **Apply & run** swaps
  the running document for the edited one; **Save** writes it into the project.
- **A live console** shows the game's own `console.log/warn/error`, uncaught
  errors and rejected promises, plus a `ready` line when the document loads. To
  talk back on purpose, the game can call
  `window.NexoHost.send('note', 'anything')`.
- **The file travels with the project.** It is stored in the document
  (`doc.game.htmlGame.source`), so autosave, reload, the share/edit link and the
  export zip all carry it — an agent opening the edit link can patch the same
  source a human is editing.
![An uploaded HTML game running in the HTML game tab](qa/html-game-in-editor.png)

- **Sandboxed, deliberately:** the run frame is
  `sandbox="allow-scripts allow-pointer-lock allow-downloads"` **without**
  `allow-same-origin`. The game's scripts run, but it cannot reach the editor's
  IndexedDB, your library or your session.

## Heavy models stay sharp

A large GLB used to make the editor soft and slow, because adaptive quality spent
resolution first (down to 50%, then a forced preset step-down). That is now
inverted:

* adaptive quality gives up **effects** first — SSR, volumetric fog, SSAO, the
  shadow-map size, bloom — and only then resolution, with a hard floor of
  **80%** (`ADAPTIVE_FLOOR` in `RenderingManager`);
* the quality preset is never stepped down behind the user's back;
* import cost is removed where it is invisible (`engine/optimise/modelBudget.ts`):
  oversized textures are redrawn at the preset's texture budget, hundreds of
  same-material sibling meshes are merged into one, and sub-8-triangle meshes
  stop casting shadows. Triangles and silhouette are untouched — the picture is
  the same, only cheaper.

`getModelBudgetReport()` (and `window.__nexoModelBudget()` in dev builds) returns
what the last import actually did.

## Authentication

| Piece | Where |
| --- | --- |
| Supabase client + config | `src/security/supabase.ts` |
| Sign-in / sign-up / Google / restore (cloud) | `src/security/auth.ts` |
| Device-local accounts (PBKDF2, offline) | `src/security/localAuth.ts` |
| Session store (Zustand) | `src/state/session.ts` |
| Sign-in screen | `src/components/AuthScreen.tsx` |
| Database schema + RLS | `supabase/schema.sql` |
| Setup guide | `docs/AUTH-SETUP.md` |

The browser holds only the public anon key. Passwords are hashed server-side
(bcrypt), sessions are short-lived JWTs with automatic refresh, and every table
is protected by row level security scoped to workspace membership. Google
sign-in uses the authorisation-code flow with PKCE, so the token exchange never
leaves this browser. The agent bridge and editor internals are namespaced
`Nexo` / `__nexoEngine`.

## AI orchestrator

One message in (Bangla, English or Banglish) → a plan → a tool-call program →
an independent review → real execution against the editor → verification.

```bash
# 1. put the provider keys in .env (server-side only, never VITE_*)
GEMINI_API_KEY=…  GROQ_API_KEY=…  OPENROUTER_API_KEY=…  COHERE_API_KEY=…

# 2. run the orchestrator next to the editor
npm run dev:full
```

Open the editor, press **Ctrl+J** (or the ✦ button in the top bar) and type a
command such as *“গ্রামে বাঁশের বেড়া দাও”*, *“create three red clay pots”* or
*“optimize for low-RAM devices”*.

| Provider | Role | Default model |
| --- | --- | --- |
| Gemini | planning, vision analysis, visual QA, verification | `gemini-3-flash-preview` |
| Groq | fast codegen — the tool-call program | `openai/gpt-oss-120b` |
| OpenRouter | independent review, bug/security/perf findings | disabled by default → `openai/gpt-4o-mini` with consent |
| Cohere | multilingual intent normalisation, program repair | `command-a-03-2025` |

How it works:

- **Keys never reach the browser.** `server/index.mjs` reads `.env` and is the
  only process that talks to a provider. The page calls same-origin
  `/api/ai/*`, proxied by Vite (and by `vite preview`).
- **Free models by default.** Paid models (and the OpenRouter reviewer) stay
  disabled until you turn them on in **AI Settings → Providers**. Free quota is
  tracked per model, so a spent quota rotates to the provider's next free model
  before any cross-provider fallback.
- **Real tool execution.** `src/ai/tools.ts` maps 26 tools onto the editor store
  and the Babylon engine (`scene.add`, `material.set`, `world.environment`,
  `runtime.play`, `project.export`, …). Nothing is simulated; a failed call is
  reported as failed.
- **Safety rails.** A version snapshot is written before any run that mutates
  the scene, destructive calls (`scene.delete`, `project.export`) are held for
  explicit approval, the runner refuses unapproved destructive calls, and there
  is no shell/OS access, no auto-deploy, no key exposure.
- **Resilience.** Prompt-hash cache, per-model quota cooldowns, one rotate-then-
  fallback pass, bounded client retries, cancellation, and a persisted task log.

### Blender integration (real bpy, no mock)

`server/blender/blender_bridge.py` runs **headless Blender** (the `bpy` module,
Blender 5.3 here) and exports real GLB geometry. The AI reaches it only through
two audited operations — no Python execution, no shell, no file paths from the
model:

```bash
pip install bpy                      # or set NEXO_BLENDER_PYTHON=/path/to/python
POST /api/ai/blender/build           # {template} or {objects:[…]}
GET  /api/ai/blender/status          # version + template list
GET  /api/ai/blender/file/<name>.glb # the generated asset
```

Templates shipped: `village-house`, `palm-tree`, `bamboo-fence`, `clay-pot`,
`water-well`, `shed`, `boat`, `bollard`. The `blender.build` tool adds the GLB to
the scene as a **`model` entity** — a first-class object that renders through the
engine's glTF loader, so it can be selected, moved, re-materialed, duplicated,
saved and exported like any primitive. The Providers tab shows the bridge state
(Blender version, template count) and explains how to install bpy if it is
missing.

### Live Blender ⇄ Studio integration (the real socket, not a mock)

The headless bridge above is one-way (AI → GLB file). The **live integration** is
a different, bidirectional thing: a Blender session you have paired from Studio,
reachable over a local WebSocket, driven by 27 validated commands.

```
Studio (Blender tab)  ──HTTP/SSE──▶  NEXO Local Bridge  ──WS──▶  Blender add-on (bpy)
   :5173                            127.0.0.1:8787               inside your Blender
```

```bash
npm run bridge            # the local bridge (loopback only, never 0.0.0.0)
npm run blender:selftest  # add-on self-test under real bpy, no bridge needed
npm run bridge:test       # 31-check integration suite against real Blender
npm run bridge:panel      # browser smoke of the Studio panel
```

**What is real:** every status is read from the socket. The Studio chip polls
`/api/bridge/status` and subscribes to the event stream, so a Blender that quits
shows up within seconds. Commands are `validate → path guard → approval →
capability → dispatch → verify the file exists`; "ok" is only ever printed after
Blender confirmed and the artefact is on disk.

**Security model** (each line is enforced in code, not documentation):

- The bridge binds loopback only; pairing codes are single-use and expire in 90 s.
- Session tokens are 24 random bytes, stored SHA-256-at-rest, 8 h absolute / 45 min idle.
- Destructive commands (`object.delete`, `project.open`) return `428` and need an
  approval bound to the exact command **and** a hash of its arguments — an approval
  cannot be replayed for a different request.
- No command takes Python or a shell. The 27-command table is the sandbox; file
  names must be plain (`isSafeFileName`, no folders, no `..`).
- Asset files (`<img>`, GLTFLoader) carry a per-file HMAC signature valid for 15
  minutes, bound to their exact path. Unsigned, tampered, expired and cross-file
  links are all refused.
- Every request is audited to JSON lines with secrets redacted.

**AI tools**: `blender.commands`, `blender.live`, `blender.render`,
`blender.import_asset`. With no bridge they return `ok:false` and the reason; a
destructive call returns `needsApproval` so the agent must ask the user.

Full guides: [`docs/BLENDER-INSTALL.md`](docs/BLENDER-INSTALL.md) and
[`docs/BLENDER-CONNECT-TROUBLESHOOTING.md`](docs/BLENDER-CONNECT-TROUBLESHOOTING.md).

Server endpoints: `GET /api/ai/health`, `GET /api/ai/providers`,
`POST /api/ai/providers/:id/test|settings|plan|implement|review|repair|verify|visual|normalise|pipeline`.

### Rendering: physically-based sunlight, sky and water

The renderer targets photorealism with real units, not art-directed fudges.

**Physical sun (`src/engine/sunModel.ts`).** One module computes the sun for a
time of day or an anchored azimuth/elevation: Kasten–Young air mass, Rayleigh +
Mie beam extinction, Planckian colour temperature (1700–12000 K) and clear-sky
illuminance in **lux**. `LightingRig` turns lux into engine intensity through a
single exposure divisor (42 000), so noon is ~1.8 units, golden hour is amber
and dim, and night hands over to a moonlight rig — all continuously, with no
manual "brightness" knob.

**Sky + IBL (`src/engine/Atmosphere.ts`).** The sky is a single-scattering
atmosphere (Rayleigh + clamped Mie phase, 8-step optical depth, aerial
perspective haze, drifting FBM cloud deck, HDR sun disc) evaluated on the CPU
over a 96²×6 cube in **half-float**. That cube is both the visible dome (one
texture fetch) and `scene.environmentTexture`, so metals and rough dielectrics
are lit by exactly the sky the camera sees. It re-bakes in ~100 ms only when the
sun or weather changes, which keeps the editor responsive on integrated GPUs
where a per-pixel scattering shader would cost seconds per frame.

**Post-processing (`src/engine/PostFX.ts`).** ACES tone mapping, MSAA 4× + FXAA
+ sharpen, HDR-threshold bloom (1.45) so only the sun and emissives bloom, film
grain, vignette, SSAO2 and optional SSR. Exposure is auto-adapted from the sun's
lux, mimicking a camera; the pipeline itself is only rebuilt when the look
changes (rebuilding SSAO every frame was a real 3-fps bug — see QA bug 20).

**Water (`src/engine/WaterSystem.ts`).** Babylon's `WaterMaterial` provides true
per-pixel reflection and refraction; on top of it the system owns a live render
list, dual-colour Fresnel (`waterColor` / `waterColor2`), underwater fog when the
camera submerges, and splash ripple rings. Render-target size follows the quality
tier (256–768 px).

**Water physics.** The shader waves are mirrored analytically on the CPU
(`waveHeightAt`), so Havok bodies sample the same surface the pixels show.
Every dynamic body under the surface gets Archimedes lift (`ρ_fluid · V_sub · g`,
expressed as a multiple of its own weight), linear drag and a slow current:
light things bob, dense things sink, nothing needs a fluid solver. Density, drag,
buoyancy and ripples are per-water-body settings, exposed in the inspector and
through the `water.tune` AI tool.

**Lighting presets (`src/engine/lightingPresets.ts`).** Six complete looks
(tropical noon, golden hour, blue hour, overcast studio, moonlit night, storm).
A preset sets sun anchor, kelvin, lux, fog, exposure and post-processing
together, because in a physical renderer those are coupled — changing one alone
produces either a white-out or a black frame.

**Auto-framing.** Creating an object (by hand or by the AI) posts a focus request
(`editorStore.requestFrame`); the engine eases the camera to the union of the
object's bounds. New objects are also placed on a visible ring in front of the
camera instead of stepping off-screen, which is what previously made
"the AI built something but nothing appears" possible.

### Branding

The mark is white (`public/nexo-mark-white.svg`, used by every surface) and the
palette is neutral graphite + white with **one** chromatic accent, warm gold
(`--brand: #d8b46a`). No blue exists anywhere in the product — not in the
accent, the gizmo handles (X ember, Y sage, Z gold), the axis widget, the shader
graph ports or the AI panel. Primary buttons are white-on-dark; selection uses a
white wash with a gold rail.

## Project layout

```
src/engine/      rendering, controllers, physics, terrain, environment rig
src/components/  editor UI (top bar, panels, dialogs, editors)
src/state/       document store, history, session, persistence
src/player/      standalone player runtime used by exports
src/export/      web exporter (zip builder)
src/cloud/       cloud client + local transport
src/agents/      agent bridge, grants and install host
src/ai/          orchestrator client, scene digest, 26 real tools, runner
server/          local AI server (provider adapters, registry, orchestrator)
src/security/    Supabase client, auth, dev harness (dev-only)
public/          NEXO mark, icons, manifest, prebuilt player
qa/              Playwright suites, harness and screenshots
```

## Testing

```bash
npx vitest run                 # unit tests (52, incl. the HTML-game tokeniser + bridge)
cd qa && node suiteA.mjs       # editor core (12 steps)
cd qa && node suiteD.mjs       # branding + auth surface (9 steps)
cd qa && node suiteB.mjs       # authoring surfaces (11 steps)
cd qa && node suiteC.mjs       # save / export / agent bridge (9 steps)
cd qa && node suiteE.mjs       # Google OAuth + cloud path (7 steps)
cd qa && node suiteF.mjs       # local device account (8 steps)
cd qa && node suiteG.mjs       # AI orchestrator vs the real providers (11 steps)
cd qa && node suiteH.mjs       # AI safety rails, no provider calls (8 steps)
cd qa && node suiteJ.mjs       # realism pass: framing, sun, water, brand (15 steps)
cd qa && node suiteK.mjs       # WebGPU path + live AI deliverable (14 steps)
cd qa && node suiteL.mjs       # node library + quick-add palette (21 steps)
cd qa && node smokePlayer.mjs  # plays the exported build
node qa/suiteHtml.mjs          # HTML game surface, 8 checks (harness on :5174)
node qa/smokeEditor.mjs        # same feature inside the whole editor, 9 checks (slow box)
```

**WebGPU must be tested explicitly.** In a headless container Chromium silently
falls back to WebGL2, which hides WebGPU-only failures (that is how the black
viewport survived a full QA round). `suiteK.mjs` launches with
`--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan
--use-vulkan=swiftshader --enable-unsafe-swiftshader --disable-vulkan-surface`
and asserts `engine.bootInfo.backend === 'webgpu'`.

Suite G/H need `npm run ai:server` running (suite H does not use the network).

Full results, bug list and limitations: [`qa/QA-REPORT.md`](qa/QA-REPORT.md).

## Notes

- Firefox fallback exists for WebGL2-only machines; Safari needs WebGL2 enabled.
- The editor is desktop-first; the exported game supports touch on the canvas.
- Lint: `npx oxlint` (0 errors).
