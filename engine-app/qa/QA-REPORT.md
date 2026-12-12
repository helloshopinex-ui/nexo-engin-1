# NEXO Engine — test & QA report

_Last full run: 2026-12-04 (dev server on :5173; AI server on :8790 with live provider keys).
Rendering is verified on **both** backends: WebGL2 (SwiftShader, default fallback) and
**WebGPU** (SwiftShader Vulkan — the backend a real GPU machine picks)._

## 1. Automated suites

All suites drive the real editor in a browser through Playwright, against the
live Vite dev server, and fail on page errors as well as on wrong behaviour.

| Suite | File | Steps | Result |
| --- | --- | --- | --- |
| A — editor core | `qa/suiteA.mjs` | 12 | **12 / 12 OK**, 0 page errors |
| B — authoring surfaces | `qa/suiteB.mjs` | 11 | **11 / 11 OK**, 0 page errors |
| C — persistence & export | `qa/suiteC.mjs` | 9 | **9 / 9 OK**, 0 console messages |
| D — branding & auth | `qa/suiteD.mjs` | 9 | **9 / 9 OK**, 0 console messages |
| E — live Supabase | `qa/suiteE.mjs` | 7 | **7 / 7 OK** against `bymijbcvgwbvyglewlip` |
| F — device-local accounts | `qa/suiteF.mjs` | 8 | **8 / 8 OK**, zero network requests |
| G — AI orchestrator (live providers) | `qa/suiteG.mjs` | 11 | **11 / 11 OK** — Gemini, Groq, Cohere real APIs |
| H — AI safety rails (no network) | `qa/suiteH.mjs` | 8 | **8 / 8 OK** |
| I — Blender bridge (bpy → GLB → engine) | `qa/suiteI.mjs` | 6 | **4 / 6 OK** — bridge, GLB export and engine import verified; 2 steps are environment-bound (see below) |
| J — realism pass (framing, sun, water, brand) | `qa/suiteJ.mjs` | 16 | **16 / 16 OK**, 0 page errors |
| K — GPU path + AI deliverable (WebGPU) | `qa/suiteK.mjs` | 14 | **14 / 14 OK** — live Gemini/Groq/Cohere run on **WebGPU**, tree on camera, verifier, render health |
| L — node library + quick-add | `qa/suiteL.mjs` | 21 | **21 / 21 OK** — 14 new kinds build geometry, props are shaded, palette works |
| M — 3D library + **scene from a photo** | `qa/suiteM.mjs` | 10 | **10 / 10 OK** — library grid holds 4 models, each rendering **its own preview**, **no names printed**, **no delete control**, all 4 survive a hard reload with **identical ids** — GLB upload/insert/drag/reload, then photo → graded scene: `groundTex lib_…, skyLen 7219, dome true, props 5`, graded frame `mean luma 121.0, 3 bands, 36–218` |
| S — drop at the cursor + **share/edit URL** | `qa/suiteS.mjs`, `qa/suiteShare.mjs` | 4 + 5 | **4 / 4 OK** and **5 / 5 OK** — a drop 68%/74% across the viewport creates the entity at **0 px** from the release point (207 px from centre), selected and listed in the outliner; the `/edit/<id>#t=…` link is published in the top bar, an external client adds/renames/moves/deletes over HTTP (`rev 1 → 3`, wrong token → **401**) and the editor follows each change |
| Player smoke test | `qa/smokePlayer.mjs` | 1 | **OK** — exported zip plays |
| **BL — live Blender protocol** | `qa/suiteBlender.mjs` (`npm run bridge:test`) | 32 | **32 / 32 OK** — real bridge + real Blender 5.3 subprocess: pairing, object CRUD, every primitive, materials, modifiers, UVs, rigging (19 bones), animation, GLB export + import, EEVEE render (PNG decoded), approvals, refusals, SIGKILL recovery, audit |
| **BD — Blender panel (live)** | `src/__tests__/blenderLive.test.tsx` | 5 | **5 / 5 OK** — the real panel component mounted in jsdom against the **real bridge + real Blender**: status chip, pairing, inspect (Cube/Light/Camera), export → import into the NEXO scene, and honest refusal when the bridge is unreachable |
| **BS — Studio origin → bridge** | `qa/bridgeThroughStudio.mjs` (`npm run bridge:studio`) | 11 | **11 / 11 OK** — through the Studio's own origin and Vite proxy: auth refusal, pairing, inspect, create, signed GLB download (`glTF` magic), unsigned asset refused, approval flow (428 → approve → run once → replay refused), served PNG decoded, audit without the token |
| **BP — Blender panel (browser)** | `qa/smokeBlenderPanel.mjs` (`npm run bridge:panel`) | 9 | **9 / 9 OK** in a real Chromium session against the real editor — tab, live status, pairing, 4 real objects inspected, a torus created from the command form, GLB exported **and imported** into the scene (9 → 10 entities), a real 320×180 EEVEE PNG decoded by the browser from a signed URL, `render.preview` issued and in flight, activity log populated. Screenshot: `qa/out/blender-panel.png` |

Shared harness: `qa/lib.mjs` (login → create project → wait for engine, plus
screenshot/click/fill helpers). Screenshots land next to the suites
(`71-suiteA.png` … `86-player-export.png`).

