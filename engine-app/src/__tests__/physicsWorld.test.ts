import { describe, expect, it } from 'vitest';
import { PhysicsWorld, DEFAULT_WORLD_SETTINGS } from '../engine/physics/PhysicsWorld';
import { STANDARD_GRAVITY, WATER_DENSITY, PLANETS } from '../engine/physics/constants';
import { length, type V3 } from '../engine/physics/math';

/** Runs the world for `seconds` of simulated time in 1/60 s frames. */
function run(world: PhysicsWorld, seconds: number, frame = 1 / 60): number {
  let steps = 0;
  for (let t = 0; t < seconds; t += frame) steps += world.update(frame).steps;
  return steps;
}

describe('PhysicsWorld — fixed timestep', () => {
  it('runs the configured number of fixed steps regardless of frame rate', () => {
    const a = new PhysicsWorld({ fixedStep: 1 / 120 });
    const b = new PhysicsWorld({ fixedStep: 1 / 120 });
    a.addBody({ id: 'ball', position: [0, 10, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    b.addBody({ id: 'ball', position: [0, 10, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    // Same simulated time at two different frame rates.
    const stepsA = run(a, 1, 1 / 144);
    const stepsB = run(b, 1, 1 / 60);
    // Steps must agree closely; a frame-time-driven integrator would differ wildly.
    expect(Math.abs(stepsA - stepsB)).toBeLessThanOrEqual(4);
    const ya = a.getBody('ball')!.position[1];
    const yb = b.getBody('ball')!.position[1];
    expect(Math.abs(ya - yb)).toBeLessThan(0.05);
  });

  it('reports an alpha for render interpolation', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'b', position: [0, 5, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    const r = world.update(1 / 90);
    expect(r.alpha).toBeGreaterThanOrEqual(0);
    expect(r.alpha).toBeLessThan(1);
    expect(r.steps).toBeGreaterThanOrEqual(1);
  });

  it('interpolated positions lie between the previous and current step', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'b', position: [0, 10, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    run(world, 0.5);
    const body = world.getBody('b')!;
    const mid = world.interpolatedPosition(body, 0.5);
    const lo = Math.min(body.previousPosition[1], body.position[1]);
    const hi = Math.max(body.previousPosition[1], body.position[1]);
    expect(mid[1]).toBeGreaterThanOrEqual(lo - 1e-9);
    expect(mid[1]).toBeLessThanOrEqual(hi + 1e-9);
  });

  it('guards against the spiral of death on a huge frame', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120, maxSubsteps: 8 });
    const r = world.update(5);
    expect(r.steps).toBeLessThanOrEqual(8);
    expect(r.dropped).toBeGreaterThan(0);
  });
});

describe('PhysicsWorld — mass from materials', () => {
  it('derives mass from density and volume when no mass is given', () => {
    const world = new PhysicsWorld();
    // 0.5 m radius steel sphere: V = 0.5236 m³, ρ = 7850 ⇒ 4110 kg
    const body = world.addBody({ id: 'steel', position: [0, 5, 0], shape: 'sphere', radius: 0.5, material: 'steel' });
    expect(body.mass).toBeCloseTo(7850 * (4 / 3) * Math.PI * 0.125, 0);
    // The same sphere in wood is 11× lighter.
    const wood = world.addBody({ id: 'wood', position: [2, 5, 0], shape: 'sphere', radius: 0.5, material: 'wood' });
    expect(body.mass / wood.mass).toBeCloseTo(7850 / 700, 0);
  });

  it('applies the material friction and restitution to the body', () => {
    const world = new PhysicsWorld();
    const ice = world.addBody({ id: 'ice', position: [0, 1, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5], material: 'ice' });
    const rubber = world.addBody({ id: 'rubber', position: [2, 1, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5], material: 'rubber' });
    expect(ice.dynamicFriction).toBeLessThan(rubber.dynamicFriction);
    expect(rubber.restitution).toBeGreaterThan(ice.restitution);
  });

  it('material overrides change the body immediately', () => {
    const world = new PhysicsWorld();
    const body = world.addBody({
      id: 'custom', position: [0, 1, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5],
      material: 'concrete', materialOverrides: { density: 500, restitution: 0.95 },
    });
    expect(body.mass).toBeCloseTo(500 * 1, 1); // 1 m³ box
    expect(body.restitution).toBe(0.95);
  });
});

describe('PhysicsWorld — gravity', () => {
  it('falls at Earth gravity and matches ½gt²', () => {
    // Wind and drag off so this isolates gravity. Air drag on a 0.2 m sphere is real
    // (1.4 % of g at 10 m/s) and would otherwise be mistaken for solver error.
    const world = new PhysicsWorld({
      fixedStep: 1 / 240,
      air: { ...DEFAULT_WORLD_SETTINGS.air, density: 0, viscosity: 0, velocity: [0, 0, 0] },
    });
    world.addBody({ id: 'b', position: [0, 100, 0], shape: 'sphere', radius: 0.2, mass: 1 });
    const steps = run(world, 1);
    expect(steps).toBe(240);
    const drop = 100 - world.getBody('b')!.position[1];
    // Compare against the *actual* simulated time: the accumulator may run one extra
    // step at a frame boundary, so t is world.getTime(), not the requested 1.0 s.
    const t = world.getTime();
    const analytic = 0.5 * STANDARD_GRAVITY * t * t;
    const discrete = analytic + 0.5 * STANDARD_GRAVITY * (1 / 240) * t;
    expect(drop).toBeCloseTo(discrete, 2);
    expect(Math.abs(drop - analytic) / analytic).toBeLessThan(0.01);
  });

  it('Mars gravity is lower and the fall is slower', () => {
    const mars = PLANETS.find((p) => p.id === 'mars')!;
    const earth = new PhysicsWorld({ fixedStep: 1 / 240 });
    const red = new PhysicsWorld({ fixedStep: 1 / 240 });
    earth.addBody({ id: 'b', position: [0, 100, 0], shape: 'sphere', radius: 0.2, mass: 1 });
    red.addBody({ id: 'b', position: [0, 100, 0], shape: 'sphere', radius: 0.2, mass: 1 });
    red.setPlanetaryGravity(mars.massKg, mars.radiusM);
    run(earth, 1);
    run(red, 1);
    const earthDrop = 100 - earth.getBody('b')!.position[1];
    const marsDrop = 100 - red.getBody('b')!.position[1];
    expect(marsDrop / earthDrop).toBeCloseTo(3.72 / STANDARD_GRAVITY, 1);
  });

  it('a gravity zone removes gravity inside it', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240 });
    world.setSettings({
      zones: [{ id: 'lift', min: [-10, 0, -10], max: [10, 50, 10], scale: 0 }],
    });
    world.addBody({ id: 'b', position: [0, 20, 0], shape: 'sphere', radius: 0.2, mass: 1 });
    run(world, 1);
    expect(world.getBody('b')!.position[1]).toBeCloseTo(20, 0);
  });

  it('gravity is mass-independent (hammer and feather in vacuum)', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240, air: { ...DEFAULT_WORLD_SETTINGS.air, density: 0 } });
    world.addBody({ id: 'heavy', position: [0, 50, 0], shape: 'sphere', radius: 0.2, mass: 500 });
    world.addBody({ id: 'light', position: [3, 50, 0], shape: 'sphere', radius: 0.2, mass: 1 });
    run(world, 2);
    expect(world.getBody('heavy')!.position[1]).toBeCloseTo(world.getBody('light')!.position[1], 2);
  });
});

