# Phase 1 — Engine core: kernel, streaming planner, memory budget, auto LOD

Everything here is implemented, unit-tested and (for LOD) measured in a real browser
run. No feature below is a settings switch that does nothing.

## 1. Engine kernel — `src/engine/core/kernel.ts`

A scheduler every subsystem registers with. It exists so that per-frame work is
*ordered, measured, budgeted and independently disableable* instead of a growing pile
of ad-hoc calls in `RenderingManager.stepFrame`.

| Property | Value |
| --- | --- |
| Phases (in order) | `input → simulate → stream → animate → transform → prepass → camera → late` |
| Ordering inside a phase | lower `priority` first |
| Delta time | clamped to `[0, 0.1] s` — a paused tab cannot teleport physics |
| Failure isolation | a throwing system is disabled with `console.warn`, the frame continues |
| Cost tracking | per-system EMA + peak, `budgetMs` breach counting |
| Quality fan-out | `kernel.setQuality(profile)` notifies every system |

API: `register / get / unregister / setEnabled / setQuality / step / getStats / getTotalMs`.

Registered systems (in `RenderingManager`):

| id | phase | priority | budget |
| --- | --- | --- | --- |
| `runtime` | simulate | 5 | 8 ms |
| `environment` | simulate | 10 | 6 ms |
| `water` | simulate | 20 | 4 ms |
| `lod` | transform | 10 | 2 ms |
| `camera` | camera | 5 | 2 ms |
| `gizmos` | camera | 10 | 3 ms |

Tests: `src/__tests__/kernel.test.ts` — 8/8.

## 2. Streaming planner — `src/engine/world/streamGrid.ts`

Pure functions (no Babylon) that decide which world cells to load, upgrade, downgrade
or unload for a viewer position.

* **Hysteresis.** `unloadRadius` (500 m) is far outside `lodRadius` (350 m), so a cell
  on the boundary cannot thrash between load/unload each frame.
* **Nearest-first.** Loads are sorted by distance to the cell *footprint*, then capped
  by `maxLoadsPerFrame`.
* **LOD rings.** `levelFor()` maps distance to `full / lod / imposter / unloaded`.
  A loaded cell that drifts outward is downgraded, never silently kept at full cost.
* **Look-ahead.** Viewer velocity projects the load centre forward, scaled by
  `min(1, speed / 12)` so a walking player is not pre-loaded for as a jet.
* **Caps.** `maxLoadsPerFrame` per frame, `maxLoadedCells` globally, `deferred` count
  reported so the caller can see the backlog.

The LOD-upgrade allowance is separate from the new-load allowance: an upgrade is a
cheap geometry swap, and starving it behind new loads made a cell that the viewer
walked back into stay coarse indefinitely (this was a real bug found by the tests).

Tests: `src/__tests__/streaming.test.ts` — 18/18.

## 3. Memory budget — `src/engine/core/memoryBudget.ts`

Per-category accounting with a device-derived total.

* Shares: texture 0.5, geometry 0.3, audio 0.1, script 0.02, other 0.08 (renormalised).
* Eviction order: pinned-exempt, then `priority` ascending, then `lastUsed` ascending
  (coldest first).
* **Pinning.** Visible resources are pinned and can never be evicted. That is what
  makes "critical" meaningful: if pinned content cannot fit, `pressure > 1` and
  `critical: true` are reported, and the engine must lower quality rather than throw
  away the thing the user is looking at.
* Replacing a tracked id disposes the previous handler, so reloading a texture does
  not leak the old one.

## 4. Auto LOD — `src/engine/optimise/`

Three files, each testable in isolation:

**`simplify.ts`** — quadric error metric (QEM) edge-collapse decimation
(Garland & Heckbert 1997), the real algorithm, not vertex skipping:

* 10-value symmetric quadric per vertex, accumulated from incident face planes
* optimal placement per collapse from the 3×3 quadric system, with a least-cost
  fallback over `{u, v, midpoint}` for the singular (locally flat) case — flat regions
  are exactly where heavy simplification *should* happen, so a singular solve must not
  be treated as "skip"
* boundary edges get a ×1000 perpendicular plane so open meshes keep their rim
* collapses that would flip a face normal (> ~78°) or create a degenerate triangle are
  rejected
* binary min-heap with version stamps (no decrease-key)
* vertex buffer compacted at the end — no orphaned vertices reach the GPU

Measured on the test meshes: a 768-triangle sphere → 10 % keeps every vertex within
6 % of the unit radius; a tessellated cube keeps its bounding box to ±0.02 at 20 %;
a 3 072-triangle mesh simplifies in well under a second.

**`lodPlan.ts`** — switch distances. Bands scale with the bounding radius, so a 20 m
building keeps full detail much further out than a 1 m crate. Geometric spacing,
clamped to the camera far plane, scaled by the quality profile.

