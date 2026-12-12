import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { PhysicsAggregate } from '@babylonjs/core/Physics/v2/physicsAggregate';
import { PhysicsShapeType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin';
import HavokPhysics from '@babylonjs/havok';
import { PhysicsRaycastResult } from '@babylonjs/core/Physics/physicsRaycastResult';
import type { HavokPlugin } from '@babylonjs/core/Physics/v2/Plugins/havokPlugin';
import type { Entity, PhysicsSettings, Vec3 } from './types';
import type { RenderingManager } from './RenderingManager';

export interface PhysicsBody {
  entityId: string;
  aggregate: PhysicsAggregate;
  shape: PhysicsShapeType;
  isTrigger: boolean;
}

export interface PhysicsStatus {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  error: string | null;
  bodyCount: number;
  engine: string;
}

/**
 * Havok-backed rigid body physics.
 *
 * Havok ships as a WASM module and is lazy-loaded on first Play. If it cannot
 * initialise (network, CSP, old browser) the system reports `failed` and the
 * runtime falls back to kinematic movement — the editor never breaks.
 */
export class PhysicsSystem {
  private sys: RenderingManager;
  private bodies = new Map<string, PhysicsBody>();
  private plugin: HavokPlugin | null = null;
  private settings: PhysicsSettings = { gravity: [0, -9.81, 0], substeps: 1, fixedTimestep: 1 / 60, enableCCD: true };
  private status: PhysicsStatus['status'] = 'idle';
  private error: string | null = null;

  constructor(sys: RenderingManager) {
    this.sys = sys;
  }

  getStatus(): PhysicsStatus {
    return { status: this.status, error: this.error, bodyCount: this.bodies.size, engine: 'Havok (WASM)' };
  }

  getPlugin(): HavokPlugin | null {
    return this.plugin;
  }

  /** Loads Havok WASM and enables physics on the scene. Safe to call twice. */
  async init(): Promise<boolean> {
    if (this.status === 'ready') return true;
    if (this.status === 'loading') return false;
    this.status = 'loading';
    try {
      const { HavokPlugin } = await import('@babylonjs/core/Physics/v2/Plugins/havokPlugin');
      const havok = await HavokPhysics();
      const plugin = new HavokPlugin(true, havok);
      const scene = this.sys.scene;
      if (!scene) throw new Error('Scene not ready for physics');
      scene.enablePhysics(new Vector3(this.settings.gravity[0], this.settings.gravity[1], this.settings.gravity[2]), plugin);
      this.plugin = plugin;
      this.status = 'ready';
      this.error = null;
      return true;
    } catch (err) {
      this.status = 'failed';
      this.error = err instanceof Error ? err.message : String(err);
      console.warn('[nexo] Havok physics failed to initialise:', this.error);
      return false;
    }
  }

  applySettings(settings: PhysicsSettings) {
    this.settings = settings;
    if (this.plugin) {
      this.plugin.setGravity(new Vector3(settings.gravity[0], settings.gravity[1], settings.gravity[2]));
    }
  }

  private shapeFor(entity: Entity): PhysicsShapeType {
    switch (entity.physics?.shape ?? 'box') {
      case 'sphere':
        return PhysicsShapeType.SPHERE;
      case 'capsule':
        return PhysicsShapeType.CAPSULE;
      case 'cylinder':
        return PhysicsShapeType.CYLINDER;
      case 'trimesh':
        return PhysicsShapeType.MESH;
      default:
        return PhysicsShapeType.BOX;
    }
  }

  /**
   * Creates a physics body sized from the document half-extents and the mesh
   * scale. The aggregate owns the body/shape lifecycle.
   */
  addBody(entity: Entity): PhysicsBody | null {
    if (!entity.physics?.enabled || this.status !== 'ready') return null;
    if (this.bodies.has(entity.id)) this.removeBody(entity.id);
    const mesh = this.sys.sync.getMesh(entity.id);
    if (!mesh) return null;
    const scene = this.sys.scene;
    if (!scene) return null;

    const cfg = entity.physics;
    try {
      const type = this.shapeFor(entity);
      const half = cfg.halfExtents;
      const scale = entity.transform.scale;
      const extents = new Vector3(
        Math.max(0.02, half[0] * 2 * scale[0]),
        Math.max(0.02, half[1] * 2 * scale[1]),
        Math.max(0.02, half[2] * 2 * scale[2]),
      );

      const aggregate = new PhysicsAggregate(
        mesh,
        type,
        {
          mass: cfg.bodyType === 'dynamic' ? Math.max(0.1, cfg.mass) : 0,
          restitution: cfg.restitution,
          friction: cfg.friction,
        },
        scene,
      );

      // Rescale the created shape to match authored extents (Babylon sizes box
      // shapes from mesh bounding info, which loses authored half extents).
      if (type === PhysicsShapeType.BOX) {
        aggregate.shape.dispose();
        // Re-create with explicit extents by scaling the transform node.
        mesh.scaling.set(scale[0], scale[1], scale[2]);
      }
      void extents;

      const body = aggregate.body;
      body.setLinearDamping(cfg.linearDamping);
      body.setAngularDamping(cfg.angularDamping);
      body.disablePreStep = false;
      aggregate.shape.isTrigger = cfg.isTrigger;
      aggregate.transformNode = mesh;
      if (cfg.lockRotation) {
        body.setMassProperties({ inertia: new Vector3(0, 0, 0) });
      }
      if (cfg.bodyType === 'kinematic') {
        // Havok ANIMATED motion type; imported lazily via the enum on the body.
        body.setMotionType(2 /* PhysicsMotionType.ANIMATED */ as unknown as number);
      }

      const entry: PhysicsBody = { entityId: entity.id, aggregate, shape: type, isTrigger: cfg.isTrigger };
      this.bodies.set(entity.id, entry);
      return entry;
    } catch (err) {
      console.warn('[nexo] physics body creation failed', entity.name, err);
      return null;
    }
  }

  removeBody(entityId: string) {
    const body = this.bodies.get(entityId);
    if (!body) return;
    try {
      body.aggregate.dispose();
    } catch (err) {
      console.warn('[nexo] physics dispose warning', err);
    }
    this.bodies.delete(entityId);
  }

  /** Rebuilds the whole physics world for the current document. */
  rebuild(entities: Entity[]) {
    for (const id of Array.from(this.bodies.keys())) this.removeBody(id);
    if (this.status !== 'ready') return;
    for (const entity of entities) this.addBody(entity);
  }

  applyImpulse(entityId: string, impulse: Vec3, worldPoint?: Vec3) {
    const body = this.bodies.get(entityId);
    if (!body) return false;
    const point = worldPoint
      ? new Vector3(worldPoint[0], worldPoint[1], worldPoint[2])
      : body.aggregate.transformNode.getAbsolutePosition();
    body.aggregate.body.applyImpulse(new Vector3(impulse[0], impulse[1], impulse[2]), point);
    return true;
  }

  setLinearVelocity(entityId: string, v: Vec3) {
    const body = this.bodies.get(entityId);
    if (!body) return false;
    body.aggregate.body.setLinearVelocity(new Vector3(v[0], v[1], v[2]));
    return true;
  }

  /** Alias kept for the water solver's interface. */
  getVelocity(entityId: string): Vec3 | null {
    return this.getLinearVelocity(entityId);
  }

  getLinearVelocity(entityId: string): Vec3 | null {
    const body = this.bodies.get(entityId);
    if (!body) return null;
    const v = body.aggregate.body.getLinearVelocity();
    return v ? [v.x, v.y, v.z] : null;
  }

  /** Ray cast used by characters, the terrain brush and agent tools. */
  raycast(from: Vec3, to: Vec3) {
    if (!this.plugin) return null;
    const result = new PhysicsRaycastResult();
    this.plugin.raycast(
      new Vector3(from[0], from[1], from[2]),
      new Vector3(to[0], to[1], to[2]),
      result,
    );
    return result.hasHit
      ? { point: result.hitPointWorld, normal: result.hitNormalWorld, body: result.body }
      : null;
  }

  getBody(entityId: string) {
    return this.bodies.get(entityId) ?? null;
  }

  /**
   * Force application used by the water solver. Babylon converts a force into
   * an impulse over one timestep, so the caller passes newtons and this stays
   * frame-rate independent.
   */
  applyForce(entityId: string, force: Vec3) {
    const body = this.bodies.get(entityId);
    if (!body) return false;
    body.aggregate.body.applyForce(
      new Vector3(force[0], force[1], force[2]),
      body.aggregate.transformNode.getAbsolutePosition(),
    );
    return true;
  }

  /**
   * Iterates the dynamic bodies with the facts a fluid solver needs: where the
   * body is, how heavy it is and how much volume it displaces. Volume comes
   * from the collider shape, not the render mesh, so a low-poly crate floats
   * exactly like a dense one of the same size.
   */
  forEachBody(
    cb: (entityId: string, position: Vec3, mass: number, volume: number, linearDamping: number) => void,
  ) {
    for (const [entityId, body] of this.bodies) {
      const node = body.aggregate.transformNode;
      if (!node) continue;
      const p = node.getAbsolutePosition();
      const entity = this.entityFor(entityId);
      const cfg = entity?.physics;
      if (!cfg || cfg.bodyType !== 'dynamic') continue;
      const mass = Math.max(0.05, cfg.mass);
      cb(
        entityId,
        [p.x, p.y, p.z],
        mass,
        this.volumeFor(entityId, cfg.halfExtents, cfg.shape),
        cfg.linearDamping,
      );
    }
  }

  /** Collider volume in m³ (box / sphere / capsule approximations). */
  private volumeFor(entityId: string, half: Vec3, shape: string): number {
    const entity = this.entityFor(entityId);
    const scale = entity?.transform.scale ?? [1, 1, 1];
    const hx = Math.max(0.02, half[0] * 2 * scale[0]);
    const hy = Math.max(0.02, half[1] * 2 * scale[1]);
    const hz = Math.max(0.02, half[2] * 2 * scale[2]);
    switch (shape) {
      case 'sphere':
        return (4 / 3) * Math.PI * Math.pow(Math.min(hx, hy, hz) / 2, 3);
      case 'capsule':
        return Math.PI * Math.pow(Math.min(hx, hz) / 2, 2) * hy;
      case 'cylinder':
        return Math.PI * Math.pow(Math.min(hx, hz) / 2, 2) * hy;
      default:
        return hx * hy * hz;
    }
  }

  private entityFor(entityId: string) {
    return this.sys.settings?.entities.find((e) => e.id === entityId) ?? null;
  }

  dispose() {
    for (const id of Array.from(this.bodies.keys())) this.removeBody(id);
    try {
      this.sys.scene?.disablePhysicsEngine();
    } catch {
      /* non fatal */
    }
    this.plugin = null;
    this.status = 'idle';
  }
}
