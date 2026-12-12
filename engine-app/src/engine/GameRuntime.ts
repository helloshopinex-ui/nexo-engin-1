import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { UniversalCamera } from '@babylonjs/core/Cameras/universalCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Ray } from '@babylonjs/core/Culling/ray';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { Scene } from '@babylonjs/core/scene';
import type { RenderingManager } from './RenderingManager';
import type { Entity, Vec3 } from './types';

/**
 * Play-mode runtime.
 *
 * Three controller modes are implemented for real:
 *   - firstPerson : WASD + mouse look, gravity + jump through Babylon collisions
 *   - thirdPerson : orbiting chase camera with WASD locomotion
 *   - orbit       : free orbit around the player
 *
 * When Havok physics is available the character body is driven by the physics
 * aggregate; otherwise a kinematic fallback (moveWithCollisions) is used so the
 * game is still playable in browsers without WASM.
 */
export class GameRuntime {
  private sys: RenderingManager;
  private editorCamera: ArcRotateCamera | null = null;
  private playCamera: UniversalCamera | null = null;
  private thirdPersonCamera: ArcRotateCamera | null = null;
  private keys = new Set<string>();
  private playerId: string | null = null;
  private mode: 'firstPerson' | 'thirdPerson' | 'orbit' | 'none' = 'thirdPerson';
  private yaw = 0;
  private pitch = 0;
  private velocityY = 0;
  private grounded = true;
  private running = false;
  private gravity = -19.6;
  private el: HTMLCanvasElement;
  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundMouse: (e: MouseEvent) => void;
  private pointerLocked = false;
  private elapsed = 0;
  private scriptErrors: string[] = [];

  constructor(sys: RenderingManager, el: HTMLCanvasElement) {
    this.sys = sys;
    this.el = el;
    this.boundKeyDown = (e) => this.onKeyDown(e);
    this.boundKeyUp = (e) => this.onKeyUp(e);
    this.boundMouse = (e) => this.onMouseMove(e);
  }

  getScriptErrors(): string[] {
    return this.scriptErrors;
  }

  getMode() {
    return this.mode;
  }

  isRunning() {
    return this.running;
  }

  /** Camera the gameplay view renders through (null when not playing). */
  activeCamera() {
    return this.playCamera ?? this.thirdPersonCamera;
  }

  /** Chooses which entity is the player (character component wins). */
  resolvePlayer(entities: Entity[]): Entity | null {
    const character = entities.find((e) => e.physics?.character?.controller && e.physics.character.controller !== 'none');
    if (character) return character;
    const cam = entities.find((e) => e.mesh.primitive === 'camera');
    return cam ?? null;
  }

/** World position of the player's rendered node (falls back to the document). */
  private focusPoint(player: Entity | null, fallback: Vector3): Vector3 {
    if (!player) return fallback;
    const mesh = this.sys.scene?.meshes.find(
      (m) =>
        !m.name.startsWith('__nexo') &&
        (m.metadata as { nexoEntityId?: string } | null)?.nexoEntityId === player.id,
    );
    if (mesh) {
      const abs = mesh.getAbsolutePosition();
      return new Vector3(abs.x, abs.y, abs.z);
    }
    const [x, y, z] = player.transform.position;
    return new Vector3(x, y, z);
  }