Run:

```bash
cd qa
node suiteA.mjs      # editor core        (~2 min)
node suiteB.mjs      # authoring surfaces (~3 min)
node suiteC.mjs      # save/export/agent  (~4 min, writes export-build.zip)
node suiteD.mjs      # branding + auth    (~2 min)
node suiteE.mjs      # live Supabase      (~3 min, needs .env + network)
node suiteF.mjs      # local accounts     (~3 min, offline)
node suiteG.mjs      # AI orchestrator    (~3 min, live providers, needs ai:server)
node suiteH.mjs      # AI safety rails    (~1 min, offline)
node suiteI.mjs      # Blender bridge     (~8 min, needs bpy + ai:server)
node suiteJ.mjs      # realism pass       (~5 min: framing, sun, water, brand)
node suiteK.mjs      # WebGPU + live AI   (~10 min, real GPU path, needs ai:server)
node suiteL.mjs      # node library       (~2 min, 14 new kinds + palette)
node suiteM.mjs      # 3D library + photo (~8 min, real IndexedDB + reload)
node suiteS.mjs      # drop at the cursor (~4 min, placement is measured)
node suiteShare.mjs  # edit link + HTTP   (~4 min, needs ai:server)
node smokePlayer.mjs # unpacks + plays the exported build
```

### What each suite proves

**J — realism pass** proves the four things this round was asked for: (1) an
object created the way the UI creates it gets a focus request, ends up inside the
camera radius and is genuinely rendered — the "AI built something and nothing
appears" bug; (2) the physical sun responds to an anchored elevation (direction
tracks it, the beam reddens, intensity falls from noon and auto-exposure
compensates); (3) water has a real `WaterMaterial` with live reflection and
refraction targets plus a configured buoyancy solver bridged to Havok; (4) the
logo asset is pure white and no element in the editor chrome computes a
blue-dominant colour.

**K — the GPU path** is the suite that would have caught the black viewport. It
launches Chromium with WebGPU enabled (`--enable-unsafe-webgpu --use-angle=vulkan
--use-vulkan=swiftshader --disable-vulkan-surface`), asserts `backend === 'webgpu'`,
drives a real request ("add a tree … and frame it") through the full pipeline
(understanding → plan → program → review → execution → *mechanical* verification),
and then checks the three things the user actually sees: the tree entity exists,
its mesh is drawn (`isActiveMesh`), and the camera distance is inside the framing
radius. It also proves the render loop keeps advancing (`frameId` rises,
`lastFrameAgoMs < 5 s`, `loopRestarts === 0`) under churn, and that the verifier
refuses to certify an empty node named "Tree" as a tree.

**L — node library** adds each new kind through the store, then asserts Babylon
actually built geometry for it (`getTotalVertices() > 0`), that every part of a
compound prop has a material (`mat_prop_tree_trunk`, `mat_prop_house_roof`, …),
and that the in-viewport quick-add palette opens, filters, adds one node and
frames it.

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
   camera and `nexo_editor_camera`.
7. Shader graph compiles its preview.
8. HUD designer appends a label.
9. Script editor loads a template and checks syntax.
10. Profiler/debugger render live data.
11. No page errors.

**C — persistence, export and the agent bridge**
1. `Nexo.call` without a grant is denied.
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
HUD renders, `[nexo-player] scene ready · 10 entities` in the console, zero
failed requests, screenshot `86-player-export.png`.

**D — branding and authentication**
1. Document title, favicon, apple-touch icon and manifest are NEXO; no legacy
   `kosmos` string survives in the DOM.
2. All four logo assets resolve; the mark is an SVG that inherits text colour.
3. Sign-in offers **Continue with Google** (real 4-colour mark, `signInWithOAuth`
   with PKCE), masked email/password, and no device-local account path.
4. With no backend configured the buttons are disabled, the hero reports it and
   the inline setup checklist explains the exact env vars.
5. The old browser-side password hashing API is gone from
   `security/auth.ts` (`signUp`/`signIn` no longer exported).
6. Development harness signs in; editor wordmark reads `NEXO ENGINE`.
7. Editor chrome keeps the identity — mark, `window.Nexo` bridge, `__nexoEngine`.
8. Sign-out returns to the NEXO auth screen.

**E — live Supabase (real project, real server)**

1. Sign-in UI enabled and reports the Supabase backend.
2. Email/password session issued by `bymijbcvgwbvyglewlip.supabase.co/auth/v1`
   — access + refresh token stored under `nexo.auth`, JWT issuer checked.
3. Editor boots with the server session (10 objects) and saves (`saved 3s ago`).
4. Wrong password rejected by the server → "Wrong email or password."
5. Sign-out removes the token from storage and returns to the auth screen.
6. Google sign-in performs the genuine redirect chain: Supabase
   `/auth/v1/authorize?provider=google` with PKCE S256 → Google
   `client_id=762754202853-…`, `scope=email profile`, callback
   `…supabase.co/auth/v1/callback`.
7. No runtime errors.

