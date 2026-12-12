import { useState } from 'react';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { ColorField, EmptyState, Section, SelectField, SliderField } from './ui';
import { ShaderGraphEditor } from './ShaderGraphEditor';
import { makeMaterial } from '../engine/factories';

/**
 * Material editor: a live PBR preview rendered from the material values plus the
 * node-based shader graph editor for advanced materials.
 */
export function MaterialEditor() {
  const primary = useEditor((s) => (s.primaryId ? s.doc.entities.find((e) => e.id === s.primaryId) ?? null : null));
  const updateMaterial = useEditor((s) => s.updateMaterial);
  const materials = useEditor((s) => s.doc.materials);
  const [mode, setMode] = useState<'properties' | 'graph'>('properties');

  const material = primary?.material;

  return (
    <div>
      <div className="row gap-2" style={{ padding: '6px 9px', borderBottom: '1px solid var(--line)' }}>
        <button className={`btn xs ${mode === 'properties' ? 'active' : ''}`} onClick={() => setMode('properties')}>Properties</button>
        <button className={`btn xs ${mode === 'graph' ? 'active' : ''}`} onClick={() => setMode('graph')}>Shader graph</button>
        <div style={{ flex: 1 }} />
        <button
          className="btn xs"
          disabled={!primary}
          title="Create a material from the current values"
          onClick={() => {
            if (!primary) return;
            const mat = makeMaterial(`${primary.name} Material`);
            useEditor.getState().update('Assign new material', (doc) => {
              const target = doc.entities.find((e) => e.id === primary.id);
              if (target) target.material = mat;
              doc.materials.push(mat);
            });
          }}
        >
          <Icon.Plus size={10} /> New
        </button>
      </div>

      {mode === 'graph' ? (
        <ShaderGraphEditor />
      ) : !material || !primary ? (
        <EmptyState
          icon={<Icon.Palette size={20} />}
          title="No material selected"
          hint="Select a mesh object to edit its PBR material, or switch to the Shader Graph tab."
        />
      ) : (
        <>
          <Section title="Preview">
            <MaterialPreview
              base={material.baseColor}
              metallic={material.metallic}
              roughness={material.roughness}
              emissive={material.emissive}
              emissiveStrength={material.emissiveIntensity}
            />
          </Section>
          <Section title={`${material.name}`}>
            <ColorField label="Base color" dataProp="material.baseColor" value={material.baseColor} onChange={(v) => updateMaterial(primary.id, { baseColor: v })} />
            <SliderField label="Metallic" value={material.metallic} onChange={(v) => updateMaterial(primary.id, { metallic: v })} />
            <SliderField label="Roughness" value={material.roughness} onChange={(v) => updateMaterial(primary.id, { roughness: v })} />
            <ColorField label="Emissive" dataProp="material.emissive" value={material.emissive} onChange={(v) => updateMaterial(primary.id, { emissive: v })} />
            <SliderField label="Emissive strength" value={material.emissiveIntensity} min={0} max={10} step={0.05} onChange={(v) => updateMaterial(primary.id, { emissiveIntensity: v })} />
            <SliderField label="Opacity" value={material.opacity} onChange={(v) => updateMaterial(primary.id, { opacity: v })} />
            <SelectField
              label="Alpha mode"
              value={material.alphaMode}
              options={[
                { value: 'OPAQUE', label: 'Opaque' },
                { value: 'MASK', label: 'Alpha test' },
                { value: 'BLEND', label: 'Blend' },
              ]}
              onChange={(v) => updateMaterial(primary.id, { alphaMode: v })}
            />
          </Section>
          <Section title="Detail">
            <SliderField label="Normal strength" value={material.bumpStrength} min={0} max={3} onChange={(v) => updateMaterial(primary.id, { bumpStrength: v })} />
            <SliderField label="Parallax occlusion" value={material.parallaxScale} min={0} max={1} onChange={(v) => updateMaterial(primary.id, { parallaxScale: v })} />
            <div className="prop-row">
              <span className="prop-label">UV tiling</span>
              <div className="row gap-4">
                <input
                  className="input num" type="number" step={0.1} value={material.uvScale[0]}
                  aria-label="U tiling"
                  onChange={(e) => updateMaterial(primary.id, { uvScale: [Number(e.target.value), material.uvScale[1]] })}
                />
                <input
                  className="input num" type="number" step={0.1} value={material.uvScale[1]}
                  aria-label="V tiling"
                  onChange={(e) => updateMaterial(primary.id, { uvScale: [material.uvScale[0], Number(e.target.value)] })}
                />
              </div>
            </div>
          </Section>
          <Section title="Shared materials" defaultOpen={false}>
            {materials.map((m) => (
              <button
                key={m.id}
                className="row-between full"
                style={{ background: 'none', border: 'none', padding: '3px 0', cursor: 'pointer', color: 'var(--text-2)' }}
                onClick={() =>
                  useEditor.getState().update('Assign shared material', (doc) => {
                    const target = doc.entities.find((e) => e.id === primary.id);
                    if (target) target.material = { ...m };
                  })
                }
              >
                <span className="row gap-4 truncate" style={{ fontSize: 11 }}>
                  <span style={{ width: 11, height: 11, borderRadius: 2, background: rgb(m.baseColor), border: '1px solid var(--line-strong)' }} />
                  {m.name}
                </span>
                <span className="dim mono" style={{ fontSize: 10 }}>M {m.metallic.toFixed(1)} · R {m.roughness.toFixed(1)}</span>
              </button>
            ))}
          </Section>
        </>
      )}
    </div>
  );
}

