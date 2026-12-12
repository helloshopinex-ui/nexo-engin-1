import { describe, expect, it } from 'vitest';
import { PhysicsWorld } from '../engine/physics/PhysicsWorld';
import { createBody, inertiaForShape, stepPhysics, DEFAULT_SOLVER } from '../engine/physics/solver';
import { broadPhase, narrowPhase, capsuleBox, type BodyState } from '../engine/physics/collision';
import type { V3 } from '../engine/physics/math';

/**
 * Ground contact must work in every shape combination. The bug these cover was real:
 * `narrowPhase` only implemented sphere-first dispatch, so sphere-vs-* and box-vs-*
 * fell through to a bounding-sphere test. With a 40 m × 1 m floor that bounding
 * sphere has a 28 m radius, so objects were pushed out sideways and appeared to fall
 * straight through the ground. These tests pin each combination.
 */

function toState(body: ReturnType<typeof createBody>): BodyState {
  return {
    id: body.id,
    position: body.position,
    orientation: body.orientation,
    velocity: body.velocity,
    angularVelocity: body.angularVelocity,
    mass: body.mass,
    inverseMass: body.inverseMass,
    collider: body.collider,
    layer: body.layer,
    mask: body.mask,
    isTrigger: body.isTrigger,
  };
}

function restHeight(
  shape: 'sphere' | 'box' | 'capsule',
  size: { radius: number; halfExtents: V3 },
  material = 'wood',
  seconds = 6,
): number {
  const world = new PhysicsWorld({ fixedStep: 1 / 240 });
  world.addBody({
    id: 'floor', position: [0, -0.5, 0], shape: 'box', halfExtents: [20, 0.5, 20],
    isStatic: true, material: 'concrete',
  });
  world.addBody({
    id: 'prop', position: [0, 3, 0], shape,
    radius: size.radius, halfExtents: size.halfExtents, height: size.halfExtents[1] * 2,
    material,
  });
  for (let t = 0; t < seconds; t += 1 / 60) world.update(1 / 60);
  return world.getBody('prop')!.position[1];
}

describe('narrow phase dispatch — every shape pair', () => {
  it('sphere vs box produces a real face contact, not a bounding-sphere guess', () => {
    const floor = createBody({
      id: 'floor', position: [0, -0.5, 0], mass: 1e6, inertia: [1, 1, 1],
      collider: { kind: 'box', radius: 0.5, halfExtents: [20, 0.5, 20] }, static: true,
    });
    const ball = createBody({
      id: 'ball', position: [3, 4, 0], mass: 1, inertia: inertiaForShape('sphere', 1, { radius: 0.3 }),
      collider: { kind: 'sphere', radius: 0.3, halfExtents: [0.3, 0.3, 0.3] },
    });
    // The floor's surface is at y = 0; a ball 4 m up must NOT be touching it.
    // With the bounding-sphere fallback this returned a contact 28 m away.
    expect(narrowPhase(toState(floor), toState(ball))).toBeNull();

    ball.position = [3, 0.2, 0];
    const touching = narrowPhase(toState(floor), toState(ball));
    expect(touching).not.toBeNull();
    // Normal must point from the floor toward the ball (+Y), not sideways.
    expect(touching!.normal[1]).toBeGreaterThan(0.9);
    expect(Math.abs(touching!.normal[0])).toBeLessThan(0.1);
  });

  it('box vs box uses the SAT result, not a sphere approximation', () => {
    const floor = createBody({
      id: 'floor', position: [0, -0.5, 0], mass: 1e6, inertia: [1, 1, 1],
      collider: { kind: 'box', radius: 0.5, halfExtents: [20, 0.5, 20] }, static: true,
    });
    const crate = createBody({
      id: 'crate', position: [5, 4, 5], mass: 100, inertia: inertiaForShape('box', 100, { halfExtents: [0.4, 0.4, 0.4] }),
      collider: { kind: 'box', radius: 0.4, halfExtents: [0.4, 0.4, 0.4] },
    });
    expect(narrowPhase(toState(floor), toState(crate))).toBeNull();
    crate.position = [5, 0.3, 5];
    const hit = narrowPhase(toState(floor), toState(crate))!;
    expect(hit).not.toBeNull();
    expect(hit.normal[1]).toBeGreaterThan(0.9);
    expect(hit.points[0].depth).toBeCloseTo(0.1, 2);
  });

  it('capsule vs box is handled exactly', () => {
    // A capsule standing on the floor: its bottom cap touches at y = 0.
    // Normal points from A (capsule) into B (box) — i.e. downward toward the floor.
    const hit = capsuleBox([0, 1.0, 0], 0.3, 1.0, [0, -0.5, 0], [20, 0.5, 20]);
    expect(hit).not.toBeNull();
    expect(hit!.normal[1]).toBeLessThan(-0.9);
    expect(hit!.depth).toBeGreaterThan(0);
    // Well above the floor there is no contact.
    expect(capsuleBox([0, 3.0, 0], 0.3, 1.0, [0, -0.5, 0], [20, 0.5, 20])).toBeNull();
  });

  it('a capsule falls to the right resting height on a floor', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240 });
    world.addBody({ id: 'floor', position: [0, -0.5, 0], shape: 'box', halfExtents: [20, 0.5, 20], isStatic: true });
    world.addBody({
      id: 'cap', position: [0, 3, 0], shape: 'capsule', radius: 0.3, halfExtents: [0.3, 1, 0.3], height: 2,
      material: 'plastic',
    });
    for (let t = 0; t < 5; t += 1 / 60) world.update(1 / 60);
    // A capsule of half-height 1 and radius 0.3 standing upright rests at y = 1.3.
    const y = world.getBody('cap')!.position[1];
    expect(y).toBeGreaterThan(0.9);
    expect(y).toBeLessThan(1.8);
  });
});

