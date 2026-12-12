import { useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Icon } from './Icons';
import { Checkbox, ColorField, EmptyState, NumberField, Section, SelectField, SliderField, Toggle, VectorField } from './ui';
import { RAD2DEG, DEG2RAD } from '../engine/math';
import type { Entity, MaterialComponent, Vec3 } from '../engine/types';

/**
 * Object inspector: transform, renderer, material, lighting, physics, audio,
 * particles, water and script components for the primary selection.
 *
 * Every control is a labelled native input with a stable `data-prop` attribute so
 * browser agents can address fields semantically (`#nexo-inspector input[data-prop="position.x"]`).
 */
export function InspectorPanel() {
  const primary = useEditor((s) => {
    const id = s.primaryId;
    return id ? s.doc.entities.find((e) => e.id === id) ?? null : null;
  });
  const selectedIds = useEditor((s) => s.selectedIds);

  if (!primary) {
    return (
      <EmptyState
        icon={<Icon.Select size={22} />}
        title="Nothing selected"
        hint="Select an object in the hierarchy or click it in the viewport to inspect its components."
      />
    );
  }

  return (
    <div id="nexo-inspector" role="region" aria-label="Object inspector">
      <ObjectHeader entity={primary} multi={selectedIds.length} />
      <TransformSection entity={primary} />
      <MeshSection entity={primary} />
      {primary.material && <MaterialSection entity={primary} material={primary.material} />}
      {primary.light && <LightSection entity={primary} />}
      {(primary.mesh.primitive === 'character' || primary.physics) && <PhysicsSection entity={primary} />}
      {primary.water && <WaterSection entity={primary} />}
      {primary.particles && <ParticleSection entity={primary} />}
      {primary.audio && <AudioSection entity={primary} />}
      <ScriptsSection entity={primary} />
    </div>
  );
}

function ObjectHeader({ entity, multi }: { entity: Entity; multi: number }) {
  const renameEntity = useEditor((s) => s.renameEntity);
  const updateEntity = useEditor((s) => s.updateEntity);
  const [name, setName] = useState(entity.name);

  return (
    <div style={{ padding: '9px 9px 8px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)' }}>
      <div className="row gap-4" style={{ marginBottom: 6 }}>
        <input
          className="input"
          value={name}
          aria-label="Object name"
          data-prop="name"
          style={{ fontWeight: 600 }}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() && name !== entity.name) renameEntity(entity.id, name.trim());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        <button
          className="icon-btn"
          title={entity.visible ? 'Visible' : 'Hidden'}
          aria-label="Toggle visibility"
          onClick={() => updateEntity(entity.id, { visible: !entity.visible })}
        >
          {entity.visible ? <Icon.Eye size={13} /> : <Icon.EyeOff size={13} />}
        </button>
        <button
          className="icon-btn"
          title={entity.locked ? 'Locked' : 'Unlocked'}
          aria-label="Toggle lock"
          onClick={() => updateEntity(entity.id, { locked: !entity.locked })}
        >
          {entity.locked ? <Icon.Lock size={13} /> : <Icon.Unlock size={13} />}
        </button>
      </div>
      <div className="row gap-4">
        <span className="chip accent">{entity.mesh.primitive}</span>
        <span className="chip mono dim">#{entity.id.slice(-6)}</span>
        {multi > 1 && <span className="chip">{multi} selected</span>}
        {entity.parentId && <span className="chip">child</span>}
      </div>
      <div className="row gap-2" style={{ marginTop: 6 }}>
        <input
          className="input"
          placeholder="Tags (comma separated)"
          aria-label="Object tags"
          value={entity.tags.join(', ')}
          onChange={(e) => updateEntity(entity.id, { tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) }, `tags:${entity.id}`)}
        />
      </div>
    </div>
  );
}