function rgb(c: [number, number, number]) {
  return `rgb(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)})`;
}

/**
 * Material preview sphere rendered with a CSS-only approximation of the PBR
 * response (specular lobe + rim + emissive). The real material renders in the
 * viewport; this preview keeps the panel readable at a glance.
 */
export function MaterialPreview({
  base, metallic, roughness, emissive, emissiveStrength,
}: {
  base: [number, number, number];
  metallic: number;
  roughness: number;
  emissive: [number, number, number];
  emissiveStrength: number;
}) {
  const lightX = 32 + (1 - roughness) * 8;
  const lightY = 30;
  const specSize = 10 + (1 - roughness) * 26;
  const glow = Math.min(1, emissiveStrength / 4);
  return (
    <div style={{ display: 'grid', placeItems: 'center', padding: '8px 0', background: 'radial-gradient(circle at 50% 30%, #171b22 0%, #0c0e12 70%)', borderRadius: 6, border: '1px solid var(--line)' }}>
      <svg width="130" height="130" viewBox="0 0 100 100" role="img" aria-label="Material preview">
        <defs>
          <radialGradient id="matBase" cx={`${lightX}%`} cy={`${lightY}%`} r="78%">
            <stop offset="0%" stopColor={rgb(base.map((c) => Math.min(1, c * (1.4 + metallic * 0.5))) as [number, number, number])} />
            <stop offset="55%" stopColor={rgb(base)} />
            <stop offset="100%" stopColor={rgb(base.map((c) => c * 0.18) as [number, number, number])} />
          </radialGradient>
          <radialGradient id="matSpec" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#fff" stopOpacity={0.9 - roughness * 0.55} />
            <stop offset="100%" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="matGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={rgb(emissive)} stopOpacity={glow} />
            <stop offset="100%" stopColor={rgb(emissive)} stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="50" cy="52" r="42" fill="url(#matGlow)" />
        <circle cx="50" cy="50" r="34" fill="url(#matBase)" stroke="#2b313b" strokeWidth="0.6" />
        <ellipse cx={lightX} cy={lightY} rx={specSize / 2.4} ry={specSize / 3.2} fill="url(#matSpec)" />
        <path d="M22 62 Q50 84 78 62" fill="none" stroke="#ffffff" strokeOpacity={0.06 + (1 - roughness) * 0.1} strokeWidth="1.2" />
      </svg>
      <div className="row gap-4" style={{ marginTop: 4 }}>
        <span className="chip mono">M {metallic.toFixed(2)}</span>
        <span className="chip mono">R {roughness.toFixed(2)}</span>
      </div>
    </div>
  );
}