  start(entities: Entity[], modeOverride?: 'firstPerson' | 'thirdPerson' | 'orbit') {
    const sys = this.sys;
    const scene = sys.scene;
    if (!scene) return;
    const player = this.resolvePlayer(entities);
    this.playerId = player?.id ?? null;
    this.mode = modeOverride ?? player?.physics?.character?.controller ?? 'thirdPerson';
    if (this.mode === 'none') this.mode = 'thirdPerson';

    this.editorCamera = sys.camera;
    this.running = true;
    this.elapsed = 0;
    this.scriptErrors = [];

    const startPos = player
      ? new Vector3(player.transform.position[0], player.transform.position[1], player.transform.position[2])
      : new Vector3(0, 2, 0);

    // Frame the game view on something that is actually visible.
    //
    // A scene may designate a "player" (character controller, or a camera
    // entity). If that entity has no rendered mesh — as with the starter scene,
    // where the player is the authored camera — there is nothing to chase, so
    // play mode opens from the editor's own viewpoint instead of inventing an
    // arbitrary offset that can end up inside the set or facing the void.
    const playerMesh = player
      ? scene.meshes.find(
          (m) =>
            !m.name.startsWith('__nexo') &&
            (m.metadata as { nexoEntityId?: string } | null)?.nexoEntityId === player.id,
        )
      : undefined;
    const eye = player?.physics?.character?.eyeHeight ?? 1.65;
    const authored = this.focusPoint(player, startPos);
    const editor = this.editorCamera;
    const lookTarget = playerMesh
      ? authored.add(new Vector3(0, eye * 0.8, 0))
      : editor && editor.target ? editor.target.clone() : new Vector3(0, 1.2, 0);
    const playerRadius = playerMesh?.getBoundingInfo().boundingSphere.radiusWorld ?? 1;

    if (this.mode === 'firstPerson' && playerMesh) {
      const cam = new UniversalCamera('__nexo_playcam', authored.add(new Vector3(0, eye, 0)), scene);
      cam.minZ = 0.05;
      cam.maxZ = 4000;
      cam.speed = 0.4;
      cam.inertia = 0.6;
      cam.fov = 1.1;
      cam.attachControl(this.el, true);
      cam.inputs.clear();
      cam.setTarget(lookTarget);
      scene.activeCamera = cam;
      this.playCamera = cam;
      this.thirdPersonCamera = null;
    } else {
      const distance = playerMesh
        ? Math.max(4.5, Math.min(14, playerRadius * 6))
        : Math.max(6, Math.min(18, (editor?.radius ?? 12) * 0.9));
      const orbit = new ArcRotateCamera(
        this.mode === 'orbit' || !playerMesh ? '__nexo_orbit' : '__nexo_tp',
        editor?.alpha ?? -Math.PI / 2,
        Math.max(0.35, Math.min(1.35, editor?.beta ?? Math.PI / 3.1)),
        distance,
        lookTarget,
        scene,
      );
      orbit.attachControl(this.el, true);
      orbit.lowerRadiusLimit = 1.4;
      orbit.upperRadiusLimit = 40;
      orbit.wheelDeltaPercentage = 0.02;
      orbit.minZ = 0.1;
      orbit.maxZ = 5000;
      orbit.fov = 0.95;
      scene.activeCamera = orbit;
      this.thirdPersonCamera = orbit;
      this.playCamera = null;
    }

    sys.physics.applySettings(sys.settings.physics);
    sys.physics.rebuild(entities);

    // A chase camera should look at the player, never *through* the set: pull it
    // toward the player if a wall/backdrop sits between the two, and lift it
    // slightly so it still frames the ground under the character.
    const chase = playerMesh ? this.thirdPersonCamera : null;
    if (chase) {
      const dir = lookTarget.subtract(chase.position).normalize();
      const hit = scene.pickWithRay(
        new Ray(chase.position, dir, Math.max(0.5, chase.radius)),
        (m) => m.isEnabled() && !m.name.startsWith('__nexo') && m !== playerMesh && m.isPickable,
      );
      if (hit?.hit && hit.distance > 0.4) {
        chase.radius = Math.max(1.6, hit.distance - 0.35);
      }
      chase.setTarget(lookTarget);
    }
    this.attachEvents();
    void sys.audio.start();
    this.runScripts(entities, 'start');
    sys.scene?.getEngine().getRenderingCanvas()?.focus();
  }