describe('sandbox props settle on the ground', () => {
  it('a sphere rests at radius height', () => {
    const y = restHeight('sphere', { radius: 0.3, halfExtents: [0.3, 0.3, 0.3] });
    expect(y).toBeGreaterThan(0.2);
    expect(y).toBeLessThan(0.5);
  });

  it('a box rests at half-extent height', () => {
    const y = restHeight('box', { radius: 0.35, halfExtents: [0.35, 0.35, 0.35] });
    expect(y).toBeGreaterThan(0.2);
    expect(y).toBeLessThan(0.6);
  });

  it('rubber bounces higher than concrete on the same drop', () => {
    const drop = (material: string): number => {
      const world = new PhysicsWorld({ fixedStep: 1 / 480 });
      world.addBody({ id: 'floor', position: [0, -0.5, 0], shape: 'box', halfExtents: [20, 0.5, 20], isStatic: true, material: 'concrete' });
      world.addBody({ id: 'ball', position: [0, 2, 0], shape: 'sphere', radius: 0.3, material });
      let apex = 0;
      // Track the highest point reached after the first bounce.
      let touched = false;
      for (let t = 0; t < 3; t += 1 / 120) {
        world.update(1 / 120);
        const y = world.getBody('ball')!.position[1];
        if (y < 0.45) touched = true;
        if (touched) apex = Math.max(apex, y);
      }
      return apex;
    };
    expect(drop('rubber')).toBeGreaterThan(drop('concrete'));
  });

  it('the whole sandbox prop set stays above the floor', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'floor', position: [0, -0.5, 0], shape: 'box', halfExtents: [20, 0.5, 20], isStatic: true, material: 'concrete' });
    const materials = ['steel', 'rubber', 'wood', 'ice', 'plastic', 'stone', 'aluminium', 'sand'];
    materials.forEach((material, index) => {
      world.addBody({
        id: material,
        position: [(index % 4) * 1.6 - 2.4, 3 + index * 0.9, Math.floor(index / 4) * 1.6 - 0.8],
        shape: index % 2 === 0 ? 'sphere' : 'box',
        radius: 0.3,
        halfExtents: [0.3, 0.3, 0.3],
        material,
      });
    });
    for (let t = 0; t < 8; t += 1 / 60) world.update(1 / 60);
    for (const body of world.getBodies()) {
      if (body.static) continue;
      // Nothing may be below the floor surface (y = 0) by more than the slop.
      expect(body.position[1]).toBeGreaterThan(-0.05);
      expect(body.position[1]).toBeLessThan(6);
    }
    void stepPhysics;
    void broadPhase;
    void DEFAULT_SOLVER;
  });
});