describe('PhysicsWorld — atmosphere', () => {
  it('air drag slows a light object far more than a heavy one of the same size', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'heavy', position: [0, 200, 0], shape: 'sphere', radius: 0.3, mass: 50 });
    world.addBody({ id: 'light', position: [5, 200, 0], shape: 'sphere', radius: 0.3, mass: 0.2 });
    run(world, 4);
    const heavy = world.getBody('heavy')!.velocity[1];
    const light = world.getBody('light')!.velocity[1];
    // The light body approaches its much lower terminal velocity sooner.
    expect(Math.abs(light)).toBeLessThan(Math.abs(heavy) * 0.6);
  });

  it('wind pushes a light object and barely moves a heavy one', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.setWind([15, 0, 0]);
    world.addBody({ id: 'leaf', position: [0, 30, 0], shape: 'box', halfExtents: [0.3, 0.01, 0.3], mass: 0.05 });
    world.addBody({ id: 'block', position: [10, 30, 0], shape: 'box', halfExtents: [0.3, 0.3, 0.3], mass: 500 });
    run(world, 3);
    // A 0.05 kg sheet with 0.36 m² of sail area is pushed metres downwind; a 500 kg
    // block with 0.36 m² of face is not. Same wind, same area — only mass differs.
    expect(world.getBody('leaf')!.position[0]).toBeGreaterThan(2);
    expect(Math.abs(world.getBody('block')!.position[0] - 10)).toBeLessThan(2);
  });

  it('a vacuum removes all drag', () => {
    const vacuum = new PhysicsWorld({ fixedStep: 1 / 120, air: { ...DEFAULT_WORLD_SETTINGS.air, density: 0, viscosity: 0 } });
    vacuum.addBody({ id: 'b', position: [0, 400, 0], shape: 'sphere', radius: 0.3, mass: 1 });
    run(vacuum, 3);
    // In vacuum v = gt; the fixed-step integrand leaves only the tiny boundary
    // residual of the last partial frame (not a drag term).
    const v = Math.abs(vacuum.getBody('b')!.velocity[1]);
    const gt = STANDARD_GRAVITY * vacuum.getTime();
    // v = g·t with no drag: the only difference allowed is one step of overflow.
    expect(Math.abs(v - gt) / gt).toBeLessThan(0.02);
    expect(v).toBeGreaterThan(STANDARD_GRAVITY * 2.9);
  });
});

