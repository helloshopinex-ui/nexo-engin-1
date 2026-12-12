import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEngine } from '../engine/EngineProvider';
import type { ScientificSandbox } from '../engine/physics/sandbox';

type SandboxTelemetry = ReturnType<ScientificSandbox['telemetry']>;
type SandboxInspection = ReturnType<ScientificSandbox['inspect']>[number];
import { useEditor } from '../state/editorStore';
import { NumberField, Section } from './ui';
import { Icon } from './Icons';
import { runPhysicsLab, LAB_TESTS, type LabReport, type TestOutcome } from '../engine/physics/lab';
import { MATERIALS, materialById } from '../engine/physics/materials';
import { PLANETS, STANDARD_GRAVITY } from '../engine/physics/constants';

/**
 * Physics Lab panel.
 *
 * Two halves, both real:
 *   1. Validation — runs the actual numerical code against closed-form solutions and
 *      shows the measured error and pass/fail per case. Nothing here is a mock; the
 *      button calls `runPhysicsLab()` which is the same function the test suite uses.
 *   2. Sandbox — a live PhysicsWorld with real controls (gravity, wind, water,
 *      profile, pause/step/reset) and live telemetry sampled from the solver.
 *
 * Every control writes to the running simulation. Values that cannot be changed on a
 * running world (nothing currently) would say so instead of pretending.
 */

function fmt(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1e6 || (Math.abs(value) < 0.001 && value !== 0)) return value.toExponential(2);
  return value.toFixed(digits);
}

function errorTone(outcome: TestOutcome): string {
  if (!outcome.passed) return 'var(--danger, #e5484d)';
  if (outcome.errorPercent > outcome.tolerancePercent * 0.66) return 'var(--warn, #e2a03f)';
  return 'var(--ok, #4cb782)';
}