function TransformSection({ entity }: { entity: Entity }) {
  const updateTransform = useEditor((s) => s.updateTransform);
  const [euler, setEuler] = useState(true);
  const t = entity.transform;

  const setVec = (key: 'position' | 'rotation' | 'scale', index: number, value: number) => {
    const next = [...t[key]] as Vec3;
    next[index] = value;
    updateTransform(entity.id, { [key]: next });
  };

  return (
    <Section title="Transform" id="section-transform">
      <div className="col gap-2">
        <span className="prop-label">Position</span>
        <div className="vec3">
          {[0, 1, 2].map((i) => (
            <NumberField
              key={i}
              axis={(['x', 'y', 'z'] as const)[i]}
              value={t.position[i]}
              dataProp={`position.${['x', 'y', 'z'][i]}`}
              onChange={(v) => setVec('position', i, v)}
              title={`Position ${['X', 'Y', 'Z'][i]}`}
            />
          ))}
        </div>
      </div>
      <div className="col gap-2">
        <div className="row-between">
          <span className="prop-label">Rotation</span>
          <button className="btn xs ghost" onClick={() => setEuler((v) => !v)} title="Toggle degrees / radians">
            {euler ? 'deg' : 'rad'}
          </button>
        </div>
        <div className="vec3">
          {[0, 1, 2].map((i) => (
            <NumberField
              key={i}
              axis={(['x', 'y', 'z'] as const)[i]}
              value={euler ? t.rotation[i] * RAD2DEG : t.rotation[i]}
              precision={euler ? 1 : 3}
              step={euler ? 1 : 0.01}
              dataProp={`rotation.${['x', 'y', 'z'][i]}`}
              onChange={(v) => setVec('rotation', i, euler ? v * DEG2RAD : v)}
              title={`Rotation ${['X', 'Y', 'Z'][i]}`}
            />
          ))}
        </div>
      </div>
      <div className="col gap-2">
        <span className="prop-label">Scale</span>
        <div className="vec3">
          {[0, 1, 2].map((i) => (
            <NumberField
              key={i}
              axis={(['x', 'y', 'z'] as const)[i]}
              value={t.scale[i]}
              min={0.001}
              step={0.05}
              dataProp={`scale.${['x', 'y', 'z'][i]}`}
              onChange={(v) => setVec('scale', i, v)}
              title={`Scale ${['X', 'Y', 'Z'][i]}`}
            />
          ))}
        </div>
      </div>
      <div className="row gap-4">
        <button
          className="btn xs"
          onClick={() => updateTransform(entity.id, { position: [0, 0, 0] })}
          title="Reset position"
        >
          Reset position
        </button>
        <button
          className="btn xs"
          onClick={() => updateTransform(entity.id, { rotation: [0, 0, 0], scale: [1, 1, 1] })}
          title="Reset rotation and scale"
        >
          Reset R/S
        </button>
      </div>
    </Section>
  );
}

function MeshSection({ entity }: { entity: Entity }) {
  const updateEntity = useEditor((s) => s.updateEntity);
  const { engine } = useEngine();
  return (
    <Section title="Mesh renderer" defaultOpen>
      <div className="prop-row">
        <span className="prop-label">Enabled</span>
        <Toggle
          label=""
          checked={entity.mesh.enabled}
          onChange={(v) => updateEntity(entity.id, { mesh: { ...entity.mesh, enabled: v } })}
        />
      </div>
      <div className="prop-row">
        <span className="prop-label">Cast shadow</span>
        <Toggle
          label=""
          checked={entity.mesh.castShadow}
          onChange={(v) => updateEntity(entity.id, { mesh: { ...entity.mesh, castShadow: v } })}
        />
      </div>
      <div className="prop-row">
        <span className="prop-label">Receive shadow</span>
        <Toggle
          label=""
          checked={entity.mesh.receiveShadow}
          onChange={(v) => updateEntity(entity.id, { mesh: { ...entity.mesh, receiveShadow: v } })}
        />
      </div>
      {['sphere', 'cylinder', 'cone', 'torus', 'capsule', 'disc'].includes(entity.mesh.primitive) && (
        <NumberField
          label="Segments"
          value={entity.mesh.segments ?? 32}
          min={4}
          max={256}
          step={1}
          precision={0}
          onChange={(v) => updateEntity(entity.id, { mesh: { ...entity.mesh, segments: Math.round(v) } })}
        />
      )}
      <button className="btn sm block" onClick={() => engine?.frameSelection()}>
        <Icon.Focus size={12} /> Frame in viewport
      </button>
    </Section>
  );
}

