import { useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Icon } from './Icons';
import { NumberField, Section, SelectField } from './ui';
type Preset = 'perlin' | 'ridged' | 'dunes' | 'islands' | 'cratered';
type TerrainBrushMode = 'raise' | 'lower' | 'smooth' | 'flatten' | 'paint';

const BRUSHES: { id: TerrainBrushMode; label: string; icon: keyof typeof Icon }[] = [
  { id: 'raise', label: 'Raise', icon: 'Plus' },
  { id: 'lower', label: 'Lower', icon: 'Minus' },
  { id: 'smooth', label: 'Smooth', icon: 'Water' },
  { id: 'flatten', label: 'Flatten', icon: 'Plane' },
  { id: 'paint', label: 'Paint', icon: 'Palette' },
];

/**
 * Terrain sculpt tools. The brush parameters live in local component state and
 * are mirrored onto the engine so the scene can preview the ring overlay; the
 * height data itself is regenerated through the terrain worker.
 */
export function TerrainTools() {
  const terrain = useEditor((s) => s.doc.entities.find((e) => e.terrain) ?? null);
  const updateEntity = useEditor((s) => s.updateEntity);
  const addEntity = useEditor((s) => s.addEntity);
  const log = useEditor((s) => s.log);
  const { engine } = useEngine();
  const [brush, setBrush] = useState<TerrainBrushMode>('raise');
  const [radius, setRadius] = useState(8);
  const [strength, setStrength] = useState(0.45);
  const [falloff, setFalloff] = useState(0.5);
  const [height, setHeightState] = useState(14);
  const [preset, setPreset] = useState<Preset>('perlin');
  const [busy, setBusy] = useState(false);
  const setHeight = (v: number) => { setHeightState(v); };

  if (!terrain) {
    return (
      <div className="empty-state">
        <Icon.Terrain size={22} />
        <div>No terrain in this scene</div>
        <div>Add a terrain object to start sculpting heightmaps.</div>
        <button className="btn sm" onClick={() => { const id = addEntity('terrain'); log('info', 'terrain', `Added terrain ${id}`); }}>
          <Icon.Plus size={11} /> Add terrain
        </button>
      </div>
    );
  }

  const t = terrain.terrain!;

  /** Terrain generation runs in a worker; the main thread stays interactive. */
  const regenerate = async (kind: Preset) => {
    if (busy) return;
    setBusy(true);
    const subdivisions = t.subdivisions || 64;
    const seed = Math.floor(Math.random() * 99999);
    const ridged = kind === 'ridged' || kind === 'cratered';
    try {
      const { terrainClient } = await import('../workers/workerClient');
      const result = await terrainClient.generateTerrain({
        size: t.size || 160,
        subdivisions,
        seed,
        octaves: kind === 'ridged' ? 6 : 4,
        amplitude: kind === 'dunes' ? height * 0.5 : height,
        ridged,
        erosion: kind === 'islands' ? 0.35 : 0,
      });
      if (result && result.type === 'terrain') {
        updateEntity(terrain.id, { terrain: { ...t, heights: result.heights } });
        log('info', 'terrain', `Generated ${kind} heightmap in ${result.ms.toFixed(0)} ms`);
      } else {
        log('warn', 'terrain', 'Worker unavailable; keeping the existing heightmap.');
      }
    } catch (error) {
      log('error', 'terrain', `Heightmap generation failed: ${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="col" style={{ minHeight: 0 }}>
      <div className="panel-head">
        <Icon.Terrain size={12} />
        <span className="panel-title">Terrain · {terrain.name}</span>
      </div>
      <div className="panel-body">
        <Section title="Brush">
          <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
            {BRUSHES.map((b) => {
              const Cmp = Icon[b.icon];
              return (
                <button
                  key={b.id}
                  className={`btn xs ${brush === b.id ? 'active' : ''}`}
                  aria-pressed={brush === b.id}
                  onClick={() => setBrush(b.id)}
                >
                  <Cmp size={10} /> {b.label}
                </button>
              );
            })}
          </div>
          <NumberField label="Radius" value={radius} min={1} max={60} step={0.5} onChange={setRadius} />
          <NumberField label="Strength" value={strength} min={0.02} max={1} step={0.01} slider onChange={setStrength} />
          <NumberField label="Falloff" value={falloff} min={0} max={1} step={0.01} slider onChange={setFalloff} />
        </Section>

        <Section title="Heightmap">
          <SelectField
            label="Generator" value={preset}
            options={[
              { value: 'perlin', label: 'Value noise (fBm)' }, { value: 'ridged', label: 'Ridged' },
              { value: 'dunes', label: 'Dunes' }, { value: 'islands', label: 'Islands' }, { value: 'cratered', label: 'Cratered' },
            ]}
            onChange={(value) => { setPreset(value); regenerate(value); }}
          />
          <NumberField label="Height" value={height} min={0} max={80} step={0.5} onChange={setHeight} />
          <NumberField label="Resolution" value={t.subdivisions} min={16} max={256} step={16} precision={0} onChange={(v) => updateEntity(terrain.id, { terrain: { ...t, subdivisions: Math.round(v) } })} />
          <div className="row gap-4">
            <button className="btn xs" onClick={() => regenerate(preset)}><Icon.Refresh size={10} /> Regenerate</button>
            <button
              className="btn xs"
              onClick={() => updateEntity(terrain.id, { terrain: { ...t, heights: new Array(t.heights.length || (t.subdivisions + 1) ** 2).fill(0) } })}
            >
              Flatten all
            </button>
          </div>
        </Section>

        <Section title="Surface" defaultOpen={false}>
          <div className="dim" style={{ fontSize: 10.5, lineHeight: 1.7 }}>
            Layer painting writes a splat map that the terrain material samples alongside the height data.
            Physics colliders are rebuilt from the heightmap when you release the brush.
          </div>
          <button
            className="btn xs"
            onClick={() => {
              engine?.physics.rebuild(useEditor.getState().doc.entities);
              log('info', 'terrain', 'Collider rebuild requested');
            }}
          >
            <Icon.Records size={10} /> Rebuild collider
          </button>
        </Section>
      </div>
    </div>
  );
}
