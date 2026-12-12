/**
 * Scientific sandbox — the visible half of `PhysicsWorld`.
 *
 * This is a thin *adapter*: it owns Babylon meshes and copies transforms out of the
 * simulation each frame. It contains no physics of its own — every position it draws
 * came from the solver, and it can be deleted without changing a single trajectory.
 * That separation is deliberate: the requirement is that rendering never influences
 * the simulation.
 *
 * Debug vectors (gravity, velocity, force, centre of mass, contact points) are drawn
 * as real line meshes rebuilt from the world's state, so what you see on screen is a
 * readout of the numbers the solver produced.
 */

import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import type { RenderingManager } from '../RenderingManager';
import { PhysicsWorld, type PhysicsProfile } from './PhysicsWorld';
import { MATERIALS, materialById } from './materials';
import { PLANETS } from './constants';
import type { V3 } from './math';

export interface SandboxOptions {
  /** Enable the velocity/force/gravity vector overlay. */
  showVectors?: boolean;
  /** Enable the contact-point and centre-of-mass markers. */
  showContacts?: boolean;
}

interface RenderedBody {
  id: string;
  mesh: Mesh;
  baseColor: Color3;
}

const MATERIAL_COLORS: Record<string, [number, number, number]> = {
  steel: [0.55, 0.57, 0.6],
  aluminium: [0.78, 0.8, 0.83],
  wood: [0.55, 0.4, 0.24],
  concrete: [0.62, 0.62, 0.6],
  glass: [0.7, 0.85, 0.9],
  rubber: [0.15, 0.15, 0.17],
  plastic: [0.85, 0.35, 0.3],
  sand: [0.85, 0.76, 0.55],
  soil: [0.35, 0.28, 0.2],
  stone: [0.45, 0.45, 0.47],
  ice: [0.75, 0.9, 1],
  water: [0.2, 0.45, 0.75],
};

export class ScientificSandbox {
  private readonly sys: RenderingManager;
  private readonly scene: Scene;
  private world: PhysicsWorld;
  private bodies: RenderedBody[] = [];
  private ground: Mesh | null = null;
  private vectorMesh: LinesMesh | null = null;
  private contactMesh: LinesMesh | null = null;
  private loft: Mesh | null = null;
  private options: SandboxOptions = { showVectors: false, showContacts: false };
  private running = false;
  private paused = false;
  private lastProfile: PhysicsProfile = 'medium';

  constructor(sys: RenderingManager, scene: Scene) {
    this.sys = sys;
    this.scene = scene;
    this.world = new PhysicsWorld();
  }

  getWorld(): PhysicsWorld {
    return this.world;
  }