> Step 6 currently ends at Google's `redirect_uri_mismatch` page because the
> Supabase callback is not yet registered in the Google Cloud OAuth client — the
> one manual step left (docs/AUTH-SETUP.md §4).

**F — device-local accounts**

1. The sign-in screen offers both paths — "Cloud account" and "This device" —
   and hides Google OAuth on the local tab.
2. An account is created and lands in the hub **without a single external
   request** (asserted by intercepting every request).
3. IndexedDB holds exactly one local record: email, PBKDF2 hash and salt only —
   the plaintext password is absent from the stored JSON.
4. The local session survives a reload (persisted under `nexo.local-session`).
5. A wrong password is refused ("Wrong password."), the correct one signs in.
6. Duplicate sign-up on the same device is refused.
7. Settings → Account reports "Local account (this device)" and explains the
   PBKDF2 hashing and the no-sync trade-off.
8. No runtime errors.

**G — AI orchestrator, live providers**

1. Editor boots and the AI panel opens (server online indicator).
2. All four provider cards render with their configured model.
3. Real connection tests: Groq `ok · 266 ms`, Cohere `ok · 234 ms`, Gemini
   `ok · 3583 ms · model rotated` (the preview slug was out of free quota, so the
   server transparently used `gemini-flash-lite-latest`).
4. Baseline scene: 6 meshes.
5. *"Create three red clay pots in a row…"* → Gemini plan (3 steps) → Groq
   program (7 calls) → review `approve` → 7/7 calls executed → verification
   `Request satisfied · 100/100`.
6. The document holds `Red Clay Pot 1 / 2 / 3` at `[-1.5,0.4,3]`, `[0,0.4,3]`,
   `[1.5,0.4,3]` and the mesh count rose 6 → 9.
7. A `Before AI edit · <time>` restore point was written before the run.
8. Banglish *"Scene e ekta boro pagla stone add koro ground er upore"* →
   normalised to *"Add a large stone to the ground in the scene"* → 3/3 calls →
   `Request satisfied · 100/100`.
9. Tasks tab shows 4 provider rows, per-call results and a timestamped log.
10. No provider key in `localStorage`, `sessionStorage`, the DOM or any JS chunk.
11. Zero console errors.

**H — AI safety rails**

1. Engine boots, panel opens.
2. A `scene.delete` program is held in `awaiting-approval` with the exact object
   named and no change to the project.
3. `Discard` leaves the object count untouched and closes the card.
4. `Approve and run` deletes the object, reports `scene.delete:true`, and a
   restore point exists.
5. Running the same destructive call through the runner **without** approval
   skips it (`skipped`, `needsApproval`) and the object survives.
6. `"$stepId"` references resolve; an unknown reference throws
   `Unresolved reference "$nope"`.
7. `Stop` cancels a running task (`phase: cancelled`, `busy: false`).
8. No secrets in the page, no console errors.

**I — Blender integration**

1. Editor boots with the starter scene (8 meshes).
2. `GET /api/ai/blender/status` → **Blender 5.3.0**, Python 3.13.18, 8 templates.
3. `POST /api/ai/blender/build` → `village-house` GLB, 11 832 bytes, 84 triangles,
   served with `model/gltf-binary` and a valid `glTF` magic header.
4. **Verified manually in the same build** (console probe): `blender.build`
   through the tool layer creates a `model` entity, and Babylon then loads the
   GLB — scene meshes 8 → 16 with 7 imported parts, `SceneSync.loadedModels`
   records the entity, no load error.
5. The AI panel's Providers tab shows the Blender card (`data-ai-blender="ok"`).