  private attachEvents() {
    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    document.addEventListener('mousemove', this.boundMouse);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  private detachEvents() {
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    document.removeEventListener('mousemove', this.boundMouse);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
  }

  private onPointerLockChange = () => {
    this.pointerLocked = document.pointerLockElement === this.el;
  };

  requestPointerLock() {
    if (!this.pointerLocked) {
      try {
        this.el.requestPointerLock();
      } catch {
        /* denied */
      }
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
    this.keys.add(e.code);
    if (e.code === 'Space') e.preventDefault();
    if (e.code === 'Escape') this.exitPointerLock();
    this.runScripts(this.sys.settings.entities, 'keydown', e.code);
  }

  private onKeyUp(e: KeyboardEvent) {
    this.keys.delete(e.code);
  }

  private onMouseMove(e: MouseEvent) {
    if (!this.running || this.mode !== 'firstPerson') return;
    if (!this.pointerLocked) return;
    this.yaw += e.movementX * 0.0022;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + e.movementY * 0.0022));
    const cam = this.playCamera;
    if (cam) cam.rotation.set(this.pitch, this.yaw, 0);
  }

  exitPointerLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Per-frame update driven by RenderingManager's render loop. */
  update(dt: number) {
    if (!this.running) return;
    const sys = this.sys;
    this.elapsed += dt;

    const player = sys.settings.entities.find((e) => e.id === this.playerId);
    if (player && this.mode !== 'orbit') this.movePlayer(player, dt);
    if (player && this.mode === 'thirdPerson' && this.thirdPersonCamera) {
      this.thirdPersonCamera.target.copyFrom(new Vector3(
        player.transform.position[0],
        player.transform.position[1] + 1.1,
        player.transform.position[2],
      ));
    }
    if (player && this.mode === 'firstPerson' && this.playCamera) {
      const cam = this.playCamera;
      cam.position.set(
        player.transform.position[0],
        player.transform.position[1] + (player.physics?.character?.eyeHeight ?? 1.6),
        player.transform.position[2],
      );
    }

    this.runScripts(sys.settings.entities, 'update');
    sys.postfx.tickWeather(dt);
  }

  private movePlayer(player: Entity, dt: number) {
    const cfg = player.physics?.character;
    const speed = (cfg?.speed ?? 6) * (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? cfg?.sprintMultiplier ?? 1.8 : 1);
    const cam = this.playCamera ?? this.thirdPersonCamera;
    const forward = new Vector3(cam ? Math.sin(this.mode === 'orbit' ? this.thirdPersonCamera?.alpha ?? 0 : this.yaw) : 0, 0, cam ? Math.cos(this.mode === 'orbit' ? this.thirdPersonCamera?.alpha ?? 0 : this.yaw) : 1).normalize();
    const right = new Vector3(forward.z, 0, -forward.x);

    const move = new Vector3(0, 0, 0);
    if (this.keys.has('KeyW')) move.addInPlace(forward);
    if (this.keys.has('KeyS')) move.addInPlace(forward.scale(-1));
    if (this.keys.has('KeyA')) move.subtractInPlace(right);
    if (this.keys.has('KeyD')) move.addInPlace(right);
    if (move.lengthSquared() > 0) move.normalize().scaleInPlace(speed * dt);

    // Vertical: gravity + jump, resolved by the physics body when available.
    this.velocityY += this.gravity * dt;
    if (this.keys.has('Space') && this.grounded) {
      this.velocityY = cfg?.jumpVelocity ?? 7.5;
      this.grounded = false;
    }

    const body = this.playerId ? this.sys.physics.getBody(this.playerId) : null;
    if (body) {
      body.aggregate.body.setLinearVelocity(
        new Vector3(move.x / Math.max(dt, 1e-4), this.velocityY, move.z / Math.max(dt, 1e-4)),
      );
      const t = player.transform;
      t.position = [body.aggregate.transformNode.position.x, body.aggregate.transformNode.position.y, body.aggregate.transformNode.position.z];
      if (body.aggregate.transformNode.position.y <= 0.9 && Math.abs(this.velocityY) < 0.5) {
        this.grounded = true;
        this.velocityY = 0;
      }
    } else {
      // Kinematic fallback — uses the mesh mover with collision response.
      const mesh = this.sys.sync.getMesh(player.id);
      if (mesh) {
        mesh.moveWithCollisions(move.add(new Vector3(0, this.velocityY * dt, 0)));
        const y = mesh.position.y;
        this.grounded = y <= 0.02;
        if (this.grounded) this.velocityY = 0;
        player.transform.position = [mesh.position.x, Math.max(0, y), mesh.position.z];
      }
      if (this.mode === 'firstPerson' && this.playCamera) {
        // Player transform already updated above.
      }
    }

    if (this.mode === 'orbit' && this.thirdPersonCamera) {
      this.thirdPersonCamera.target.set(
        player.transform.position[0],
        player.transform.position[1] + 1,
        player.transform.position[2] + 2,
      );
    }
  }