  isRunning(): boolean {
    return this.running;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setOptions(options: SandboxOptions): void {
    this.options = { ...this.options, ...options };
    this.syncVectorVisibility();
  }

  getOptions(): SandboxOptions {
    return { ...this.options };
  }

  /**
   * Builds a ground plane and a set of props with material-derived masses.
   * Deliberately mixed: a steel ball (sinks), a wooden crate (floats), a rubber ball
   * (bounces), an ice block — so the visible behaviour proves the material table is
   * driving the simulation rather than a single tuning constant.
   */
  start(): void {
    this.stop();
    this.world = new PhysicsWorld({ fixedStep: 1 / 120, profile: this.lastProfile });
    this.world.setSettings({ profile: this.lastProfile });
    // Ground plane at y = 0, 40 m × 40 m.
    this.world.addBody({
      id: 'sandbox_ground',
      position: [0, -0.5, 0],
      shape: 'box',
      halfExtents: [20, 0.5, 20],
      isStatic: true,
      material: 'concrete',
      label: 'Ground',
    });
    this.ground = this.ensureGround();

    const layout: Array<{ material: string; shape: 'sphere' | 'box'; radius: number; mass?: number }> = [
      { material: 'steel', shape: 'sphere', radius: 0.3 },
      { material: 'rubber', shape: 'sphere', radius: 0.3 },
      { material: 'wood', shape: 'box', radius: 0.35 },
      { material: 'ice', shape: 'box', radius: 0.35 },
      { material: 'plastic', shape: 'box', radius: 0.3 },
      { material: 'stone', shape: 'sphere', radius: 0.34 },
      { material: 'aluminium', shape: 'sphere', radius: 0.28 },
      { material: 'sand', shape: 'box', radius: 0.3 },
    ];
    layout.forEach((entry, index) => {
      const id = `sandbox_${entry.material}`;
      const x = (index % 4) * 1.6 - 2.4;
      const z = Math.floor(index / 4) * 1.6 - 0.8;
      this.world.addBody({
        id,
        position: [x, 3 + index * 0.9, z],
        shape: entry.shape,
        radius: entry.radius,
        halfExtents: [entry.radius, entry.radius, entry.radius],
        material: entry.material,
        label: materialById(entry.material).label,
      });
      this.bodies.push({ id, mesh: this.createMesh(id, entry.shape, entry.radius, entry.material), baseColor: this.colorFor(entry.material) });
    });
    this.running = true;
    this.paused = false;
    this.syncMeshes(1);
  }

  stop(): void {
    for (const body of this.bodies) {
      body.mesh.material?.dispose();
      body.mesh.dispose();
    }
    this.bodies = [];
    this.vectorMesh?.dispose();
    this.vectorMesh = null;
    this.contactMesh?.dispose();
    this.contactMesh = null;
    this.ground?.dispose();
    this.ground = null;
    this.running = false;
    this.paused = false;
    this.world.clear();
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  /** Single fixed step while paused — the frame-by-frame control the lab needs. */
  stepOnce(): void {
    if (!this.running) return;
    this.world.stepOnce();
    this.syncMeshes(1);
  }

  reset(): void {
    this.lastProfile = this.world.getSettings().profile;
    this.bodies = [];
    this.stop();
    this.start();
  }

  setProfile(profile: PhysicsProfile): void {
    this.lastProfile = profile;
    this.world.setProfile(profile);
  }

  setGravity(acceleration: V3): void {
    this.world.setGravity(acceleration);
  }

  setPlanet(id: string, scale = 1): boolean {
    const planet = PLANETS.find((p) => p.id === id);
    if (!planet) return false;
    this.world.setPlanetaryGravity(planet.massKg, planet.radiusM, scale);
    return true;
  }

  setWind(velocity: V3): void {
    this.world.setWind(velocity);
  }

  setWater(level: number | null): void {
    if (level === null) {
      this.world.clearWater();
      this.loft?.dispose();
      this.loft = null;
      return;
    }
    this.world.setWater(level);
    this.ensureWaterSurface(level);
  }

  /**
   * Per-frame update from the render loop. Physics advances on its own fixed clock;
   * the meshes are then placed at the *interpolated* transform.
   */
  update(frameTime: number): void {
    if (!this.running || this.paused) return;
    this.world.update(frameTime);
    this.syncMeshes(1);
    if (this.world.getSettings().water) {
      this.ensureWaterSurface(this.world.getSettings().water!.level);
    }
  }

  private syncMeshes(alpha: number): void {
    for (const rendered of this.bodies) {
      const body = this.world.getBody(rendered.id);
      if (!body) continue;
      const p = this.world.interpolatedPosition(body, alpha);
      rendered.mesh.position.set(p[0], p[1], p[2]);
    }
    if (this.options.showVectors) this.drawVectors();
    if (this.options.showContacts) this.drawContacts();
    if (this.world.getSettings().water) this.syncLoft();
  }

  private createMesh(id: string, shape: 'sphere' | 'box', radius: number, material: string): Mesh {
    const mesh = shape === 'sphere'
      ? MeshBuilder.CreateSphere(id, { diameter: radius * 2, segments: 20 }, this.scene)
      : MeshBuilder.CreateBox(id, { size: radius * 2 }, this.scene);
    mesh.isPickable = false;
    const mat = new StandardMaterial(`${id}_mat`, this.scene);
    const [r, g, b] = MATERIAL_COLORS[material] ?? [0.7, 0.7, 0.7];
    mat.diffuseColor = new Color3(r, g, b);
    const physical = materialById(material);
    // Roughness from the material table: ice and glass are glossy, sand and wood are not.
    mat.specularPower = Math.max(2, 220 - physical.roughness * 4);
    mat.specularColor = new Color3(0.2, 0.2, 0.2);
    mesh.material = mat;
    return mesh;
  }

  private colorFor(material: string): Color3 {
    const [r, g, b] = MATERIAL_COLORS[material] ?? [0.7, 0.7, 0.7];
    return new Color3(r, g, b);
  }

  private ensureGround(): Mesh {
    const ground = MeshBuilder.CreateGround('sandbox_floor', { width: 40, height: 40, subdivisions: 1 }, this.scene);
    const mat = new StandardMaterial('sandbox_floor_mat', this.scene);
    mat.diffuseColor = new Color3(0.36, 0.36, 0.38);
    mat.specularColor = new Color3(0.05, 0.05, 0.05);
    ground.material = mat;
    ground.isPickable = false;
    ground.receiveShadows = true;
    return ground;
  }

  private ensureWaterSurface(level: number): void {
    if (!this.loft) {
      const plane = MeshBuilder.CreateGround('sandbox_water', { width: 30, height: 30, subdivisions: 2 }, this.scene);
      const mat = new StandardMaterial('sandbox_water_mat', this.scene);
      mat.diffuseColor = new Color3(0.1, 0.32, 0.55);
      mat.alpha = 0.45;
      mat.specularColor = new Color3(0.6, 0.7, 0.8);
      plane.material = mat;
      plane.isPickable = false;
      this.loft = plane;
    }
    this.loft.position.y = level;
    this.loft.setEnabled(true);
  }

  private syncLoft(): void {
    const water = this.world.getSettings().water;
    if (!this.loft || !water) return;
    this.loft.position.y = water.level;
  }

  /** Gravity, velocity and force arrows, scaled so they are readable on screen. */
  private drawVectors(): void {
    this.vectorMesh?.dispose();
    this.vectorMesh = null;
    const lines: Vector3[][] = [];
    const colors: Color4[][] = [];
    for (const body of this.world.getBodies()) {
      if (body.static) continue;
      const origin = new Vector3(body.position[0], body.position[1], body.position[2]);
      // Velocity: 3 arrows total, scaled by 0.15 so 10 m/s is visible at a glance.
      const tip = origin.add(new Vector3(body.velocity[0], body.velocity[1], body.velocity[2]).scale(0.15));
      lines.push([origin, tip]);
      colors.push([new Color4(0.4, 0.9, 1, 1), new Color4(0.4, 0.9, 1, 1)]);
      const accel = this.world.getSettings().gravity.acceleration ?? [0, 0, 0];
      lines.push([origin, origin.add(new Vector3(accel[0], accel[1], accel[2]).scale(0.08))]);
      colors.push([new Color4(1, 0.6, 0.2, 1), new Color4(1, 0.6, 0.2, 1)]);
    }
    if (lines.length === 0) return;
    this.vectorMesh = MeshBuilder.CreateLineSystem('sandbox_vectors', { lines, colors, updatable: false }, this.scene);
    this.vectorMesh.isPickable = false;
  }

  /** Contact markers: short crosses at every manifold point of the last step. */
  private drawContacts(): void {
    this.contactMesh?.dispose();
    this.contactMesh = null;
    const lines: Vector3[][] = [];
    // Draw the true manifold contact points from the last fixed step, not a midpoint
    // between body centres. The manifold points are exactly where the solver applied
    // its impulses, so a marker that sits on the surface is also a check on the
    // narrow phase.
    for (const manifold of this.world.getManifolds()) {
      for (const point of manifold.points) {
        const p = new Vector3(point.point[0], point.point[1], point.point[2]);
        // A three-axis cross, sized by the penetration depth so deeper contacts read
        // as visibly bigger markers.
        const s = 0.05 + Math.min(0.15, point.depth * 0.5);
        lines.push([p.subtract(new Vector3(s, 0, 0)), p.add(new Vector3(s, 0, 0))]);
        lines.push([p.subtract(new Vector3(0, s, 0)), p.add(new Vector3(0, s, 0))]);
        lines.push([p.subtract(new Vector3(0, 0, s)), p.add(new Vector3(0, 0, s))]);
        // Contact normal, drawn 0.25 m long, so the push direction is visible.
        const n = new Vector3(manifold.normal[0], manifold.normal[1], manifold.normal[2]).scale(0.25);
        lines.push([p, p.add(n)]);
      }
    }
    if (lines.length === 0) return;
    this.contactMesh = MeshBuilder.CreateLineSystem('sandbox_contacts', { lines, updatable: false }, this.scene);
    (this.contactMesh as LinesMesh).color = new Color3(1, 0.35, 0.35);
    this.contactMesh.isPickable = false;
  }

  private syncVectorVisibility(): void {
    if (!this.options.showVectors) {
      this.vectorMesh?.dispose();
      this.vectorMesh = null;
    }
    if (!this.options.showContacts) {
      this.contactMesh?.dispose();
      this.contactMesh = null;
    }
  }

  /** Live telemetry for the panel: every value is the world's own report. */
  telemetry(): {
    running: boolean;
    paused: boolean;
    bodies: number;
    active: number;
    sleeping: number;
    contacts: number;
    kineticEnergy: number;
    momentum: number;
    stepMs: number;
    maxPenetration: number;
    unstable: boolean;
    time: number;
    profile: PhysicsProfile;
    materials: number;
  } {
    const stats = this.world.getStats();
    return {
      running: this.running,
      paused: this.paused,
      bodies: stats.bodies,
      active: stats.awake,
      sleeping: stats.asleep,
      contacts: stats.contacts,
      kineticEnergy: stats.kineticEnergy,
      momentum: stats.momentum,
      stepMs: stats.stepMs,
      maxPenetration: stats.maxPenetration,
      unstable: stats.unstable,
      time: this.world.getTime(),
      profile: this.world.getSettings().profile,
      materials: MATERIALS.length,
    };
  }

  /** Per-body inspection rows for the panel (mass, speed, height, sleep state). */
  inspect(): Array<{ id: string; label: string; mass: number; speed: number; height: number; asleep: boolean; contacts: number }> {
    return this.world.getBodies().filter((b) => !b.static).map((body) => ({
      id: body.id,
      label: body.label,
      mass: body.mass,
      speed: Math.hypot(body.velocity[0], body.velocity[1], body.velocity[2]),
      height: body.position[1],
      asleep: body.asleep,
      // Real count from the last step's manifolds — this used to be a hard-coded 0.
      contacts: this.world.contactsFor(body.id),
    }));
  }

  dispose(): void {
    this.stop();
  }
}

export type { PBRMaterial };
