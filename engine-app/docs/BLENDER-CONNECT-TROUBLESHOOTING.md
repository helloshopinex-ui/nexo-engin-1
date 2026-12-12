# NEXO ⇄ Blender — connection & troubleshooting

Everything below is written from failure modes actually hit while building and
testing this integration against Blender 5.3.0. Each entry: **symptom → cause →
fix**. If you add a new failure pattern, add it here.

---

## Where to look first

| Signal | Where |
|---|---|
| Studio panel chip | Blender tab, top-left |
| Live bridge state | `GET http://127.0.0.1:8787/api/bridge/status` |
| Bridge terminal | the `npm run bridge` console |
| Blender side | NEXO panel ▸ *Sync Status* and *Task History* |
| Audit trail (never contains tokens) | `NEXO_BRIDGE_DATA/audit.log`, and *Activity* in Studio |
| Add-on log (headless) | `blender-addon.log` next to `npm run bridge:test` output |

---

## `Bridge not running`

**Cause:** no process is answering on `/api/bridge/status` (proxied) or on
`127.0.0.1:8787` (direct).

**Fix:**
```bash
cd engine-app && npm run bridge
curl -s http://127.0.0.1:8787/api/bridge/status   # {"bridge":{...},"blender":{...}}
```
If the terminal is fine but the panel still says it: your Studio dev server was
started before `vite.config.ts` gained the `/api/bridge` proxy — restart
`npm run dev`. (The client then falls back to the direct port, which only works
when Studio runs on loopback.)

---

## `Bridge up · Blender not paired`

Bridge is healthy, `blender.connected` is `false` or no session exists.

1. Blender running, add-on enabled? NEXO panel ▸ **Connect to NEXO**.
2. Look at `npm run bridge` output — you should see `blender-joined` with a
   version line.
3. Pair in either direction:
   - Blender **Get Pairing Code** → paste into Studio → **Pair**, or
   - Studio **Code** button → the code appears in both places → **Pair**.

Pairing codes are **single use** and expire after **90 s**. A second attempt with
the same code is refused (`pairing-code-refused`) — that is the design, not a bug.

---

## `Paired` but every command fails

Check the *Activity* log; the panel prints the bridge's own error string.

| Error | Meaning | Fix |
|---|---|---|
| `E_NO_BLENDER` (503) | Bridge up, Blender socket closed | Reconnect in Blender |
| `E_APPROVAL_REQUIRED` (428) | Destructive command | Approve the card in Studio |
| `E_UNKNOWN_COMMAND` (400) | Command not in the protocol table | Use `blender.commands` |
| `E_INVALID_ARGS` (400) | Bad/missing argument | The message names the argument |
| `E_UNSAFE_PATH` (400) | File name tried to escape the workspace | Use a plain file name |
| `E_UNSUPPORTED` (409) | The running Blender can't do it | See capability row below |
| `E_BLENDER_FAILED` (502) | `bpy` raised | The traceback is in the error text |
| `E_FILE_MISSING` (502) | Command said ok but no file appeared | Re-run; check disk space in `NEXO_BRIDGE_DATA` |

**Stale token:** sessions are 8 h absolute / 45 min idle. When one expires the
bridge answers `Unknown session token. Re-pair from Blender.` — the panel drops
back to *not paired* and asks you to re-pair.

---

## Rendering is slow, or `render.preview` times out

Blender renders take real time, and the spread is enormous. Measured on this
project's CPU-only box: a 320×180 frame took **7 s** when the machine was idle,
**261–303 s** under normal load, and **779 s** while a second Blender and a browser
were also running. That is not a hang.

- The bridge holds the command open (per-command ceiling **900 s**) and never
  declares Blender gone while a command is in flight. A shorter deadline is a bug:
  it turns a correct render into a reported failure. If you need a longer one for a
  big frame, pass a larger timeout rather than lowering it. `bpy` is main-thread-only, so any
  real work blocks its socket loop — a "no message in 20 s ⇒ dead" heartbeat is
  wrong and used to kill healthy renders. Don't reintroduce one.
- Lower `width`/`height`/`samples` for previews.
- Only one Blender instance can render at a time on 8 GB; the bridge will refuse a
  second concurrent command rather than thrash RAM.

---

## Capability differences between Blender versions

The add-on reports `capabilities` in `status` (visible at the bottom of Studio's
right column). Known ones:

- **`engines`**: Blender 5.3 exposes `BLENDER_EEVEE` only (no `BLENDER_EEVEE_NEXT`).
  The add-on picks whatever the version actually offers.