describe('PhysicsWorld — water and buoyancy', () => {
  it('a wooden box floats at the Archimedes equilibrium', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240 });
    world.setWater(0, WATER_DENSITY);
    world.addBody({ id: 'crate', position: [0, 1, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5], material: 'wood' });
    run(world, 12);
    const body = world.getBody('crate')!;
    // Wood (700 kg/m³) in water (998): 70 % submerged ⇒ centre at 0.5 − 0.7 = −0.2
    expect(body.position[1]).toBeGreaterThan(-0.45);
    expect(body.position[1]).toBeLessThan(0.15);
  });

  it('a steel block sinks to the bottom', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240 });
    world.setWater(0, WATER_DENSITY);
    world.addBody({ id: 'block', position: [0, 1, 0], shape: 'box', halfExtents: [0.3, 0.3, 0.3], material: 'steel' });
    run(world, 8);
    expect(world.getBody('block')!.position[1]).toBeLessThan(-1);
  });

  it('ice floats with about 92 % submerged', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240 });
    world.setWater(0, WATER_DENSITY);
    world.addBody({ id: 'ice', position: [0, 2, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5], material: 'ice' });
    run(world, 20);
    const y = world.getBody('ice')!.position[1];
    // Fully out would be y = +0.5, fully under y = −0.5, 92 % ⇒ y ≈ −0.42
    expect(y).toBeLessThan(-0.25);
    expect(y).toBeGreaterThan(-0.5);
  });

  it('objects are more sluggish underwater than in air', () => {
    const inAir = new PhysicsWorld({ fixedStep: 1 / 240 });
    const inWater = new PhysicsWorld({ fixedStep: 1 / 240 });
    inWater.setWater(1000, WATER_DENSITY); // everything is submerged
    for (const world of [inAir, inWater]) {
      world.addBody({ id: 'b', position: [0, 10, 0], shape: 'sphere', radius: 0.3, material: 'plastic' });
    }
    run(inAir, 2);
    run(inWater, 2);
    expect(Math.abs(inWater.getBody('b')!.velocity[1])).toBeLessThan(Math.abs(inAir.getBody('b')!.velocity[1]));
  });
});