export function PhysicsLabPanel() {
  const { engine } = useEngine();
  const updatePhysicsSettings = useEditor((s) => s.updatePhysicsSettings);
  const docPhysics = useEditor((s) => s.doc.physics);

  const [report, setReport] = useState<LabReport | null>(null);
  const [running, setRunningLab] = useState(false);
  const [tick, setTick] = useState(0);
  // Types are taken from the sandbox class itself: `engine` is a union with null, so
  // `typeof engine` cannot be used in a conditional type here.
  const [telemetry, setTelemetry] = useState<SandboxTelemetry | null>(null);
  const [bodies, setBodies] = useState<SandboxInspection[]>([]);
  const [showVectors, setShowVectors] = useState(false);
  const [showContacts, setShowContacts] = useState(false);
  const [profile, setProfile] = useState<'low' | 'medium' | 'ultra'>('medium');
  const [wind, setWind] = useState<[number, number, number]>([0, 0, 0]);
  const [water, setWater] = useState<number | null>(null);
  const [planet, setPlanet] = useState('earth');
  const timer = useRef<number | null>(null);

  const sandbox = engine?.getSandbox?.() ?? null;

  // Live telemetry: sampled from the world, never invented.
  useEffect(() => {
    if (!sandbox) return;
    timer.current = window.setInterval(() => {
      setTelemetry(sandbox.telemetry());
      setBodies(sandbox.inspect());
      setTick((t) => t + 1);
    }, 250);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
      timer.current = null;
    };
  }, [sandbox]);

  useEffect(() => () => {
    // Leaving the lab must stop the overlay meshes so the scene stays clean.
    sandbox?.setOptions({ showVectors: false, showContacts: false });
  }, [sandbox]);

  const start = useCallback(() => {
    if (!sandbox) return;
    sandbox.start();
    sandbox.setOptions({ showVectors, showContacts });
    setTelemetry(sandbox.telemetry());
  }, [sandbox, showVectors, showContacts]);

  const runLab = useCallback(() => {
    setRunningLab(true);
    // Defer a frame so the button paints its pressed state before the CPU work.
    window.setTimeout(() => {
      const result = runPhysicsLab();
      setReport(result);
      setRunningLab(false);
    }, 16);
  }, []);

  const failed = useMemo(() => report?.outcomes.filter((o) => !o.passed) ?? [], [report]);

  if (!sandbox) {
    return (
      <div style={{ padding: 12 }}>
        <p className="dim" style={{ fontSize: 11 }}>The physics sandbox needs an active viewport. Open a scene, then return to this tab.</p>
      </div>
    );
  }

  return (
    <div data-testid="physics-lab">
      <Section title="Validation — run against closed-form solutions">
        <div className="row-between">
          <button className="btn xs primary" data-testid="lab-run" onClick={runLab} disabled={running}>
            <Icon.Play size={10} /> {running ? 'Running…' : 'Run all tests'}
          </button>
          {report && (
            <span
              className="chip mono"
              data-testid="lab-summary"
              style={{ color: report.failed === 0 ? 'var(--ok)' : 'var(--danger, #e5484d)' }}
            >
              {report.passed}/{report.total} pass · worst {fmt(report.worstErrorPercent, 3)}% · {fmt(report.durationMs, 0)} ms
            </span>
          )}
        </div>
        <p className="dim" style={{ fontSize: 10.5, margin: 0, lineHeight: 1.5 }}>
          Each case states the governing equation, computes the expected value from it, runs the engine's own
          numerical code, and compares. A case only passes inside its stated tolerance.
        </p>
        {description()}
        {report && (
          <div className="col" style={{ gap: 2, maxHeight: 260, overflowY: 'auto' }}>
            {report.outcomes.map((outcome) => (
              <div
                key={outcome.id}
                data-testid={`lab-case-${outcome.id}`}
                style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, alignItems: 'baseline', padding: '3px 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}
                title={`${outcome.equation}\n${outcome.detail ?? ''}`}
              >
                <div>
                  <div style={{ fontSize: 10.5, color: outcome.passed ? 'var(--text)' : 'var(--danger, #e5484d)' }}>
                    {outcome.passed ? '✓' : '✕'} {outcome.name}
                  </div>
                  <div className="dim mono" style={{ fontSize: 9.5, lineHeight: 1.4 }}>
                    {outcome.equation}
                  </div>
                  {outcome.instability && (
                    <div className="mono" style={{ fontSize: 9.5, color: 'var(--danger, #e5484d)' }}>
                      instability: {outcome.instability}
                    </div>
                  )}
                </div>
                <div className="mono" style={{ fontSize: 10, textAlign: 'right', color: errorTone(outcome) }}>
                  {fmt(outcome.actual, 3)} / {fmt(outcome.expected, 3)} {outcome.unit}
                  <div style={{ fontSize: 9.5 }}>err {fmt(outcome.errorPercent, 3)}% ≤ {outcome.tolerancePercent}%</div>
                </div>
              </div>
            ))}
          </div>
        )}
        {report && failed.length > 0 && (
          <p className="mono" style={{ fontSize: 10, color: 'var(--danger, #e5484d)', margin: 0 }}>
            {failed.length} case(s) outside tolerance — treat these as engine bugs, not UI noise.
          </p>
        )}
      </Section>

      <Section title="Sandbox — live rigid bodies">
        <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
          <button className="btn xs" data-testid="sandbox-start" onClick={start}>
            <Icon.Play size={10} /> Build scene
          </button>
          <button
            className="btn xs"
            data-testid="sandbox-pause"
            onClick={() => {
              if (sandbox.isPaused()) sandbox.resume();
              else sandbox.pause();
              setTelemetry(sandbox.telemetry());
            }}
          >
            {sandbox.isPaused() ? <Icon.Play size={10} /> : <Icon.Pause size={10} />}
            {sandbox.isPaused() ? 'Resume' : 'Pause'}
          </button>
          <button className="btn xs" data-testid="sandbox-step" onClick={() => { sandbox.stepOnce(); setTelemetry(sandbox.telemetry()); }}>
            Step 1/120 s
          </button>
          <button className="btn xs" data-testid="sandbox-reset" onClick={() => { sandbox.reset(); setTelemetry(sandbox.telemetry()); }}>
            <Icon.Refresh size={10} /> Reset
          </button>
          <button className="btn xs" data-testid="sandbox-stop" onClick={() => { sandbox.stop(); setTelemetry(sandbox.telemetry()); }}>
            Stop
          </button>
        </div>

        {telemetry && (
          <div className="mono" data-testid="sandbox-telemetry" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1px 10px', fontSize: 10 }}>
            <span className="dim">bodies</span><span>{telemetry.bodies}</span>
            <span className="dim">active / asleep</span><span>{telemetry.active} / {telemetry.sleeping}</span>
            <span className="dim">contacts</span><span>{telemetry.contacts}</span>
            <span className="dim">kinetic energy</span><span>{fmt(telemetry.kineticEnergy, 1)} J</span>
            <span className="dim">momentum</span><span>{fmt(telemetry.momentum, 1)} kg·m/s</span>
            <span className="dim">step cost</span><span>{fmt(telemetry.stepMs, 2)} ms</span>
            <span className="dim">max penetration</span><span>{fmt(telemetry.maxPenetration * 1000, 2)} mm</span>
            <span className="dim">sim time</span><span>{fmt(telemetry.time, 2)} s</span>
            <span className="dim">profile</span><span>{telemetry.profile}</span>
            <span className="dim">stability</span>
            <span style={{ color: telemetry.unstable ? 'var(--danger, #e5484d)' : 'var(--ok)' }}>
              {telemetry.unstable ? 'energy gain detected' : 'ok'}
            </span>
          </div>
        )}

        {bodies.length > 0 && (
          <div className="mono" style={{ fontSize: 9.5, maxHeight: 130, overflowY: 'auto' }} data-testid="sandbox-bodies">
            <div className="dim" style={{ display: 'grid', gridTemplateColumns: '1fr 50px 38px 34px 26px' }}>
              <span>body</span><span>mass</span><span>|v|</span><span>y</span><span>ct</span>
            </div>
            {bodies.map((body: SandboxInspection) => (
              <div key={body.id} style={{ display: 'grid', gridTemplateColumns: '1fr 50px 38px 34px 26px', opacity: body.asleep ? 0.55 : 1 }}>
                <span title={body.id}>{body.label}{body.asleep ? ' ·zzz' : ''}</span>
                <span>{fmt(body.mass, 1)} kg</span>
                <span>{fmt(body.speed, 2)}</span>
                <span>{fmt(body.height, 2)}</span>
                <span title="contact points resolved against this body last step">{body.contacts}</span>
              </div>
            ))}
          </div>
        )}

        <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
          <label className="chip" title="Draw velocity (cyan) and gravity (amber) arrows from each body">
            <input
              type="checkbox"
              data-testid="sandbox-vectors"
              checked={showVectors}
              onChange={(e) => { setShowVectors(e.target.checked); sandbox.setOptions({ showVectors: e.target.checked }); }}
            /> vectors
          </label>
          <label className="chip" title="Mark contact points between overlapping bodies">
            <input
              type="checkbox"
              data-testid="sandbox-contacts"
              checked={showContacts}
              onChange={(e) => { setShowContacts(e.target.checked); sandbox.setOptions({ showContacts: e.target.checked }); }}
            /> contacts
          </label>
        </div>
      </Section>

      <Section title="Environment">
        <div className="col gap-2">
          <span className="prop-label">Gravity preset (computed from G·M/R²)</span>
          <div className="row gap-1" style={{ flexWrap: 'wrap' }}>
            {PLANETS.map((p) => (
              <button
                key={p.id}
                className={`btn xs ${planet === p.id ? 'primary' : ''}`}
                data-testid={`gravity-${p.id}`}
                title={`${p.label}: ${p.surfaceG.toFixed(3)} m/s²`}
                onClick={() => {
                  setPlanet(p.id);
                  sandbox.setPlanet(p.id);
                  updatePhysicsSettings({ gravity: [0, -p.surfaceG, 0] });
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="dim mono" style={{ fontSize: 9.5 }}>
            {planet}: g = {fmt(PLANETS.find((p) => p.id === planet)?.surfaceG ?? STANDARD_GRAVITY, 3)} m/s²
            {' · '}doc: {fmt(-docPhysics.gravity[1], 3)} m/s²
          </div>
        </div>

        <span className="prop-label">Wind (m/s) — drives drag and cloth</span>
        <div className="vec3">
          {[0, 1, 2].map((i) => (
            <NumberField
              key={i}
              axis={(['x', 'y', 'z'] as const)[i]}
              value={wind[i]}
              step={0.5}
              min={-40}
              max={40}
              onChange={(v) => {
                const next = [...wind] as [number, number, number];
                next[i] = v;
                setWind(next);
                sandbox.setWind(next);
              }}
            />
          ))}
        </div>

        <div className="row-between">
          <span className="prop-label">Water level</span>
          <button className="btn xs" onClick={() => { setWater(water === null ? 1.5 : null); sandbox.setWater(water === null ? 1.5 : null); }}>
            {water === null ? 'Add water' : 'Remove water'}
          </button>
        </div>
        {water !== null && (
          <NumberField
            label="Surface Y (m)"
            value={water}
            min={-2}
            max={8}
            step={0.1}
            onChange={(v) => { setWater(v); sandbox.setWater(v); }}
          />
        )}

        <div className="row gap-1">
          {(['low', 'medium', 'ultra'] as const).map((p) => (
            <button
              key={p}
              className={`btn xs ${profile === p ? 'primary' : ''}`}
              data-testid={`profile-${p}`}
              onClick={() => { setProfile(p); sandbox.setProfile(p); }}
              title={p === 'low' ? '4 iterations, aggressive sleeping' : p === 'ultra' ? '16 iterations, finer slop' : '10 iterations'}
            >
              {p.toUpperCase()}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Materials in the simulation">
        <div className="mono" style={{ fontSize: 9.5, maxHeight: 150, overflowY: 'auto' }} data-testid="material-table">
          <div className="dim" style={{ display: 'grid', gridTemplateColumns: '1fr 52px 40px 34px' }}>
            <span>material</span><span>ρ kg/m³</span><span>μk</span><span>e</span>
          </div>
          {MATERIALS.map((m) => (
            <div key={m.id} style={{ display: 'grid', gridTemplateColumns: '1fr 52px 40px 34px' }}>
              <span title={`k = ${m.thermalConductivity} W/m·K, c = ${m.specificHeat} J/kg·K`}>{materialById(m.id).label}</span>
              <span>{fmt(m.density, 0)}</span>
              <span>{fmt(m.dynamicFriction, 2)}</span>
              <span>{fmt(m.restitution, 2)}</span>
            </div>
          ))}
        </div>
        <p className="dim" style={{ fontSize: 9.5, margin: 0, lineHeight: 1.5 }}>
          Density drives mass (m = ρV), friction is blended pairwise with the geometric mean, and restitution takes
          the more inelastic of the two surfaces. {tick} samples.
        </p>
      </Section>
    </div>
  );
}

function description() {
  return (
    <p className="dim" style={{ fontSize: 9.5, margin: 0, lineHeight: 1.5 }}>
      {LAB_TESTS.length} groups: gravity, bounce, pendulum, momentum, friction, projectile, buoyancy, drag,
      springs, rotation, energy, CCD, penetration, collision geometry, fixed-step clock, materials.
    </p>
  );
}
