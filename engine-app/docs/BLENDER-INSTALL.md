# NEXO ⇄ Blender — install & connect

This is the real thing: NEXO talks to a live Blender through a small local bridge.
Every status you see in Studio comes from an actual socket, and every command that
reports "ok" was executed by `bpy` and confirmed back.

```
Studio (browser)  ──HTTP/SSE──▶  NEXO Local Bridge  ──WebSocket──▶  Blender add-on (bpy)
   :5173                        127.0.0.1:8787                        inside Blender
```

Three pieces, all in this repo:

| Piece | File | Runs where |
|---|---|---|
| Blender add-on | `blender/nexo_blender_addon.py` | inside Blender |
| Local bridge | `server/lib/blenderBridge.mjs` (+ CLI `bridgeCli.mjs`) | your machine, loopback only |
| Studio connector | `src/blender/BlenderPanel.tsx` + `src/blender/bridgeClient.ts` | the Studio UI |

---

## 1. Requirements

- **Blender 4.2 or newer** (developed and tested against **Blender 5.3.0**).
  The add-on detects the version and adapts: Eevee engine name, layered vs legacy
  actions, node socket names, glTF exporter options.
- **Node.js 20+** (for the bridge — the same Node the Studio uses).
- The NEXO Studio dev server (`npm run dev` in `engine-app`).

You do **not** need the Blender GUI for automated runs; the add-on has a headless
`--serve` mode. For normal work you'll use the GUI.

---

## 2. Install the add-on in Blender

1. In Blender: **Edit ▸ Preferences ▸ Add-ons ▸ Install…**
2. Pick `engine-app/blender/nexo_blender_addon.py`.
3. Enable **NEXO Engine Bridge** (it appears in the *System* category).
4. Open the 3D viewport sidebar with **N**, and click the **NEXO** tab.

That tab is the Blender panel the integration asks for. It has:

| Control | What it really does |
|---|---|
| **Connect to NEXO** | Opens the WebSocket to the bridge and announces version + capabilities |
| **Get Pairing Code** | Asks the bridge for a one-time code and displays it |
| **Select Project** | Lists the projects this Blender session may write to |
| **Inspect Scene** | Prints the object/material/triangle report into the panel |
| **Import from NEXO** | Pulls an exported `.glb` from the bridge asset store |
| **Export to NEXO** | Exports the selection/scene as GLB into the bridge store |
| **Render Preview** | Renders with the real engine and shows the PNG |
| **Sync Status** / **Task History** | Live socket state, last error, recent commands |

---

## 3. Start the bridge

```bash
cd engine-app
npm run bridge
```

Expected output:

```
[bridge] NEXO Local Bridge 1.0.0 → http://127.0.0.1:8787
[bridge] Blender socket      → ws://127.0.0.1:8787/blender
[bridge] workspace           → /tmp/nexo-bridge
[bridge] waiting for Blender… (install blender/nexo_blender_addon.py, then Connect)
```

The bridge binds to **127.0.0.1 only**. There is deliberately no option to expose
it on a LAN interface: an unauthenticated Blender control port on the internet is
remote code execution, and no button in this project will create one.

Optional environment:

| Variable | Default | Meaning |
|---|---|---|
| `NEXO_BRIDGE_PORT` | `8787` | loopback port |
| `NEXO_BRIDGE_DATA` | `/tmp/nexo-bridge` | exports / renders / imports / projects / audit.log |
| `NEXO_BRIDGE_TOKEN_TTL` | `8h` | absolute session lifetime |

The Studio dev server proxies `/api/bridge/*` to `127.0.0.1:8787`, so the browser
talks same-origin and no token ever crosses a CORS boundary.

---

## 4. Connect from Studio

1. Open the Studio (`npm run dev` → the URL it prints).
2. Click the **Blender** tab in the centre tab strip.
3. The chip must read **Bridge up · Blender not paired** (or *not running* — see
   troubleshooting).
4. In Blender's NEXO panel press **Get Pairing Code**. A code like `SQHQ-KC25`
   appears, valid for 90 seconds, single use.
5. Paste it into the Studio field and press **Pair**.
6. The chip turns **Live · paired with Blender** and shows the real
   `Blender 5.3.0 · add-on 1.0.0`.

A URL alone is never permission: the code has to come out of *your* Blender. The
bridge issues the token; Studio stores it under `nexo.bridge.token.<endpoint>` and
the bridge keeps only a SHA-256 of it.

---

## 5. First real run

1. **Inspect scene** — the left column fills with the actual object list
   (name, type, triangles, materials, transforms, selection).
2. Pick a group in the middle column (**Objects**, **Materials**, **Render**…) and
   run any command from the generated form. Arguments are validated against the
   27-command protocol before anything reaches `bpy`.
3. Select objects, press **Export GLB** → the file appears under *Assets from
   Blender*.
4. Press **Import** on that asset → a new entity appears in the NEXO scene pointing
   at the real GLB served by the bridge.
5. **Render** group → `render.preview` → the PNG shows up in the panel.

Destructive commands (`object.delete`, `project.open`) come back as
`428 E_APPROVAL_REQUIRED` and the bridge raises an **approval card** in Studio.
Nothing is deleted until you click Approve; approvals are bound to the exact
command *and* a hash of its arguments, so an approval cannot be replayed for a
different request.

---

## 6. AI tools

The agent has four tools, all of which go through the same validated path:

| Tool | Purpose |
|---|---|
| `blender.commands` | List the 27 commands, their arguments and which are destructive |
| `blender.live` | Run one command with structured args; returns the real result |
| `blender.render` | `render.preview` → returns the rendered PNG URL |
| `blender.import_asset` | Put an exported GLB into the NEXO scene as an entity |

They are honest by construction: with no bridge they return
`ok:false, "The NEXO Local Bridge is not running"`; with a bridge but no paired
session they return the pairing instruction; a destructive action returns
`needsApproval` so the agent has to ask you instead of retrying.

---

## 7. Headless / automated use

```bash
# Blender add-on self-test (no GUI, no bridge)
npm run blender:selftest

# Full integration suite: real bridge + real Blender subprocess
npm run bridge:test

# The same thing, seen from the Studio's own origin (needs `npm run dev`):
npm run bridge:studio

# Browser smoke of the Blender tab inside the real editor:
npm run bridge:panel
```

The suite starts its own bridge, launches Blender headless, pairs, and then
exercises object creation, materials, modifiers, UVs, rigging, animation, GLB
export **and** import (file parsed back), a real EEVEE render (PNG pixels
verified), every refusal path, reconnect after `SIGKILL`, and an audit sweep that
the session token never leaks into the event stream.