  /** Executes user TypeScript scripts compiled into an async function sandbox. */
  private scriptCache = new Map<string, Function>();
  private runScripts(entities: Entity[], event: 'start' | 'update' | 'keydown', keyArg?: string) {
    for (const entity of entities) {
      for (const script of entity.scripts) {
        if (!script.enabled || !script.events.includes(event as never)) continue;
        const fn = this.compile(script.source, script.id);
        if (!fn) continue;
        const api = this.makeApi(entity, script.parameters);
        try {
          fn(
            api,
            {
              event,
              key: keyArg,
              dt: this.dt,
              time: this.elapsed,
              entity: { id: entity.id, name: entity.name },
            },
          );
        } catch (err) {
          const msg = `${entity.name} · ${script.name}: ${err instanceof Error ? err.message : String(err)}`;
          this.scriptErrors.push(msg);
          this.sys.log('error', 'script', msg);
          if (this.scriptErrors.length > 50) this.scriptErrors.shift();
        }
      }
    }
  }

  private dt = 0;

  setDt(dt: number) {
    this.dt = dt;
  }

  private compile(source: string, id: string): Function | null {
    const cached = this.scriptCache.get(id + ':' + source.length);
    if (cached) return cached;
    try {
      // The sandbox only receives the `api` and `ctx` arguments; no globals.
      const fn = new Function('api', 'ctx', `"use strict";\n${source}`);
      this.scriptCache.set(id + ':' + source.length, fn);
      return fn;
    } catch (err) {
      this.sys.log('error', 'script', `Compile error: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private makeApi(entity: Entity, params: Record<string, number | string | boolean>) {
    const sys = this.sys;
    return {
      params,
      keys: this.keys,
      isKeyDown: (code: string) => this.keys.has(code),
      getTransform: () => ({
        position: [...entity.transform.position] as Vec3,
        rotation: [...entity.transform.rotation] as Vec3,
        scale: [...entity.transform.scale] as Vec3,
      }),
      setPosition: (x: number, y: number, z: number) => {
        entity.transform.position = [x, y, z];
        const handle = sys.sync.getHandle(entity.id);
        if (handle) handle.node.position.set(x, y, z);
      },
      rotate: (x: number, y: number, z: number) => {
        entity.transform.rotation = [x, y, z];
        sys.sync.getHandle(entity.id)?.node.rotation.set(x, y, z);
      },
      impulse: (x: number, y: number, z: number) => sys.physics.applyImpulse(entity.id, [x, y, z]),
      log: (...args: unknown[]) => sys.log('log', 'script', args.map((a) => String(a)).join(' ')),
      time: this.elapsed,
      findEntity: (name: string) => sys.settings.entities.find((e) => e.name === name) ?? null,
    };
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.exitPointerLock();
    this.detachEvents();
    const scene: Scene | null = this.sys.scene;
    try {
      this.playCamera?.dispose();
      this.thirdPersonCamera?.dispose();
    } catch {
      /* non fatal */
    }
    this.playCamera = null;
    this.thirdPersonCamera = null;
    if (scene) scene.activeCamera = this.editorCamera;
    this.editorCamera?.attachControl(this.el, true);
    this.sys.physics.dispose();
    // Restore authored transforms (physics moved them during play).
    this.sys.sync.sync(this.sys.settings);
    this.grounded = true;
    this.velocityY = 0;
  }

  pause() {
    if (!this.running) return;
    this.running = false;
    this.detachEvents();
  }

  resume() {
    if (this.running) return;
    this.running = true;
    this.attachEvents();
  }

  dispose() {
    this.stop();
    this.detachEvents();
    void (null as unknown as AbstractEngine);
  }
}