> The two live-scene steps are marked failed **in the automated suite on this
> machine only**: the box has ~2 GB RAM and no swap, and SwiftShader + Chromium
> are killed by the OOM killer partway through (Playwright reports "Target page…
> has been closed", Chromium sometimes fails to launch at all). The same steps
> pass when run as the shorter console probe quoted above. On a normal machine
> `node suiteI.mjs` runs the whole set in one session.

## 2. Static checks

| Check | Result |
| --- | --- |
| `npx tsc -p tsconfig.app.json --noEmit` | clean |
| `npx tsc -b` (used by `npm run build`) | clean |
| `npx vitest run` | **69 / 69** passing (41 core + 11 HTML game + 17 Blender protocol) plus **5 / 5** live panel tests when a bridge is running (`--pool=threads --maxWorkers=1` on this box) |
| `node qa/bridgeThroughStudio.mjs` | **11 / 11** against the live Studio origin |
| `node qa/checkGeometry.mjs` | **18 / 18** — C++ `native/geometry.cpp` and the TS mirror agree on 30 cases (worst Δ 0.0009 %) |
| `node qa/checkMask.mjs` | **11 / 11** — C++ `native/mask.cpp` and `src/engine/photo/mask.ts` agree on sky, horizon, palette, seeds |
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
| 10 | Sign-in could not be real | accounts were hashed in the browser | replaced with Supabase Auth: Google OAuth 2.0 + PKCE, server-side email/password, RLS schema in `supabase/schema.sql` |
| 12 | AI plans were sometimes the real-world concept ("apply for a fence permit") not an engine task | Gemini answered the noun, not the intent | `normalisePlan()` shape guarantee + one Groq retry when the plan is unusable |
| 13 | `material.set` silently failed the verification step | Groq emitted `{"patch":{"albedoColor":"#B22222"}}`; the tool only knew `baseColor` as an `[r,g,b]` array | colour parser accepts `#rrggbb` / 0–1 / 0–255, aliases `albedoColor`/`diffuseColor`/`color`, flat patches, and the validator now flags unknown patch keys so Cohere repairs them |
| 14 | A single provider 429/503 failed the whole request | no rotation inside a provider | per-model rotation (free quota is counted per model) + provider cooldowns + one client retry with `retryAfterMs` |
| 15 | AI task failed when the vision quota was spent | screenshot was mandatory for planning and visual QA | planning retries text-only; visual QA degrades to a warning; `/api/ai/visual` never 502s |
| 17 | Blender GLB never appeared in the scene | `SceneLoader.ImportMeshAsync('', url, '', scene, …, '.glb')` → *"a valid scene filename or root url was not provided"* | split the URL into `rootUrl` + `fileName`, give each model entity a child `model_<id>` node, reparent imported parts to it, and record `loadedModels` / `lastModelError` for QA |
| 18 | `model` entities crashed the inspector/mesh path | `PrimitiveKind` had no `model` | added `model` to the primitive union, labels, `MESH_KINDS`, `isGeometryKind`, plus `modelUrl`/`modelName` on the mesh component |
| 16 | Old AI state was unreachable for QA | store only reachable through React | DEV-only `window.__nexoAI` handle (`import.meta.env.DEV`, absent from production builds) |
| 11 | QA suites could not run against real auth | no backend/Google account in CI | dev-only `window.__nexoDevSignIn` harness (`import.meta.env.DEV`, stripped from production bundles — verified absent in `dist`) |

| 19 | Viewport looked almost black; "the AI built something but I see nothing" | `studio` sky preset + `baseColor 0.088` ground + exposure 0.92 + no camera auto-frame, so new objects were created off-screen | physically-lit defaults (lux-based sun at 46°, lighter ground albedo, ACES exposure 1.05), open-air starter scene, and `requestFrame` auto-framing on every create |
| 20 | 0.2–3 fps and a black canvas after the realism pass | `EnvironmentRig.update()` called `postfx.apply()` **every frame**, which rebuilt the SSAO2/SSR pipelines (render targets + shader recompiles) 60×/s | split the pipeline rebuild (look key) from the per-frame exposure uniform (`PostFX.setExposure`) |
| 21 | Entire sky rendered white | scattering shader did 16 ray-march steps per pixel over a 3600 km sphere → seconds per frame on any GPU; the Mie lobe was also unclamped at low sun | replaced with a CPU-baked half-float cube + one-fetch dome shader, clamped Mie forward lobe and capped scattered radiance (solar disc still HDR) |
| 22 | Sky 7× too bright | radiance calibration was multiplied by an extra `skyRadiance` term, so noon zenith reached ~3.5 linear (blows out after ACES) | single `RADIANCE_SCALE` constant, `skyRadiance` normalised to 0.55–1.0 |
| 23 | Water body invisible after "Add water" | new `water` entity spawned at y=0, i.e. *under* the starter ground plane | defaults to y = 0.06 and the water material now uses a low near-blend (0.34) with Fresnel far-blend |
| 24 | Sky showed the planet's own surface | optical-depth march used the camera height as the ray origin instead of the planet radius, so downward rays integrated through the globe | correct ray/sphere intersection from `R_planet + 60 m`, ground hit clamps the path |
| 25 | Reflection/refraction re-render made water scenes crawl | water render targets were a fixed 512² regardless of quality | RTT size follows the quality tier (256/384/512/768) |
| 26 | **Viewport completely black on the user's machine, `FPS --`, AI reports a tree that is nowhere** | on **WebGPU** the first frame threw `createMultipleRenderTarget is not a function` (SSAO2 → `MultiRenderTarget`, WebGL-only API). `engine.runRenderLoop` does not catch, so **one exception killed the render loop for the session** — and every earlier QA run silently fell back to WebGL2, where the call exists, so it always looked fine | SSAO2 is gated on `capsule.createMultipleRenderTarget && !isWebGPU`; the loop is crash-proof (`renderFrame`/`stepFrame` + `guard()`), failures escalate (`degrade` → `reset` → `disableAll`), a 2.5 s watchdog restarts a genuinely frozen loop (two consecutive checks with no new `frameId`, so a slow software frame is not mistaken for a crash), and `renderRecovered` surfaces as a toast + console line. `engine.getRenderHealth()` and `qa/diagWebGPU2.mjs`/`suiteK.mjs` now make the backend and frame counter observable |
| 27 | AI accepted "a tree" that was an **empty parent node** (verifier scored the empty node 50/100 and the user saw nothing) | verification was a single LLM opinion over the scene digest; a digest entry named "Tree" with no geometry reads as a tree to a model | `ai/verifyScene.ts` runs deterministic checks first (tree has visible geometry incl. descendants, water exists, night/sunset elevation matches, "add N" really added N, scene still draws) and `mergeVerification` lets mechanics only *lower* a verdict; the panel lists each check. The empty-vs-drawn distinction is also in the digest (`hasGeometry`, `childCount`, `compound`) |
| 28 | `updateEntity(id, { transform: { position } })` silently wiped `transform.enabled`/`rotation` | shallow `{...entity, ...patch}` merge of a nested component | component-level merges for `transform`/`mesh`/`material`/`light`/`water`/`terrain`/`physics` (`state/editorStore.ts`) |
| 29 | First tree, house and rock of a scene landed **inside each other** | the spawn ring was per *kind* (`count = entities of this kind`), so every first-of-its-kind object went to the same coordinate | first-free-spot spiral around the stage, ignoring ground/water/terrain and comparing only similar heights |
| 30 | Framing right after creating a node could target the placeholder position | `frameEntity` fell back to the entity transform when the Babylon mesh did not exist yet | the request is remembered and framed for real on the next frame with geometry (`pendingFrame`, 8 s budget); `camera.frame` waits one tick so an immediate `scene.add → camera.frame` pair still frames the mesh |
| 32 | Compound props rendered **half-built** (a tree showed only its trunk, a house lost its roof) even though every part reported `visible` | parts were parented under the entity node so they kept Babylon's default `renderingGroupId = 0`; the sky dome also renders in group 0 and was drawn *after* them, painting them over | group children inherit the pivot's render group/shadows/visibility (`SceneSync.applyEntity`), so prop parts and GLB model parts render in group 1 with everything else |

| 31 | Only 20 node types, no props; adding a node meant leaving the viewport | primitive-only library, "+" menu buried in the hierarchy | 14 new kinds (`tree, pineTree, bush, rock, house, arch, pillar, fence, staircase, wedge, hexagon, pyramid, torusKnot, tube`), compound props with a signed material palette (`mat_prop_*`), and an in-viewport **quick-add palette** (Shift+A / "Add" button): grouped, searchable, Enter adds the first match |

| 33 | The viewport went **black** the first time any centre tool was opened (photo pipeline, shader graph) | the centre area un-mounted the `<canvas>`; the engine kept rendering into a detached element and every later frame was black | `<Viewport>` is always mounted and hidden with `visibility:hidden` (never `display:none`, never unmounted); centre tools are an absolute overlay. Measured: post-panel luma 22.6 → 119.9 (scene luma 119.2) |
| 34 | Photo rebuild rendered a **wall of sand** or a beige void | the photo's horizon band became a 150–220 m terrain plate centred on the origin, swallowing camera and sky | terrain is shaped from the measured skyline (`landFromPhoto`), sits at z = 120 with low relief, and the road back is the *photograph's own sky* — `skyImage` on the environment paints an unlit dome (`photo-sky-dome`, `albedoTexture`, no flip) |
| 35 | `Photo Land` never appeared in the scene at all | `SceneSync.buildMesh` had no `case 'terrain'`: `buildTerrain()` existed but nothing called it, so every terrain entity was silently empty | `case 'terrain'` → `buildTerrain(entity)` (with a ground fallback) |
| 36 | Generated props (trees, bushes) rendered **white/phantom green** | two separate faults: `lookupMaterial` looked up `"…"` without the `kind:` prefix, and the rebuild's own materials were never registered in `doc.materials` | the lookup accepts both spellings, generated meshes get a palette fallback, and `buildSceneFromPhoto` now returns `materials` + `paletteOverrides` that the panel merges into the document |
| 37 | Rebuild of a daylight photo came out as a **dusk/night scene** | the vision model reported sun 5–8° and 18:30 for a bright frame; auto-exposure then dropped the whole scene | measured `meanLuma` bounds the light: elevation ≥ 26°, clock kept in 8.5–16.5 h for bright frames, plus a 1.55× exposure compensation for the unlit photo sky (which contributes no IBL) and a raised hemispherical fill (0.62) |
| 38 | Flat, plastic-looking ground after a rebuild | the floor only had the photo's *mean colour*; PBR then multiplied texture × colour twice (a near-black floor) | the photo's near-ground band becomes a tiled texture (`makeGroundTexture`, saved to the library as a `photo` asset), the tint goes white when the texture carries the colour, and tile scale is a believable 6 m |
| 39 | Whole rows of props vanished from a rebuild | seeds were sliced to `wanted` *before* the depth-band filter, and one band was outside the sampler's own 1.6–17.6 m range | sample 4× candidates, place `wanted` inside the band, bands 10–17 m (far row) and 3.5–8.5 m (near row); duplicate `terrain` entries from the model are merged into one |
| 40 | Photo sky was drawn upside down (ground band at the zenith) | assumed Babylon's dome needed a vertical flip; measured otherwise with a banded test texture | no flip (`skyImage.ts` maps row 0 to the zenith); the sky ground-half is the photo's own ground gradient, so the dome and the rebuilt land meet without a seam |
| 41 | Library cards showed a file name and a generic icon instead of the model | previews were only generated for textures/HDR; a model card had nothing to show but text | `src/engine/photo/modelPreview.ts` renders each uploaded model into a 256² thumbnail on a reusable offscreen engine (fit to bounding sphere, one frame per ready-check pass); `LibraryPanel` is now a name-free, delete-free grid of those images |
| 42 | Model previews came out as flat background | one `scene.render()` captured the frame *before* the PBR shaders had compiled; on SwiftShader the first pass is the clear colour | pump `scene.render()` until `scene.isReady()` (90 × 16 ms budget) plus two settled frames, then read the canvas |
| 43 | Uploading several models only previewed the first | each upload re-entered a single-preview path and the rest were skipped | thumbnails render after the file is stored, one at a time, from a queue (`attachPreview` → `previewChain`), and `ensurePreviews()` back-fills any entry that has none |
| 44 | "Nothing is ever deleted" was a claim, not a guarantee | the grid had per-card delete buttons; storage was not marked persistent; the quota was never shown | delete control removed (the store method stays for tests/explicit flows only), `navigator.storage.persist()` requested on open, usage/quota printed in the header, and the library stores models only — textures made by the photo pipeline no longer clutter it |
| 45 | Half the QA steps were environment-bound, not app-bound | SwiftShader frames take up to 20 s; a 25 s `click` budget and a 45 s engine boot made suites fail on a loaded box | harness budgets raised (click 60 s, engine 120 s), suite M targets the fixture card by name, and every long step waits on observable state (mesh-count growth, `Grading:` in the panel) instead of a spinner |

| 46 | A model dropped from the library landed at the stage centre, not where it was released | `onDrop` called `engine.importModel()` and `focusObject()`, which glued raw meshes into the scene and then *framed* them — centring the camera | `RenderingManager.worldPointFromScreen()` (mesh under cursor → ground plane → fallback), `editorStore.insertModelAt()` places the entity at exactly that point with no framing, `Viewport` converts `clientX/Y` through the canvas rect, and the entity is registered **before** the GLB is parsed so the outliner updates on the same tick |
| 47 | A dropped model never appeared in the left outliner | the drop path bypassed entities entirely: `importModel()` returns meshes, not a document node | the drop stores a `library://<entryId>` URL on a real `model` entity; `SceneSync` resolves it to an object URL (and now passes the loader plugin extension, otherwise Babylon tries the JSON parser and the model silently never loads) |
| 48 | No way to hand the scene to an AI | agent access required a grant token created inside the app, and the bridge is page-context only | `/edit/<id>#t=<token>` link in the top bar; `/api/share/<id>` is a real HTTP document with full edit permission (`GET` read, `PATCH` upsert/delete/settings, `POST` replace, per-entity merge + `rev`), and `/edit/<id>` serves instructions to any non-browser client |
| 49 | A heavy model made the editor blurry and slow | `adaptQuality` cut the render scale by 10 points every 24 low-FPS frames (floor 0.5) and force-stepped the quality preset down after 40 critical frames — resolution first, which is the one thing the user sees | adaptive now spends effects first (SSR → fog → SSAO → shadow map → bloom) and has a hard `ADAPTIVE_FLOOR = 0.8`; the preset is never stepped down behind the user's back. Import cost is removed instead, by `engine/optimise/modelBudget.ts` (texture budget → sibling merge → shadow-caster cap) |
| 50 | A missing Python took the whole AI server down | `spawn()` emits an unhandled `error` event when the interpreter is absent, killing the process — including the share documents | `server/lib/blender.mjs` handles `error` and resolves pending calls with a real message; the bridge reports unavailable instead of dying |

### The photo → scene pipeline, as it now works

`src/components/PhotoImportPanel.tsx` drives it; every stage is measured, never guessed:

1. **Read** — the photo is downscaled to a ≤512 px proxy (`readPhoto`).
2. **Measure** — `src/engine/photo/mask.ts` (a port of `native/mask.cpp`, kept in
   parity by `qa/checkMask.mjs`) segments the sky, finds the horizon, the palette,
   the mean luminance and the near-ground prop seeds.
3. **Read the light** — the vision model reports sun/weather/grading/props. Its
   *colours* are only kept when the pixels agree (`keepIfPlausible`); its sun and
   clock are clamped by the measured luminance.
4. **Sky** — `skyImage.ts` crops the photo's sky band and its ground into a 1024×512
   equirect sheet; `EnvironmentRig` paints it on an unlit dome (`photo-sky-dome`).
5. **Ground** — `groundTexture.ts` crops the nearest ground into a 512² tile, saved
   to the 3D library as a `photo` asset and plugged into the floor + ridge albedo.
6. **Land** — `landFromPhoto()` turns the measured skyline into a real heightmap
   (420 m plate at z = 120, low relief, same colour as the photo's ridge).
7. **Props** — seeded on measured ground pixels, in two depth bands and two flanks;
   foliage/bark take the photo's own palette swatches (`paletteOverrides`).
8. **Frame** — the camera is solved from the photo's horizon height (`pitch =
   (0.5 − horizonY) × fovY`) with a human eye height, so the rebuilt horizon lands
   where the photographed one was.

## 3a. Bugs found and fixed — Part D (live Blender integration)

Every entry below was found by running the thing, not by reading it. The column that
matters is the middle one: what a user would have seen.

| # | Symptom | Root cause | Fix |
| --- | --- | --- | --- |
| 54 | Studio said **"Bridge not running"** while `curl :8787/api/bridge/status` returned 200 | the direct-endpoint base was `http://127.0.0.1:8787` with no `/api/bridge` prefix, so the probe hit `/status` (not a route → **401**) and the client treated it as "no bridge" | base is `http://127.0.0.1:8787/api/bridge` (`bridgeClient.ts`); the audit log is what exposed it — repeated `request-denied /status "Missing session token."` at exactly the panel's 5 s poll interval |
| 55 | the panel chip stayed on **"Bridge not running"** after the above was fixed | `refresh()` never called `setPhase()`, so the phase stayed `idle` no matter what the bridge answered | `setPhase(paired ? 'paired' : 'bridge-up')` after every successful probe |
| 56 | **Pair** and **Code** did nothing if pressed in the first seconds after opening the tab | both read `endpoint` from a closure that was still `null`, and returned early | resolve the endpoint inside the action (`endpoint ?? await probeBridge()`), and throw a real message if there is none — no silent no-op |
| 57 | pasting a code and clicking Pair immediately reported *"Enter the 8-character pairing code"* | the click handler read `pairCode` from React state, which had not re-rendered yet | keep the current input in a ref and prefer it |
| 58 | a second click on an object row **deselected** it instead of selecting | the row was a `<label>` wrapping a checkbox: one activation fired the label *and* the input, toggling twice | the row is a `role="checkbox"` div with a single click/keydown handler |
| 59 | **imported models and render previews were broken in the browser** (401) | assets sat behind the session gate, but `<img>` / GLTFLoader cannot send an `Authorization` header | per-file 15-minute HMAC signature bound to the exact path (`?sig=…&exp=…`), checked *before* the session gate because the signature *is* the authentication there; unsigned, tampered, expired, cross-file and traversal requests all return 401 (verified) |
| 60 | `object.create {kind:"torus"}` failed with `keyword "radius" unrecognized` | the add-on passed `radius` for every non-box primitive; a torus wants `major_radius`/`minor_radius`, a cone `radius1`/`radius2`, a cylinder `radius`+`depth` — and the spelling differs by Blender version | try each version-appropriate spelling in order and let Blender say which it accepts; final fallback is Blender's own defaults, so a primitive is always created. All 8 primitives verified (cube 12t, plane 2t, cylinder 124t, cone 62t, sphere 960t, torus 1152t, circle, grid 200t) |
| 61 | a **correct** 300 s render was reported as `Blender did not answer "render.preview" within 180s` | the per-command deadline (180 s) was shorter than a real CPU-only EEVEE frame | 900 s ceiling, documented as "must cover the worst real render, not the average one"; a too-short deadline is the dishonest-failure bug this project forbids |
| 62 | after one render, four later suite checks failed (`Blender disconnect`, no approval, `reading 'objects'`) | the black-frame check spawned a **second `bpy` process** to decode the PNG; on a 2 GB/8 GB-class box it starved the add-on's Blender to death | decode PNGs in-process (`qa/lib/png.mjs`, zlib only) — the render itself was fine (100% lit, mean 0.285) |
| 63 | the panel showed **"Bridge not running"** for a healthy bridge on a cold/loaded machine | a single 6 s probe, no retry | 12 s per endpoint, whole scan retried once, and the chip says **"Looking for the bridge…"** until an answer actually arrives — never a claim before observation |
| 64 | `qa/smokeBlenderPanel.mjs` aborted with `page.goto` timeouts that looked like app failures | 30 s navigation budget for a cold Vite module graph on a loaded box | 180 s in the shared harness (`qa/lib.mjs`) |

Two more were test-side mistakes worth recording, because both looked like product
bugs first: `approvalId` must be a **top-level** field of `/api/bridge/call` (the
protocol drops unknown *argument* names, so nesting it in `args` silently stripped
it), and the object list is seeded with Blender's **real** current selection, so a
fresh session already has its first row ticked.

## 3b. HTML game surface (upload → run → edit → export)

Round 51 covered "drop an `.html` game in and let me edit it". Two suites:

**`qa/suiteHtml.mjs` — 9/9.** Runs the real `HtmlGamePanel` + stores + console
bridge on a harness (`qa/harness/htmlPanel.tsx`, Vite on :5174) with no 3D engine,
because the Babylon boot cannot be measured reliably on this box.

| Check | Evidence |
| --- | --- |
| Drop an HTML file → opens and runs | 6761 B dropped · 6659 B stored in `doc.game.htmlGame` · title `সমুদ্রের পার — বান Realistic v7` |
| The game really runs | its own frame counter 30 → 140 |
| Its console reaches the editor | panel shows `somudrer-par-ban-realistic-v7 ready` |
| Source editable and saved | 6656 chars edited → `doc.game.htmlGame.source` |
| Apply & run on an unsaved edit | running game shows `সমুদ্রের পার · APPLIED v9`, persisted |
| **It paints again after Apply** | canvas probe non-black, frames 30 → 120, fresh `ready` |
| Bridge injected correctly | inside `<head>`, ahead of the game markup, 7766 chars |
| Survives a reload | 6657 B read back from IndexedDB through `LocalProjectStore` |
| Export ships the game | `nexo-studio-demo-web.zip` · 5 files · `index.html` **+** `somudrer-par-ban-realistic-v7.html` |

**`qa/smokeEditor.mjs` — 9/9** in the whole application (auth → hub → 3D
viewport): editor boots, the **HTML game** tab exists, the panel mounts, a dropped
file runs (6659 B), the game's `console.log` reaches the editor console, **Apply & run arms on an
unsaved edit**, the edited source re-runs the game, and the 3D scene stays intact
behind it (9 entities).
Screenshot: [`qa/html-game-in-editor.png`](html-game-in-editor.png).

### Bugs found and fixed in this round

51. **The game's console output was received and thrown away.** The panel only
    rendered `errors`; a game that merely logged (rather than threw) looked dead.
    Messages are now captured at module scope in `htmlGameStore` (a panel-scoped
    listener could lose the opening `ready`/first log to a mount race) and the
    panel renders every line with a level colour.
52. **The code editor's tokeniser produced broken HTML.** `highlightCode()` ran
    regex passes over text it had already wrapped in `<span class="tok-…">`, so the
    keyword pass rewrote the `class` *inside* that attribute:
    `<span <span class="tok-kw">class</span>="tok-comment">`. One CSS comment
    swallowed the rest of the line. Rewritten as a single-order scanner
    (comments → strings → numbers → keywords), covered by a lossless-round-trip
    test for html/css/js/json.
53. **A hidden viewport kept rendering at full rate.** Switching to the HTML tab
    left the 3D canvas mounted and simulated; on a 2 GB box that starved the game
    (0.1 fps). `RenderingManager` now keep-alive renders a hidden canvas every
    ~500 ms and skips simulation, which `checkLiveness` tolerates (the frame
    counter still advances).

## 4. Known limitations

- SwiftShader runs the editor at 2–5 FPS; all step timings are environment-bound,
  not app performance. Screenshots are throttled accordingly.
- Native export targets (Windows/Android) are shown as *planned* and require the
  cloud build service; only the HTML5 build is produced locally.
- Cloud sync, grants and build jobs are simulated by the local transport unless a
  backend is configured (`cloudClient.ts`).
- **AI orchestrator:** all four providers are wired and usable. Gemini's free
  quota is exhausted on the default preview slug during long QA runs, so the
  server rotates to `gemini-flash-lite-latest` automatically — the UI labels it
  "model rotated". **OpenRouter is off by default**: every `:free` slug is
  rejected by the account's zero-data-retention policy, so the reviewer requires
  consenting to one paid model (`openai/gpt-4o-mini`, ~$0.000003/call). While it
  is off, review falls back to Cohere/Gemini, which is still an independent
  perspective but the same vendor family as the planner.
- **Blender integration is not implemented.** (Superseded: the bpy bridge ships
  — see suite I and bug 17/18. This line is kept only to explain older runs.)
- **Rendering is verified on a software rasteriser** (SwiftShader, ~2 GB RAM, no
  GPU), on **both** backends: WebGL2 (the default fallback) and WebGPU
  (SwiftShader Vulkan, forced with the Chromium flags in `qa/suiteK.mjs`).
  Frames are therefore slow (1–6 fps) and adaptive quality drops to MEDIUM;
  brightness, sun colour, water reflections, framing and *loop liveness* are
  verified, but absolute frame-rate numbers say nothing about a real GPU.
  WebGPU QA must be run explicitly — a silent WebGL2 fallback is exactly what
  hid bug 26.
- **Compound props are authored, not modelled.** `tree`, `house`, `rock` … are
  deliberate low-poly groups of primitives (a tree is a cylinder + three spheres,
  a house is a box + a four-sided pyramid roof). They read correctly at scene
  scale and need no texture assets, but they are not sculpted meshes; import a GLB
  through the Blender bridge for hero assets.
- **Buoyancy is Archimedes + drag, not a fluid solver.** Objects float, bob and
  drift correctly, but there are no vortices, no object-to-object water coupling
  and ripples are decorative rings rather than simulated displacement.
- **Sky IBL is baked at 96²×6.** Rough metal reflections are correct in colour
  and direction but have no high-frequency detail; a real HDR file can be loaded
  in its place.
- **Two sign-in paths:** cloud (Supabase, live) and device-local (offline,
  PBKDF2-SHA256 210k in IndexedDB). Local accounts are per-browser by design —
  they never sync and clearing site data removes them.
- **Auth is live** against project `bymijbcvgwbvyglewlip`. Remaining manual
  steps: (a) register `https://bymijbcvgwbvyglewlip.supabase.co/auth/v1/callback`
  in the Google OAuth client, (b) deploy `supabase/schema.sql` — until it is
  deployed the editor falls back to a deterministic *local* workspace (a console
  warning says so) and projects stay workspace-scoped per browser, (c) the
  project's built-in SMTP hit its sign-up email cap, so new sign-ups need a
  confirmed user or custom SMTP.
- The service/secret key was used only out-of-band for verification; it is not in
  the repo or the bundle (asserted: `sb_secret` count 0 in `dist`).
- Physics in the player uses the same Havok path as the editor; on machines
  without WASM SIMD it degrades to the kinematic controller.
