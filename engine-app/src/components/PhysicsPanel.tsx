import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { NumberField, Section } from './ui';
import { Icon } from './Icons';
import type { Vec3 } from '../engine/types';

/** World-level physics settings and a live body overview. */
export function PhysicsPanel() {
  const physics = useEditor((s) => s.doc.physics);
  const updatePhysicsSettings = useEditor((s) => s.updatePhysicsSettings);
  const entities = useEditor((s) => s.doc.entities);
  const select = useEditor((s) => s.select);
  const { engine } = useEngine();
  const status = engine?.physics.getStatus();

  const bodies = entities.filter((e) => e.physics?.enabled);

  return (
    <div>
      <Section title="World">
        <div className="row-between">
          <span className="chip mono">Havok · WASM</span>
          <span className={`chip ${status?.status === 'ready' ? 'ok' : status?.status === 'failed' ? 'danger' : 'warn'}`}>
            {status?.status ?? 'idle'}
          </span>
        </div>
        <div className="col gap-2">
          <span className="prop-label">Gravity</span>
          <div className="vec3">
            {[0, 1, 2].map((i) => (
              <NumberField
                key={i}
                axis={(['x', 'y', 'z'] as const)[i]}
                value={physics.gravity[i]}
                step={0.1}
                onChange={(v) => {
                  const g = [...physics.gravity] as Vec3;
                  g[i] = v;
                  updatePhysicsSettings({ gravity: g });
                }}
              />
            ))}
          </div>
        </div>
        <div className="row gap-4">
          <button className="btn xs" onClick={() => updatePhysicsSettings({ gravity: [0, -9.81, 0] })}>Earth</button>
          <button className="btn xs" onClick={() => updatePhysicsSettings({ gravity: [0, -1.62, 0] })}>Moon</button>
          <button className="btn xs" onClick={() => updatePhysicsSettings({ gravity: [0, 0, 0] })}>Zero-G</button>
        </div>
        <NumberField label="Fixed timestep (s)" value={physics.fixedTimestep} min={0.004} max={0.05} step={0.001} onChange={(v) => updatePhysicsSettings({ fixedTimestep: v })} />
        <NumberField label="Substeps" value={physics.substeps} min={1} max={8} step={1} precision={0} onChange={(v) => updatePhysicsSettings({ substeps: Math.round(v) })} />
        {status?.error && <p className="dim" style={{ fontSize: 10.5, color: 'var(--warn)' }}>{status.error}</p>}
        <p className="dim" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.5 }}>
          Physics initialises on first Play. Havok WASM is lazy-loaded so the editor starts instantly;
          if it cannot load, the character controller falls back to kinematic collisions.
        </p>
      </Section>

      <Section title={`Bodies (${bodies.length})`}>
        {bodies.length === 0 && <p className="dim" style={{ fontSize: 10.5, margin: 0 }}>No physics bodies yet. Add a Rigid body or Character controller from the Components tab.</p>}
        {bodies.map((e) => (
          <button
            key={e.id}
            className="row-between full"
            style={{ background: 'none', border: 'none', padding: '3px 0', cursor: 'pointer', color: 'var(--text-2)' }}
            onClick={() => select(e.id)}
          >
            <span className="row gap-4 truncate" style={{ fontSize: 11 }}>
              <Icon.Physics size={11} />
              {e.name}
            </span>
            <span className="dim mono" style={{ fontSize: 10 }}>
              {e.physics?.character ? 'character' : e.physics?.bodyType} · {e.physics?.shape}
            </span>
          </button>
        ))}
      </Section>

      <Section title="Joints & vehicles" defaultOpen={false}>
        <p className="dim" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.6 }}>
          Hinge, ball-socket and slider constraints are available through the physics API
          (<span className="mono">PhysicsConstraint</span>) and are wired for scene-authored joints in a
          later milestone. Vehicle physics is planned on the same constraint solver.
          Marked as planned rather than shown as a working control.
        </p>
      </Section>
    </div>
  );
}