**`autoLod.ts`** — applies it to live Babylon meshes. Geometry is swapped **in place**
on the same `Mesh` (not via Babylon `LODLevel`s, which create new meshes) so picking,
gizmos, selection and the scene graph keep working mid-edit. UVs are dropped on coarse
levels and normals recomputed: a vertex-collapsing simplifier cannot remap UVs
correctly, and a wrong-but-interpolated UV is worse than none at a distance where it
is invisible.

Excluded automatically: anything engine-owned or camera-attached (`__nexo_` prefix,
atmosphere, sky, water, terrain, grass, particles, grid, gizmos) — distance to those is
meaningless and simplifying a sky dome visibly cracks it.

Only meshes above 400 triangles get a chain; below that draw calls dominate and a chain
costs memory for nothing.

### Measured in the browser (`qa/lodSmoke.mjs`)

Dense sphere added through the real engine, camera moved with an ArcRotateCamera:

| camera radius | sphere triangles | level | total saved | total level |
| --- | --- | --- | --- | --- |
| 12 m | 17 424 | 0 | 0 | 0,0,0 |
| 260 m | **5 227** | 3 | 18 319 | 3,3,2 |
| 10 m | 17 424 | 0 | 0 | 0,0,0 |

`errors: []`. Screenshot: `qa/out/auto-lod.png`, numbers: `qa/out/auto-lod.json`.

Note: the HUD in that screenshot reads 1 FPS — this sandbox renders with SwiftShader
(software GL) and no GPU, so it is not a frame-rate measurement.

## Test totals

| suite | result |
| --- | --- |
| kernel | 8/8 |
| streaming + memory budget | 18/18 |
| LOD planning | 10/10 |
| mesh simplification | 9/9 |
| **full unit suite** (excl. `blenderLive`) | **114/114**, 7 files |
| `tsc --noEmit` | clean |

## Still open in Phase 1/2

* ECS with spatial partitioning (currently entities are a plain array; the streaming
  planner and LOD are independent of it so this can land next without rework).
* Fixed-timestep physics with render interpolation — Havok is still stepped per frame.
* Frustum/occlusion culling and instancing pass (Babylon provides hardware culling;
  the explicit manager and instancing policy are not written yet).
* Wire the memory budget to real texture/model lifetimes and surface it in the HUD.

---

## Physics: contact-manifold correctness (round 2)

The sandbox screenshot showed every prop below the floor (y ≈ −27 m). Three separate
defects were behind it, all in the collision layer. Each now has a regression test in
`src/__tests__/craftedTables.test.ts`.

1. **Narrow-phase dispatch was sphere-first only.** `narrowPhase` compared collider
   kinds in one order, so `sphere ↔ box` and `box ↔ box` fell through to the
   bounding-sphere fallback. A 40 m × 1 m floor has a 28 m bounding sphere, so props
   "hit" a phantom sphere and were pushed sideways out of the world. Fixed by
   dispatching on the *unordered* pair with an explicit `flip` flag; every supported
   combination is listed, and `capsuleBox` was added for capsule/cylinder ↔ box.
2. **Normal sign convention was inverted for sphere/box and capsule/box.** The
   convention in this file is *normal points from A into B*. `sphereBox` and
   `capsuleBox` returned the outward direction, so the solver applied ground contacts
   backwards. Now uniform and asserted in both argument orders.
3. **Box ↔ box had a single contact point at the midpoint of the two centres.**
   That is fine for two crates of similar size and catastrophic for a 0.6 m crate on a
   40 m floor: the impulse landed 0.4 m off the true contact patch, produced a torque,
   spun the crate up to 7 rad/s, and the spin flung it off the floor. Replaced with
   Sutherland–Hodgman face clipping (`boxBoxManifold`): reference face from SAT, incident
   face clipped by the four side planes, up to four contact points. Boxes now rest flat
   and stacks are stable.

Consequences surfaced in the UI:

* `PhysicsWorld.getManifolds()` and `contactsFor(id)` expose the last step's manifolds.
* The sandbox contact overlay draws the **true manifold points** plus the contact
  normal, coloured by depth, instead of a body-pair midpoint.
* `inspect()` returns the real per-body contact count; the panel body table gained a
  `ct` column. In the smoke run a resting box reports 4 points and a resting sphere 1.

Validation after the fixes:

| gate | result |
| --- | --- |
| unit suite (excl. `blenderLive`) | **281/281**, 12 files |
| physics Lab, module level | 45/45 |
| physics Lab, in browser via the real button | **45/45 · worst 0.798 % · 115 ms** |
| `npm run build` (`tsc -b` + vite) | **clean** — first real type gate run on the physics code |
| oxlint (physics + lab panel) | 0 warnings, 0 errors |

Sandbox state after the smoke run: 9 bodies, all 8 props at y = 0.30–0.35 m with
|v| < 0.05 m/s, 7 with a resolved contact, 2.15 mm maximum penetration (slop),
stability `ok` — previously they were at y = −27 m with no contacts at all.
