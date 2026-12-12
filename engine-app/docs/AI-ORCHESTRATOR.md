# AI orchestrator

NEXO's multi-AI control system: one chat command in Bangla, English or Banglish
becomes a planned, reviewed, executed and verified change to the real project.

```
USER → UNDERSTAND → PLAN → ASSIGN → IMPLEMENT → REVIEW → EXECUTE → VERIFY → RESULT
         cohere      gemini             groq      openrouter  browser    gemini
```

## 1. Why a separate server process

The provider keys are read from `.env` by `server/index.mjs`. The browser never
sees them:

```
browser ──/api/ai/* (same origin)──► vite proxy ──► 127.0.0.1:8790 (server/index.mjs)
                                                        │
                                                        ├─► Gemini API
                                                        ├─► Groq API
                                                        ├─► OpenRouter API
                                                        └─► Cohere API
```

- Keys are **not** `VITE_*` variables, so Vite cannot inline them into the
  bundle. Verify with suite G step 10 (`no provider key in the browser`), which
  scans `localStorage`, `sessionStorage`, the DOM and every loaded JS chunk.
- Server errors are scrubbed of anything that looks like a key before they are
  returned.
- Nothing in the server can execute OS commands, deploy, or write files.

Run it:

```bash
npm run ai:server     # :8790
npm run dev:full      # editor + server together
```

## 2. Roles

| Provider | Responsibility | Default model | Notes |
| --- | --- | --- | --- |
| **Gemini** | analysis, planning, screenshot/vision QA, final verification | `gemini-3-flash-preview` | free tier; quota is per model, so `gemini-flash-lite-latest`, `gemini-flash-latest`, `gemini-3.1-flash-lite` are automatic alternates |
| **Groq** | fast codegen — turns the plan into one tool-call program | `openai/gpt-oss-120b` | alternates `gpt-oss-20b`, `kimi-k2-instruct-0905` |
| **OpenRouter** | independent review: bugs, security, perf, alternatives | `openai/gpt-4o-mini` | **off by default.** Its `:free` endpoints are rejected by the account's zero-data-retention policy ("ZDR violation"), so enabling it means consenting to a paid model (~$0.000003/call) |
| **Cohere** | Bangla/Banglish → English intent, program repair, structure validation | `command-a-03-2025` | trial key |

The planner is told to avoid duplicating work: it sees the live scene digest
(ids, transforms, materials, counts) so it modifies what exists instead of
adding a copy, and the reviewer explicitly checks for duplicated or wasted steps.

## 3. Pipeline

Each step is a separate HTTP call so the UI can show progress and the user can
cancel between them.

1. **Understand** — `POST /api/ai/normalise` (Cohere). Skipped entirely when the
   message has no Bangla script and no Banglish markers.
2. **Plan** — `POST /api/ai/plan` (Gemini, plus the viewport screenshot when the
   vision quota allows). `normalisePlan()` guarantees the shape; if Gemini
   answers the real-world concept ("get a building permit") instead of the engine
   task, the plan is retried once on Groq.
3. **Implement** — `POST /api/ai/implement` (Groq) returns
   `{ calls: [{ id, tool, args, why }], summary }`. `validateProgram()` then
   checks tool names, required arguments, coordinates, `"$stepId"` references,
   material patch keys and unrequested destructive actions; problems go to
   Cohere's repair pass.
4. **Review** — `POST /api/ai/review` (OpenRouter, else Gemini/Cohere). Verdict,
   issues with severity and suggested fixes.
5. **Approve** — if the program contains `scene.delete` / `project.export` (or
   the planner flagged risk), execution pauses in the
   `awaiting-approval` phase and the UI shows exactly what would be destroyed.
6. **Execute** — the browser saves a version snapshot, then runs the program
   call by call through `src/ai/tools.ts` against the real editor store and
   Babylon scene. References like `{"id": "$a1"}` resolve to the id a previous
   call actually produced.
7. **Verify** — two passes, and the deterministic one wins:

   a. **Mechanical checks** (`src/ai/verifyScene.ts`, runs in the browser before
      the model is even asked). Whatever the request names concretely is checked
      in code against the post-execution document: "tree" must be a node whose
      subtree actually draws geometry, "water" must be a water entity, "night"
      must have a low sun, "add 3 crates" must have added three entities, and the
      scene must still contain visible geometry at all.
   b. **Reviewer** — `POST /api/ai/verify` (Gemini) returns `satisfied`, a 0–100
      score, what is missing and follow-ups.
   c. `mergeVerification()` then combines them: a failed check forces
      `satisfied: false` and caps the score, so an LLM can never certify a
      geometry-less "Tree" node as a delivered tree (bug 27 in the QA report). The
      panel renders every check with ✓/✗ and its evidence.
8. **Visual QA** — `POST /api/ai/visual` sends the new screenshot back to Gemini
   for a composition/lighting/material critique. It degrades to a warning when
   the vision quota is spent and never fails a run.

## 4. Tools (real, not simulated)

`src/ai/tools.ts` — 26 tools, all wired to `useEditor` and `__nexoEngine`:

| Group | Tools |
| --- | --- |
| Inspect | `scene.inspect`, `scene.find`, `project.versions` |
| Objects | `scene.add` (incl. the compound prop kinds `tree`, `pineTree`, `bush`, `rock`, `house`, `arch`, `pillar`, `fence`, `staircase` and the extra shapes `wedge`, `hexagon`, `pyramid`, `torusKnot`, `tube`), `scene.transform`, `scene.update`, `scene.parent`, `scene.duplicate`, `scene.delete`* |
| Look | `scene.select`, `camera.frame`, `viewport.screenshot` |
| Appearance | `material.set`, `material.grade` (12 presets), `lighting.configure`, `world.environment`, `world.renderer` |
| Realism | `world.light` (6 lighting presets or explicit sun elevation/azimuth/kelvin/lux), `water.add` (lagoon/sea/river/pool with buoyancy), `water.tune`, `physics.settle` (drop / splash / impulse) |
| Code | `script.set` (TypeScript behaviour) |
| Blender | `blender.build` (real bpy → GLB → `model` entity), `blender.templates` |
| Runtime | `runtime.play`, `runtime.stop`, `physics.settle` |
| Project | `project.save`, `project.rename`, `project.undo`, `project.export`*, `history.restore` |

\* destructive — needs explicit approval.

Conventions the models are held to: metres, +Y up, ground at y = 0, buildings at
`y = height / 2`, one directional sun, ≤ 40 calls per program, no delete/export
unless asked. Colours accept `"#rrggbb"`, `[r,g,b]` in 0–1 **or** 0–255.

## 4b. Blender bridge

`server/blender/blender_bridge.py` speaks one JSON line per request on stdio and
runs **headless Blender** (`bpy`). The model can only ask for the audited
operations it exposes:

| op | purpose |
| --- | --- |
| `info` | Blender/Python version + template list (also the health probe) |
| `template` | build one of 8 starter assets (`village-house`, `palm-tree`, `bamboo-fence`, `clay-pot`, `water-well`, `shed`, `boat`, `bollard`) |
| `build` | build from an explicit parts list (`kind`, `position`, `scale`, `rotation`, `color`, `roughness`, `metallic`, `smooth`) |

Output is GLB in `NEXO_BLENDER_OUT` (default `/tmp/nexo-blender`) and is served at
`/api/ai/blender/file/<name>.glb`. `blender.build` then adds a `model` entity to
the document with that URL; `SceneSync` loads it through Babylon's glTF loader
into a child `model_<id>` node, so transform, material, duplicate, undo, save and
export all behave like any other object. No code execution, no shell, no
model-controlled paths (`openAsset` only serves `^[a-z0-9_-]+\.glb$` from the
output directory).

Install: `pip install bpy` (or point `NEXO_BLENDER_PYTHON` at a Python that has
it). The Providers tab reports the live version and says what is missing when it
is absent.

## 5. Safety

- **Restore point first.** `saveCurrentProject({ forceVersion: true })` under the
  label `Before AI edit · <time>` runs before any mutating program, so the AI's
  changes can always be rolled back from the Builds/versions list.
- **Approval gate.** Destructive calls are listed for the user; `Discard` leaves
  the project untouched. The runner independently refuses unapproved destructive
  calls (`suite H` covers both paths), so a UI bug cannot delete data.
- **No secrets.** Keys stay in `.env` → server only. `.env` is git-ignored.
- **No shell, no deploy.** There is no tool that runs a command, writes an
  arbitrary file, or publishes anything.
- **Bounded work.** ≤ 60 calls, ≤ 10 plan steps, per-provider token caps,
  request timeouts and a 10-minute prompt cache.

## 6. Settings and monitoring

**Ctrl+J → Providers** (or Settings → AI):

- per-provider enabled toggle, model picker (free/paid marked), connection test
  with real latency, call/token counters, last error, cooldown indicator,
  routing flags (free-only fallback, approval requirement, auto visual review).
- The OpenRouter card explains the ZDR situation in place, so nobody flips it on
  expecting free calls.

**Tasks tab**: current project, object count, phase, percentage, per-provider
status, live tool activity with durations, and a timestamped log.

## 7. Failure handling

| Failure | Behaviour |
| --- | --- |
| Model out of free quota / 503 | rotate to that provider's next free model |
| All models of a provider limited | provider cooldown (60 s quota / 30 s rate / 8 s 5xx), chain skips it |
| Whole chain limited | HTTP 502 `rate-limited` + `retryAfterMs`; client waits and retries once, showing the countdown |
| Vision quota spent | planning continues text-only; visual QA degrades to a warning |
| Malformed plan | normalised, then retried on Groq once |
| Malformed program | validator → Cohere repair → re-validate |
| A tool call fails | recorded per call; the rest of the program still runs; the failure is fed to verification |
| User cancels | `Stop` aborts the run between steps and marks the task cancelled |

## 8. Verification

- `qa/suiteG.mjs` — 11 steps against the **real** APIs: provider tests, a Bangla
  command, a Banglish command, the scene actually changing, the restore point,
  the dashboard, key-leak scan, console cleanliness.
- `qa/suiteH.mjs` — 8 steps with no network: approval gate, discard, approved
  delete + restore point, unapproved delete skipped, `$ref` resolution,
  cancellation, secret scan.

Results are recorded in [`qa/QA-REPORT.md`](../qa/QA-REPORT.md).
