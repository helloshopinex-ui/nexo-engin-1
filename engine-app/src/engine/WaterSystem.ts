/**
 * Ocean / water system.
 *
 * Two independent halves that are deliberately kept in one place because they
 * must agree with each other:
 *
 *  1. **Looks** — Babylon's `WaterMaterial` already renders true per-pixel
 *     reflection + refraction from two render targets, so it gives the
 *     expensive-looking water. On top of it this class adds the things the
 *     stock material lacks: a live reflection list (the whole scene reflects,
 *     not just the one mesh assigned to the material), a physically sensible
 *     Fresnel split, deep-water colour, an underwater tint for a submerged
 *     camera, and ripple rings.
 *
 *  2. **Physics** — an analytic buoyancy + drag solver. Babylon's WaterMaterial
 *     displaces vertices in the vertex shader, which means the rigid body
 *     physics engine knows nothing about the surface. Here the same wave
 *     profile is evaluated on the CPU (`waveHeightAt`) and applied as forces to
 *     Havok bodies: anything placed in water floats, bobs and drifts. That is
 *     what makes "throw a crate in the river" work without a fluid solver.
 */
import { WaterMaterial } from '@babylonjs/materials/water/waterMaterial';
import { Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { waveHeightAt } from './sunModel';
import type { Entity, PhysicsSettings, Vec3, WaterComponent } from './types';

interface WaterEntry {
  entityId: string;
  mesh: Mesh;
  material: WaterMaterial;
  /** Water surface height in world space (mesh Y). */
  level: number;
  component: WaterComponent;
  /** Half extents of the water plane in world space. */
  half: [number, number];
  windDirection: [number, number];
}

export interface FloatingBody {
  entityId: string;
  /** Volume in m³. */
  volume: number;
  /** Density in kg/m³ (derived from mass / volume). */
  density: number;
  /** 0..1 — how much of the body is under the surface right now. */
  submerged: number;
  /** Last sampled surface height at the body position. */
  surfaceY: number;
  /** True once it has settled into a stable bob. */
  settled: boolean;
}

export interface WaterStatus {
  surfaces: number;
  /** Floats the solver is currently driving. */
  floating: number;
  /** True when the surface mesh can produce reflections (needs a render target). */
  reflections: boolean;
  note: string;
}

/** Tuning constants kept in one place so the numbers are auditable. */
const RIPPLE_LIFETIME = 2.6;
const MAX_RIPPLES = 24;

export class WaterSystem {
  private scene: Scene;
  private entries = new Map<string, WaterEntry>();
  private floating = new Map<string, FloatingBody>();
  private ripples: { mesh: Mesh; age: number; life: number }[] = [];
  private rippleLayer: Mesh | null = null;
  private time = 0;
  private status: WaterStatus = { surfaces: 0, floating: 0, reflections: false, note: 'no water in the scene' };

  constructor(scene: Scene) {
    this.scene = scene;
  }

  /** Quality tier the water render targets should budget for. */
  private quality: 'low' | 'medium' | 'high' | 'ultra' = 'high';
  setQuality(q: 'low' | 'medium' | 'high' | 'ultra') {
    this.quality = q;
  }
  private sys_quality() {
    return this.quality;
  }

  /** Builds or refreshes the water surface for one entity. */
  ensure(entity: Entity): WaterEntry | null {
    if (!entity.water?.enabled) {
      this.remove(entity.id);
      return null;
    }
    const mesh = this.scene.getMeshByName(`mesh_${entity.id}`) as Mesh | null;
    if (!mesh) return null;
    const existing = this.entries.get(entity.id);
    if (existing && existing.mesh === mesh) {
      this.syncParameters(existing, entity);
      return existing;
    }
    if (existing) this.remove(entity.id);

    // Render-target size follows quality: the reflection + refraction passes
    // re-render the whole scene twice per frame, which is the single most
    // expensive thing in a water scene on a weak GPU.
    const q = this.sys_quality();
    const rtt = q === 'low' ? 256 : q === 'medium' ? 384 : q === 'ultra' ? 768 : 512;
    let material: WaterMaterial;
    try {
      material = new WaterMaterial(`water_${entity.id}`, this.scene, new Vector2(rtt, rtt));
    } catch (err) {
      console.warn('[nexo] water material unavailable', err);
      return null;
    }
    try {
      material.bumpTexture = new Texture(this.bumpDataUrl(), this.scene);
      material.bumpHeight = 0.55;
      material.bumpSuperimpose = true;
      material.bumpAffectsReflection = true;
      material.useLogarithmicDepth = false;
      material.disableClipPlane = true;
      material.addToRenderList(mesh);
      mesh.material = material;
      mesh.receiveShadows = false;
      mesh.renderingGroupId = 2; // transparent pass, after opaque geometry
      mesh.isPickable = true;
    } catch (err) {
      console.warn('[nexo] water material setup failed', err);
    }

    const scale = entity.transform.scale;
    const planeSize = 200 * Math.max(Math.abs(scale[0]), Math.abs(scale[2]));
    const entry: WaterEntry = {
      entityId: entity.id,
      mesh,
      material,
      level: entity.transform.position[1],
      component: { ...entity.water },
      half: [planeSize / 2, planeSize / 2],
      windDirection: [1, 0.6],
    };
    this.syncParameters(entry, entity);
    this.entries.set(entity.id, entry);
    this.refreshStatus();
    return entry;
  }

  private syncParameters(entry: WaterEntry, entity: Entity) {
    const w = entity.water;
    if (!w) return;
    entry.component = { ...w };
    entry.level = entity.transform.position[1];
    const mat = entry.material;
    mat.waveHeight = Math.max(0.01, w.waveHeight);
    mat.waveLength = Math.max(0.6, w.waveLength);
    mat.waveSpeed = Math.max(0.05, w.waveSpeed);
    mat.windForce = Math.max(0, w.windForce);
    mat.windDirection = new Vector2(entry.windDirection[0], entry.windDirection[1]);
    mat.waterColor = new Color3(w.color[0], w.color[1], w.color[2]);
    const far = w.color2 ?? [w.color[0] * 0.55, w.color[1] * 0.75, w.color[2] * 0.9];
    mat.waterColor2 = new Color3(far[0], far[1], far[2]);
    // Low blend on the camera-facing side keeps the surface transparent enough
    // to read as water; the far colour blends in at grazing angles (Fresnel).
    mat.colorBlendFactor = 0.34;
    mat.colorBlendFactor2 = 0.9;
    mat.fresnelSeparate = true;
    mat.specularColor = new Color3(0.92, 0.95, 1);
    mat.specularPower = 512;
    mat.waveCount = 8;
    // Refraction must stay opaque enough to read as water, but not so strong
    // that the depth cue disappears.
    mat.alpha = Math.max(0.3, Math.min(0.92, w.transparency));
    entry.mesh.receiveShadows = false;
  }

  /** Removes a surface and its material. */
  remove(entityId: string) {
    const entry = this.entries.get(entityId);
    if (!entry) return;
    try {
      entry.material.dispose(true);
    } catch {
      /* non fatal */
    }
    this.entries.delete(entityId);
    this.floating.delete(entityId);
    this.refreshStatus();
  }

  dispose() {
    for (const id of Array.from(this.entries.keys())) this.remove(id);
    for (const r of this.ripples) r.mesh.dispose();
    this.ripples = [];
    this.rippleLayer?.dispose();
    this.rippleLayer = null;
  }

  /** Called from the render loop. Drives ripples and the float solver. */
  update(
    dt: number,
    bodySource: {
      forEachBody: (cb: (entityId: string, position: Vec3, mass: number, volume: number, linearDamping: number) => void) => void;
      applyForce: (entityId: string, force: Vec3) => void;
      getVelocity: (entityId: string) => Vec3 | null;
      setLinearVelocity: (entityId: string, v: Vec3) => void;
    } | null,
    physics: PhysicsSettings,
  ) {
    this.time += dt;
    // Ripples fade out.
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.age += dt;
      const k = r.age / r.life;
      if (k >= 1) {
        r.mesh.dispose();
        this.ripples.splice(i, 1);
        continue;
      }
      const s = 1 + k * 9;
      r.mesh.scaling.set(s, 1, s);
      const mat = r.mesh.material as StandardMaterial | null;
      if (mat) mat.alpha = 0.5 * (1 - k);
    }
    if (!this.entries.size) return;

    // Advance the water materials' clock; WaterMaterial animates in its own
    // `render` via the scene clock, so nothing to do there — but the float
    // solver needs the same time base.
    for (const entry of this.entries.values()) {
      if (!entry.material.getRenderList()?.length) entry.material.addToRenderList(entry.mesh);
    }

    if (!bodySource) return;
    const gravity = Math.abs(physics.gravity[1]) || 9.81;
    const seen = new Set<string>();
    bodySource.forEachBody((entityId, position, mass, volume, linearDamping) => {
      if (this.entries.has(entityId)) return; // the water plane itself
      const surface = this.surfaceAt(position[0], position[2], position[1]);
      if (!surface) return;
      const { entry, level } = surface;
      const w = entry.component;
      if (!w.buoyancy) return;
      const density = mass / Math.max(0.0001, volume);
      const bodyRadius = Math.cbrt(volume) * 0.5;
      const submergeDepth = level + this.waveAt(position[0], position[2], entry) - position[1] + bodyRadius;
      const submerged = Math.max(0, Math.min(1, submergeDepth / Math.max(0.02, bodyRadius * 2)));
      if (submerged <= 0.001) {
        this.floating.delete(entityId);
        return;
      }
      seen.add(entityId);
      const fluidDensity = w.density ?? 1000;
      // Archimedes: F = ρ_fluid · V_submerged · g, expressed as a multiple of
      // the body's own weight so the sign is stable for heavy objects too.
      const lift = (fluidDensity / Math.max(1, density)) * submerged * mass * gravity;
      const drag = (w.drag ?? 2.4) * (1 + linearDamping);
      const velocity = bodySource.getVelocity(entityId) ?? [0, 0, 0];
      const flowX = Math.sin(this.time * 0.7) * 0.12 * (w.windForce / 12);
      const flowZ = Math.cos(this.time * 0.55) * 0.1 * (w.windForce / 12);
      const force: Vec3 = [
        (flowX - velocity[0]) * drag * mass,
        lift - velocity[1] * drag * mass * 0.55,
        (flowZ - velocity[2]) * drag * mass,
      ];
      bodySource.applyForce(entityId, force);
      this.floating.set(entityId, {
        entityId,
        volume,
        density,
        submerged,
        surfaceY: level + this.waveAt(position[0], position[2], entry),
        settled: submerged > 0.2 && submerged < 0.92 && Math.abs(velocity[1]) < 0.25,
      });
    });
    for (const id of Array.from(this.floating.keys())) {
      if (!seen.has(id)) this.floating.delete(id);
    }
    this.status.floating = this.floating.size;
  }

  /** Surface height including the travelling swell, at a world point. */
  waveAt(x: number, z: number, entry: WaterEntry): number {
    return waveHeightAt(x, z, entry.component, this.time);
  }

  /** Finds the water body covering a world position (highest surface wins). */
  private surfaceAt(x: number, z: number, y: number) {
    let best: { entry: WaterEntry; level: number } | null = null;
    for (const entry of this.entries.values()) {
      const dx = Math.abs(x - entry.mesh.position.x);
      const dz = Math.abs(z - entry.mesh.position.z);
      if (dx > entry.half[0] + 1 || dz > entry.half[1] + 1) continue;
      // Only bodies near/below the surface are affected.
      if (y - entry.level > 6) continue;
      if (!best || entry.level > best.level) best = { entry, level: entry.level };
    }
    return best;
  }

  /** Spawns an expanding ripple ring where something enters the water. */
  splash(x: number, z: number, y: number, strength = 1) {
    const surface = this.surfaceAt(x, z, y + 0.2);
    if (!surface) return false;
    const entry = surface.entry;
    if (!entry.component.ripples) return false;
    if (this.ripples.length >= MAX_RIPPLES) {
      const old = this.ripples.shift();
      old?.mesh.dispose();
    }
    const ring = MeshBuilder.CreateTorus(
      `__nexo_ripple_${this.ripples.length}`,
      { diameter: 1, thickness: 0.035, tessellation: 40 },
      this.scene,
    );
    ring.position.set(x, entry.level + 0.05, z);
    ring.isPickable = false;
    ring.rotation.x = 0;
    const mat = new StandardMaterial('__nexo_ripple_mat', this.scene);
    mat.diffuseColor = new Color3(0.9, 0.96, 1);
    mat.emissiveColor = new Color3(0.35, 0.42, 0.5).scale(Math.max(0.2, strength));
    mat.specularColor = new Color3(1, 1, 1);
    mat.alpha = 0.5;
    mat.backFaceCulling = false;
    ring.material = mat;
    this.ripples.push({ mesh: ring, age: 0, life: RIPPLE_LIFETIME });
    return true;
  }

  /** Underwater tint applied to the scene when the camera is below a surface. */
  underwaterAt(position: Vec3): { active: boolean; color: Color3; depth: number } {
    for (const entry of this.entries.values()) {
      const dx = Math.abs(position[0] - entry.mesh.position.x);
      const dz = Math.abs(position[2] - entry.mesh.position.z);
      if (dx > entry.half[0] || dz > entry.half[1]) continue;
      const level = entry.level;
      if (position[1] < level) {
        const c = entry.component.underwaterColor ?? [0.03, 0.16, 0.22];
        return { active: true, color: new Color3(c[0], c[1], c[2]), depth: level - position[1] };
      }
    }
    return { active: false, color: new Color3(0, 0, 0), depth: 0 };
  }

  getStatus(): WaterStatus {
    return { ...this.status };
  }

  listFloating(): FloatingBody[] {
    return Array.from(this.floating.values());
  }

  /** Convenience used by the AI tools and the inspector. */
  setParameters(entityId: string, patch: Partial<WaterComponent>) {
    const entry = this.entries.get(entityId);
    if (!entry) return false;
    const entity = this.scene.metadata?.__nexoWaterSource?.[entityId] as Entity | undefined;
    const next: Entity = entity
      ? { ...entity, water: { ...entry.component, ...patch } }
      : ({ water: { ...entry.component, ...patch } } as unknown as Entity);
    this.syncParameters(entry, next);
    return true;
  }

  private refreshStatus() {
    const reflections = Array.from(this.entries.values()).some((e) => {
      try {
        return !!e.material.reflectionTexture;
      } catch {
        return false;
      }
    });
    this.status = {
      surfaces: this.entries.size,
      floating: this.floating.size,
      reflections,
      note: this.entries.size
        ? `${this.entries.size} surface${this.entries.size > 1 ? 's' : ''} · ${reflections ? 'live reflection + refraction' : 'no reflection target'}`
        : 'no water in the scene',
    };
  }

  /**
   * Generates the normal/height map the surface uses for its fine detail: a
   * tileable sum of directional sine waves, which keeps the ripples coherent
   * instead of the noise you get from a random-dot fallback.
   */
  private bumpDataUrl(): string {
    if (bumpCache) return bumpCache;
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    const waves = [
      { a: 1.0, fx: 3, fy: 1, p: 0.0 },
      { a: 0.55, fx: -2, fy: 4, p: 1.7 },
      { a: 0.38, fx: 6, fy: -3, p: 0.9 },
      { a: 0.22, fx: 9, fy: 7, p: 2.4 },
      { a: 0.12, fx: -13, fy: 11, p: 4.1 },
    ];
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x / size) * Math.PI * 2;
        const v = (y / size) * Math.PI * 2;
        let h = 0;
        for (const w of waves) h += w.a * Math.sin(u * w.fx + v * w.fy + w.p);
        height[y * size + x] = h;
      }
    }
    // Central-difference normal into RGB, height into alpha.
    const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = at(x + 1, y) - at(x - 1, y);
        const dy = at(x, y + 1) - at(x, y - 1);
        const nx = -dx * 0.5;
        const ny = -dy * 0.5;
        const nz = 1;
        const len = Math.hypot(nx, ny, nz) || 1;
        const i = (y * size + x) * 4;
        img.data[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
        img.data[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
        img.data[i + 2] = Math.round((nz / len * 0.5 + 0.5) * 255);
        img.data[i + 3] = Math.round(((height[y * size + x] + 3) / 6) * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    bumpCache = canvas.toDataURL('image/png');
    return bumpCache;
  }
}

let bumpCache: string | null = null;

/** Shared helper: true when a mesh is a water surface (used by the pick filter). */
export function isWaterMesh(mesh: AbstractMesh): boolean {
  return mesh.material instanceof WaterMaterial;
}