- **`draco: false`** — some Linux/CI builds ship without the Draco/MeshOptimizer
  shared libraries. Export still works (uncompressed GLB); *texture compression*
  falls back to PNG/JPEG inside the GLB. If you need Draco, install a build that
  has it; nothing in this pipeline silently pretends it worked.
- **`smartProject`** — UV smart-project is used when present, otherwise the add-on
  falls back to a cube projection and says so in the result.
- **Layered actions (Blender 4.4+)**: `action.fcurves` no longer exists. Animation
  counts walk `action.layers ▸ strips ▸ channelbags ▸ fcurves`. If you write your
  own add-on code, guard with `hasattr(action, "fcurves")`.

---

## The GLB exports but looks wrong in NEXO

1. Open the file the bridge serves:
   `GET /api/bridge/asset/exports/<name>.glb` — it must be
   `model/gltf-binary`, and the first 4 bytes must be `glTF`.
2. Check what went in: `blender.live` → `asset.export` returns
   `meshes`, `materials`, `accessors`, `bytes`. A `materials: 0` file means the
   objects had no material assigned in Blender.
3. UVs: the suite asserts a `VEC2` TEXCOORD accessor exists. If textures look
   broken, run `uv.unwrap` before exporting.
4. Scale: NEXO is Y-up; Blender is Z-up. The exporter converts (`+Y up`), so a
   Blender object 2 m tall imports 2 m tall. If something is 100× off, your export
   used centimetres.

---

## Import from NEXO into Blender fails

- The bridge only serves files from its own `imports/`/`exports/` directories;
  `E_UNSAFE_PATH` means the name tried to leave them.
- `asset.import` accepts `.glb`, `.gltf`, `.obj`, `.fbx` (FBX only if that Blender
  build has the add-on enabled — the capability list says `fkImport`/`objImport`).
- A GLB with Draco compression cannot be read by a Blender built without Draco.
  Export uncompressed or use a Draco-capable build.

---

## "It says connected but nothing happens"

The integration is built so this cannot silently happen, which means each layer
reports its own truth:

1. Panel chip ← `GET /status` every 5 s **and** the SSE stream.
2. Command results ← the bridge's `callCommand()`: validate → path guard →
   approval → capability → dispatch → **verify the output file exists**.
3. Only then does Studio print `command · N ms`.

So if a button does nothing, the Activity log will have said why. If the log is
empty, the request never reached the bridge — check the browser devtools Network
tab for `/api/bridge/*` and whether the dev server proxy is up.

---

## "Nothing is selected, and selection-only export was requested"

`asset.export` defaults to the whole scene, but the Studio panel exports the
**selection** when you have objects ticked. Selecting rows in the panel does not by
itself change Blender's selection — press **Select in Blender** first (or pass
`selection: false` to export everything). The error text is Blender's own; it is
reported verbatim on purpose.

## A primitive fails with `keyword ... unrecognized`

Each `bpy.ops.mesh.*_add` operator takes different geometry keywords, and they moved
between versions (`radius` vs `major_radius`/`minor_radius` for a torus,
`radius1`/`radius2` for a cone). The add-on now tries the version-appropriate
spellings in order and falls back to Blender's defaults, so a primitive is always
created — if you add a new primitive, add its spellings to that list in
`op_object_create`.

## Render previews or imported models are broken images (401)

Asset files are fetched by `<img>`/GLTFLoader, which cannot send a bearer token, so
every asset URL carries a **15-minute HMAC signature** bound to its exact path. A 401
means the link is unsigned, was tampered with, was reused for another file, or has
expired — reload the panel to get a fresh one. Never "fix" this by moving the asset
route back behind the session gate: that is what broke it.

## Never do this

- ❌ Bind the bridge to `0.0.0.0`, port-forward it, or put it behind a public
  reverse proxy. That is remote code execution on your machine.
- ❌ "Fix" a slow render by shortening the command timeout below the real render
  time; you'll get `E_BLENDER_FAILED`/timeout while Blender is fine.
- ❌ Add a command that takes raw Python. The 27-command table is the sandbox.
- ❌ Auto-approve destructive commands. The user must click.

---

## Quick health script

```bash
curl -s http://127.0.0.1:8787/api/bridge/status | python3 -m json.tool | \
  head -20                       # bridge + blender versions, capabilities
curl -s -o /dev/null -w '%{http_code}\n' \
  -X POST http://127.0.0.1:8787/api/bridge/pairing   # expect 200, issues a code
tail -20 /tmp/nexo-bridge/audit.log                  # what really happened
```

Expected healthy audit tail: `blender-joined`, `pairing-code-issued`, `paired`,
then `command-succeeded` lines with millisecond durations.