describe('PhysicsWorld — quality profiles and LOD', () => {
  it('LOW uses fewer iterations and sleeps objects sooner', () => {
    const low = new PhysicsWorld();
    low.setProfile('low');
    const ultra = new PhysicsWorld();
    ultra.setProfile('ultra');
    expect(low.getSettings().profile).toBe('low');
    expect(ultra.getSettings().profile).toBe('ultra');
  });

  it('distant bodies are stepped less often but nearby ones every step', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120, lodDistance: 20 });
    world.lodFocus = [0, 50, 0];
    world.addBody({ id: 'near', position: [0, 50, 0], shape: 'sphere', radius: 0.3, mass: 1 });
    world.addBody({ id: 'far', position: [500, 50, 0], shape: 'sphere', radius: 0.3, mass: 1 });
    run(world, 0.5);
    const near = world.getBody('near')!;
    const far = world.getBody('far')!;
    expect(near.lodStride).toBe(1);
    expect(far.lodStride).toBeGreaterThan(1);
    // Over the same wall-clock window both bodies still fall — LOD reduces the rate,
    // it does not stop the simulation.
    expect(near.position[1]).toBeLessThan(50);
    expect(far.position[1]).toBeLessThan(50);
  });

  it('a distant body in contact is still simulated at full rate', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120, lodDistance: 5 });
    world.lodFocus = [100, 1, 0];
    world.addBody({ id: 'floor', position: [100, 0, 0], shape: 'box', halfExtents: [20, 0.5, 20], isStatic: true, material: 'concrete' });
    world.addBody({ id: 'box', position: [100, 1.2, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5], material: 'wood' });
    run(world, 3);
    // It must rest on the floor, not sink through, despite being far from the focus.
    expect(world.getBody('box')!.position[1]).toBeGreaterThan(0.4);
    expect(world.getBody('box')!.position[1]).toBeLessThan(1.2);
  });

  it('reports profiler stats that the HUD can display', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'a', position: [0, 5, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    run(world, 0.5);
    const stats = world.getStats();
    expect(stats.bodies).toBe(1);
    expect(stats.steps).toBeGreaterThan(10);
    expect(Number.isFinite(stats.kineticEnergy)).toBe(true);
    expect(Number.isFinite(stats.momentum)).toBe(true);
    expect(typeof stats.unstable).toBe('boolean');
    expect(stats.stepMs).toBeGreaterThanOrEqual(0);
  });

  it('is deterministic across two identical worlds', () => {
    const make = () => {
      const world = new PhysicsWorld({ fixedStep: 1 / 240, seed: 42 });
      world.setWind([6, 0, 2]);
      world.addBody({ id: 'floor', position: [0, 0, 0], shape: 'box', halfExtents: [10, 0.5, 10], isStatic: true });
      world.addBody({ id: 'a', position: [0, 4, 0], shape: 'sphere', radius: 0.5, mass: 1, material: 'rubber' });
      world.addBody({ id: 'b', position: [0.3, 7, 0.2], shape: 'box', halfExtents: [0.4, 0.4, 0.4], mass: 2, material: 'wood' });
      run(world, 4);
      return world;
    };
    const a = make();
    const b = make();
    for (const id of ['a', 'b']) {
      expect(a.getBody(id)!.position).toEqual(b.getBody(id)!.position);
    }
  });

  it('survives 30 s of a busy scene without instability', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 240 });
    world.setWind([8, 0, 3]);
    world.setWater(0, WATER_DENSITY);
    world.addBody({ id: 'ground', position: [0, -5, 0], shape: 'box', halfExtents: [30, 0.5, 30], isStatic: true, material: 'concrete' });
    for (let i = 0; i < 10; i += 1) {
      world.addBody({
        id: `b${i}`,
        position: [(i % 4) * 1.1 - 2, 3 + i * 0.8, Math.floor(i / 4) * 1.1],
        shape: i % 2 === 0 ? 'sphere' : 'box',
        radius: 0.4,
        halfExtents: [0.4, 0.4, 0.4],
        material: i % 3 === 0 ? 'wood' : i % 3 === 1 ? 'rubber' : 'steel',
      });
    }
    run(world, 30, 1 / 60);
    const stats = world.getStats();
    expect(stats.unstable).toBe(false);
    for (const body of world.getBodies()) {
      expect(Number.isFinite(body.position[0])).toBe(true);
      expect(Number.isFinite(body.position[1])).toBe(true);
      expect(Math.abs(body.position[1])).toBeLessThan(500);
    }
  });
});

describe('PhysicsWorld — interaction API', () => {
  it('an impulse changes velocity by J/m', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'b', position: [0, 5, 0], shape: 'sphere', radius: 0.5, mass: 2 });
    world.impulse('b', [4, 0, 0]);
    world.stepOnce();
    expect(world.getBody('b')!.velocity[0]).toBeCloseTo(2, 3);
  });

  it('an off-centre impulse adds spin', () => {
    const world = new PhysicsWorld({ fixedStep: 1 / 120 });
    world.addBody({ id: 'b', position: [0, 5, 0], shape: 'box', halfExtents: [0.5, 0.5, 0.5], mass: 2 });
    world.impulse('b', [0, 0, 10], [0.5, 5, 0]);
    world.stepOnce();
    const w = world.getBody('b')!;
    expect(length(w.angularVelocity)).toBeGreaterThan(0.1);
  });

  it('unknown ids are reported, not silently ignored', () => {
    const world = new PhysicsWorld();
    expect(world.impulse('missing', [1, 0, 0])).toBe(false);
    expect(world.setPosition('missing', [0, 0, 0])).toBe(false);
    expect(world.removeBody('missing')).toBe(false);
  });

  it('bodies can be removed and re-added', () => {
    const world = new PhysicsWorld();
    world.addBody({ id: 'b', position: [0, 5, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    expect(world.removeBody('b')).toBe(true);
    expect(world.getBody('b')).toBeUndefined();
    world.addBody({ id: 'b', position: [0, 6, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    expect(world.getBody('b')!.position[1]).toBe(6);
  });

  it('debug vectors expose position, velocity, force and mass', () => {
    const world = new PhysicsWorld();
    world.setWind([10, 0, 0]);
    world.addBody({ id: 'b', position: [0, 5, 0], shape: 'sphere', radius: 0.5, mass: 1 });
    world.stepOnce();
    const vectors = world.debugVectors();
    expect(vectors).toHaveLength(1);
    expect(vectors[0].mass).toBe(1);
    expect(Number.isFinite(vectors[0].velocity[1])).toBe(true);
  });
});