function MaterialSection({ entity, material }: { entity: Entity; material: MaterialComponent }) {
  const updateMaterial = useEditor((s) => s.updateMaterial);
  const assets = useEditor((s) => s.doc.assets);
  const textures = assets.filter((a) => a.kind === 'texture' || a.kind === 'hdr');

  const setTex = (slot: 'albedo' | 'normal' | 'orm' | 'emissive', assetId: string) => {
    updateMaterial(entity.id, {
      textures: { ...material.textures, [slot]: assetId || undefined },
    });
  };

  return (
    <Section title="Material" id="section-material">
      <div className="row-between">
        <span className="chip mono">{material.name}</span>
        <button
          className="btn xs ghost"
          title="Open in material editor"
          onClick={() => useEditor.getState().setRightTab('material')}
        >
          <Icon.Palette size={11} /> Edit
        </button>
      </div>
      <ColorField label="Base color" value={material.baseColor} onChange={(v) => updateMaterial(entity.id, { baseColor: v })} />
      <SliderField label="Metallic" value={material.metallic} onChange={(v) => updateMaterial(entity.id, { metallic: v })} />
      <SliderField label="Roughness" value={material.roughness} onChange={(v) => updateMaterial(entity.id, { roughness: v })} />
      <ColorField
        label="Emissive"
        value={material.emissive}
        onChange={(v) => updateMaterial(entity.id, { emissive: v })}
      />
      <SliderField
        label="Emissive strength"
        value={material.emissiveIntensity}
        min={0}
        max={10}
        step={0.05}
        onChange={(v) => updateMaterial(entity.id, { emissiveIntensity: v })}
      />
      <SliderField
        label="Opacity"
        value={material.opacity}
        onChange={(v) => updateMaterial(entity.id, { opacity: v, alphaMode: v < 1 ? 'BLEND' : 'OPAQUE' })}
      />
      <SelectField
        label="Alpha mode"
        value={material.alphaMode}
        options={[
          { value: 'OPAQUE', label: 'Opaque' },
          { value: 'MASK', label: 'Alpha test' },
          { value: 'BLEND', label: 'Blend' },
        ]}
        onChange={(v) => updateMaterial(entity.id, { alphaMode: v })}
      />
      <SliderField
        label="Bump strength"
        value={material.bumpStrength}
        min={0}
        max={3}
        onChange={(v) => updateMaterial(entity.id, { bumpStrength: v })}
      />
      <SliderField
        label="Parallax"
        value={material.parallaxScale}
        min={0}
        max={1}
        onChange={(v) => updateMaterial(entity.id, { parallaxScale: v })}
      />
      <Checkbox label="Wireframe" checked={material.wireframe} onChange={(v) => updateMaterial(entity.id, { wireframe: v })} />
      <div className="prop-row">
        <span className="prop-label">Tiling</span>
        <div className="vec3" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <NumberField value={material.uvScale[0]} min={0.01} step={0.1} onChange={(v) => updateMaterial(entity.id, { uvScale: [v, material.uvScale[1]] })} title="U tiling" />
          <NumberField value={material.uvScale[1]} min={0.01} step={0.1} onChange={(v) => updateMaterial(entity.id, { uvScale: [material.uvScale[0], v] })} title="V tiling" />
        </div>
      </div>
      <hr className="hr" />
      <div className="eyebrow">Texture maps</div>
      {(['albedo', 'normal', 'orm', 'emissive'] as const).map((slot) => (
        <div className="prop-row" key={slot}>
          <span className="prop-label">{slot === 'orm' ? 'ORM' : slot}</span>
          <select
            className="select"
            aria-label={`${slot} texture`}
            data-prop={`texture.${slot}`}
            value={material.textures[slot] ?? ''}
            onChange={(e) => setTex(slot, e.target.value)}
          >
            <option value="">— none —</option>
            {textures.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
      ))}
      {textures.length === 0 && (
        <p className="dim" style={{ margin: 0, fontSize: 10.5 }}>
          Import PNG / JPEG / WebP / KTX2 textures from the Asset browser to map them here.
        </p>
      )}
    </Section>
  );
}

function LightSection({ entity }: { entity: Entity }) {
  const updateEntity = useEditor((s) => s.updateEntity);
  const light = entity.light!;
  const set = (patch: Partial<typeof light>) => updateEntity(entity.id, { light: { ...light, ...patch } });
  return (
    <Section title={`Light (${light.type})`} id="section-light">
      <ColorField label="Color" value={light.color} onChange={(v) => set({ color: v })} />
      <SliderField label="Intensity" value={light.intensity} min={0} max={light.type === 'directional' ? 10 : 400} step={0.05} onChange={(v) => set({ intensity: v })} />
      {light.type !== 'directional' && light.type !== 'hemispheric' && (
        <SliderField label="Range" value={light.range} min={1} max={200} step={1} onChange={(v) => set({ range: v })} />
      )}
      {light.type === 'spot' && (
        <>
          <SliderField label="Cone angle" value={light.angle} min={0.05} max={1.55} step={0.01} onChange={(v) => set({ angle: v })} />
          <SliderField label="Penumbra" value={light.penumbra} onChange={(v) => set({ penumbra: v })} />
        </>
      )}
      <div className="prop-row">
        <span className="prop-label">Cast shadow</span>
        <Toggle label="" checked={light.castShadow} onChange={(v) => set({ castShadow: v })} />
      </div>
      <SelectField
        label="Shadow map"
        value={String(light.shadowMapSize)}
        options={[
          { value: '512', label: '512 px' },
          { value: '1024', label: '1024 px' },
          { value: '2048', label: '2048 px' },
          { value: '4096', label: '4096 px' },
        ]}
        onChange={(v) => set({ shadowMapSize: Number(v) })}
      />
    </Section>
  );
}

function PhysicsSection({ entity }: { entity: Entity }) {
  const updateEntity = useEditor((s) => s.updateEntity);
  const { engine } = useEngine();
  const status = engine?.physics.getStatus();
  const physics = entity.physics;
  if (!physics) {
    return (
      <Section title="Physics" defaultOpen>
        <p className="dim" style={{ margin: 0, fontSize: 10.5 }}>
          No physics body on this object.
        </p>
        <button
          className="btn sm block"
          onClick={() =>
            updateEntity(entity.id, {
              physics: {
                enabled: true, bodyType: 'dynamic', shape: 'box', mass: 10, friction: 0.6, restitution: 0.1,
                linearDamping: 0.05, angularDamping: 0.1, gravityScale: 1,
                halfExtents: [0.5, 0.5, 0.5], isTrigger: false, lockRotation: false,
              },
            })
          }
        >
          <Icon.Physics size={12} /> Add rigid body
        </button>
      </Section>
    );
  }
  const set = (patch: Partial<typeof physics>) => updateEntity(entity.id, { physics: { ...physics, ...patch } });

  return (
    <Section title="Physics" id="section-physics">
      <div className="row-between">
        <span className="chip mono">Havok · {status?.engine ?? 'WASM'}</span>
        <span className={`chip ${status?.status === 'ready' ? 'ok' : status?.status === 'failed' ? 'danger' : ''}`}>
          {status?.status ?? 'idle'}
        </span>
      </div>
      <SelectField
        label="Body type"
        value={physics.bodyType}
        options={[
          { value: 'dynamic', label: 'Dynamic' },
          { value: 'fixed', label: 'Static' },
          { value: 'kinematic', label: 'Kinematic' },
        ]}
        onChange={(v) => set({ bodyType: v })}
      />
      <SelectField
        label="Collider"
        value={physics.shape}
        options={[
          { value: 'box', label: 'Box' },
          { value: 'sphere', label: 'Sphere' },
          { value: 'capsule', label: 'Capsule' },
          { value: 'cylinder', label: 'Cylinder' },
          { value: 'trimesh', label: 'Mesh (trimesh)' },
          { value: 'none', label: 'None' },
        ]}
        onChange={(v) => set({ shape: v })}
      />
      {physics.bodyType === 'dynamic' && (
        <SliderField label="Mass (kg)" value={physics.mass} min={0.1} max={500} step={0.1} onChange={(v) => set({ mass: v })} />
      )}
      <SliderField label="Friction" value={physics.friction} min={0} max={1} onChange={(v) => set({ friction: v })} />
      <SliderField label="Restitution" value={physics.restitution} min={0} max={1} onChange={(v) => set({ restitution: v })} />
      <div className="col gap-2">
        <span className="prop-label">Half extents</span>
        <div className="vec3">
          {[0, 1, 2].map((i) => (
            <NumberField
              key={i}
              axis={(['x', 'y', 'z'] as const)[i]}
              value={physics.halfExtents[i]}
              min={0.01}
              step={0.05}
              onChange={(v) => {
                const next = [...physics.halfExtents] as Vec3;
                next[i] = v;
                set({ halfExtents: next });
              }}
            />
          ))}
        </div>
      </div>
      <Checkbox label="Trigger volume" checked={physics.isTrigger} onChange={(v) => set({ isTrigger: v })} />
      <Checkbox label="Lock rotation" checked={physics.lockRotation} onChange={(v) => set({ lockRotation: v })} />

      <hr className="hr" />
      <div className="eyebrow">Character controller</div>
      {physics.character ? (
        <>
          <SelectField
            label="Controller"
            value={physics.character.controller}
            options={[
              { value: 'firstPerson', label: 'First person' },
              { value: 'thirdPerson', label: 'Third person' },
              { value: 'orbit', label: 'Orbit' },
              { value: 'none', label: 'None' },
            ]}
            onChange={(v) => set({ character: { ...physics.character!, controller: v } })}
          />
          <SliderField label="Move speed" value={physics.character.speed} min={0.5} max={20} step={0.1} onChange={(v) => set({ character: { ...physics.character!, speed: v } })} />
          <SliderField label="Jump velocity" value={physics.character.jumpVelocity} min={0} max={20} step={0.1} onChange={(v) => set({ character: { ...physics.character!, jumpVelocity: v } })} />
          <SliderField label="Sprint multiplier" value={physics.character.sprintMultiplier} min={1} max={3} step={0.05} onChange={(v) => set({ character: { ...physics.character!, sprintMultiplier: v } })} />
          <SliderField label="Eye height" value={physics.character.eyeHeight} min={0.5} max={2.5} step={0.05} onChange={(v) => set({ character: { ...physics.character!, eyeHeight: v } })} />
        </>
      ) : (
        <button
          className="btn sm block"
          onClick={() =>
            set({
              character: { speed: 6, jumpVelocity: 7.5, sprintMultiplier: 1.8, eyeHeight: 1.65, slopeLimit: 45, controller: 'thirdPerson' },
            })
          }
        >
          <Icon.Character size={12} /> Add character controller
        </button>
      )}
    </Section>
  );
}

function WaterSection({ entity }: { entity: Entity }) {
  const updateEntity = useEditor((s) => s.updateEntity);
  const water = entity.water!;
  const set = (patch: Partial<typeof water>) => updateEntity(entity.id, { water: { ...water, ...patch } });
  return (
    <Section title="Water" defaultOpen>
      <ColorField label="Color" value={water.color} onChange={(v) => set({ color: v })} />
      <SliderField label="Wave height" value={water.waveHeight} min={0} max={2} step={0.01} onChange={(v) => set({ waveHeight: v })} />
      <SliderField label="Wave length" value={water.waveLength} min={1} max={60} step={0.5} onChange={(v) => set({ waveLength: v })} />
      <SliderField label="Wave speed" value={water.waveSpeed} min={0} max={4} step={0.05} onChange={(v) => set({ waveSpeed: v })} />
      <SliderField label="Wind force" value={water.windForce} min={0} max={60} step={0.5} onChange={(v) => set({ windForce: v })} />
      <SliderField label="Transparency" value={water.transparency} min={0.05} max={1} onChange={(v) => set({ transparency: v })} />
      <SliderField label="Visible depth" value={water.depth ?? 3} min={0.2} max={20} step={0.1} format={(v) => `${v.toFixed(1)} m`} onChange={(v) => set({ depth: v })} />
      <ColorField label="Deep colour" value={water.color2 ?? water.color} onChange={(v) => set({ color2: v })} />
      <Checkbox label="Buoyancy physics (objects float)" checked={water.buoyancy !== false} onChange={(v) => set({ buoyancy: v })} />
      {water.buoyancy !== false && (
        <>
          <SliderField label="Fluid density" value={water.density ?? 1000} min={200} max={2000} step={5} format={(v) => `${v.toFixed(0)} kg/m³`} onChange={(v) => set({ density: v })} />
          <SliderField label="Water drag" value={water.drag ?? 2.4} min={0} max={12} step={0.1} onChange={(v) => set({ drag: v })} />
        </>
      )}
      <Checkbox label="Splash ripples" checked={water.ripples !== false} onChange={(v) => set({ ripples: v })} />
      <span className="dim" style={{ fontSize: 10 }}>
        Density above 1000 kg/m³ makes heavy objects sink; below it, light ones bob higher.
      </span>
    </Section>
  );
}

function ParticleSection({ entity }: { entity: Entity }) {
  const updateEntity = useEditor((s) => s.updateEntity);
  const p = entity.particles!;
  const set = (patch: Partial<typeof p>) => updateEntity(entity.id, { particles: { ...p, ...patch } });
  return (
    <Section title="Particle system" defaultOpen>
      <ColorField label="Start color" value={p.color1} onChange={(v) => set({ color1: v })} />
      <ColorField label="End color" value={p.color2} onChange={(v) => set({ color2: v })} />
      <NumberField label="Emit rate" value={p.emitRate} min={0} max={5000} step={10} precision={0} onChange={(v) => set({ emitRate: v })} />
      <NumberField label="Lifetime min" value={p.minLifeTime} min={0.05} max={20} step={0.05} onChange={(v) => set({ minLifeTime: v })} />
      <NumberField label="Lifetime max" value={p.maxLifeTime} min={0.05} max={20} step={0.05} onChange={(v) => set({ maxLifeTime: v })} />
      <NumberField label="Size min" value={p.minSize} min={0.005} max={5} step={0.01} onChange={(v) => set({ minSize: v })} />
      <NumberField label="Size max" value={p.maxSize} min={0.005} max={5} step={0.01} onChange={(v) => set({ maxSize: v })} />
      <NumberField label="Speed" value={p.speed} min={0} max={40} step={0.1} onChange={(v) => set({ speed: v })} />
      <NumberField label="Gravity Y" value={p.gravity[1]} min={-60} max={60} step={0.1} onChange={(v) => set({ gravity: [p.gravity[0], v, p.gravity[2]] })} />
    </Section>
  );
}

function AudioSection({ entity }: { entity: Entity }) {
  const updateEntity = useEditor((s) => s.updateEntity);
  const assets = useEditor((s) => s.doc.assets.filter((a) => a.kind === 'audio'));
  const audio = entity.audio!;
  const set = (patch: Partial<typeof audio>) => updateEntity(entity.id, { audio: { ...audio, ...patch } });
  return (
    <Section title="Audio source">
      <div className="prop-row">
        <span className="prop-label">Clip</span>
        <select className="select" value={audio.assetId ?? ''} aria-label="Audio clip" onChange={(e) => set({ assetId: e.target.value || undefined })}>
          <option value="">— none —</option>
          {assets.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </div>
      <SliderField label="Volume" value={audio.volume} onChange={(v) => set({ volume: v })} />
      <Checkbox label="Loop" checked={audio.loop} onChange={(v) => set({ loop: v })} />
      <Checkbox label="Play on start" checked={audio.autoplay} onChange={(v) => set({ autoplay: v })} />
      <Checkbox label="3D spatial" checked={audio.spatial} onChange={(v) => set({ spatial: v })} />
    </Section>
  );
}

function ScriptsSection({ entity }: { entity: Entity }) {
  const addScript = useEditor((s) => s.addScript);
  const removeScript = useEditor((s) => s.removeScript);
  const updateScript = useEditor((s) => s.updateScript);
  const setActiveScript = useEditor((s) => s.setActiveScript);
  return (
    <Section
      title={`Scripts (${entity.scripts.length})`}
      id="section-scripts"
      actions={
        <button className="btn xs" onClick={() => addScript(entity.id)} title="Add script">
          <Icon.Plus size={10} /> Add
        </button>
      }
    >
      {entity.scripts.length === 0 && (
        <p className="dim" style={{ margin: 0, fontSize: 10.5 }}>
          Attach TypeScript behaviours. Scripts run in a sandbox during Play with a typed entity API.
        </p>
      )}
      {entity.scripts.map((script) => (
        <div key={script.id} className="card" style={{ padding: 7, background: 'var(--bg-1)' }}>
          <div className="row-between">
            <input
              className="input"
              value={script.name}
              aria-label="Script name"
              style={{ height: 22 }}
              onChange={(e) => updateScript(entity.id, script.id, { name: e.target.value }, `scrname:${script.id}`)}
            />
            <button className="icon-btn" title="Open in editor" onClick={() => setActiveScript(script.id)}>
              <Icon.Code size={12} />
            </button>
            <button className="icon-btn" title="Remove script" onClick={() => removeScript(entity.id, script.id)}>
              <Icon.Trash size={12} />
            </button>
          </div>
          <div className="row gap-4" style={{ marginTop: 5, flexWrap: 'wrap' }}>
            {(['start', 'update', 'keydown'] as const).map((evt) => (
              <Checkbox
                key={evt}
                label={evt}
                checked={script.events.includes(evt)}
                onChange={(v) =>
                  updateScript(entity.id, script.id, {
                    events: v ? [...new Set([...script.events, evt])] : script.events.filter((e) => e !== evt),
                  })
                }
              />
            ))}
          </div>
        </div>
      ))}
    </Section>
  );
}
