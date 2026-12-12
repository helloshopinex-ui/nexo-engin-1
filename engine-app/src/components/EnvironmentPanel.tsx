import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { Checkbox, ColorField, Section, SelectField, SliderField } from './ui';
import { Icon } from './Icons';
import { formatClock } from '../engine/math';
import type { EnvironmentSettings } from '../engine/types';
import { LIGHTING_PRESETS } from '../engine/lightingPresets';

/** Sky, lighting, post-processing, weather and quality controls. */
export function EnvironmentPanel() {
  const env = useEditor((s) => s.doc.environment);
  const updateEnvironment = useEditor((s) => s.updateEnvironment);
  const renderer = useEditor((s) => s.doc.renderer);
  const updateRenderer = useEditor((s) => s.updateRenderer);
  const featureStatus = useEditor((s) => s.featureStatus);
  const { engine } = useEngine();

  const set = (patch: Partial<EnvironmentSettings>) => updateEnvironment(patch);

  const applyPreset = (id: string) => {
    const preset = LIGHTING_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    set(preset.patch);
  };

  return (
    <div>
      <Section title="Lighting looks">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
          {LIGHTING_PRESETS.map((preset) => (
            <button
              key={preset.id}
              className="btn sm"
              title={preset.hint}
              onClick={() => applyPreset(preset.id)}
              style={{ justifyContent: 'flex-start', overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {preset.name}
            </button>
          ))}
        </div>
        <span className="dim" style={{ fontSize: 10 }}>
          Each look sets the sun, sky, fog and tone mapping together — they are physically coupled.
        </span>
      </Section>

      <Section title="Physical sun">
        <Checkbox label="Anchor the sun (else follows time of day)" checked={env.sunAnchor} onChange={(v) => set({ sunAnchor: v })} />
        {env.sunAnchor && (
          <>
            <SliderField label="Elevation" value={env.sunElevation} min={-90} max={90} step={0.5} format={(v) => `${v.toFixed(0)}°`} onChange={(v) => set({ sunElevation: v })} />
            <SliderField label="Azimuth" value={env.sunAzimuth} min={0} max={360} step={1} format={(v) => `${v.toFixed(0)}°`} onChange={(v) => set({ sunAzimuth: v })} />
          </>
        )}
        <SliderField
          label="Colour temperature"
          value={env.sunKelvin}
          min={1700}
          max={12000}
          step={100}
          format={(v) => `${v.toFixed(0)} K`}
          onChange={(v) => set({ sunKelvin: v })}
        />
        <SliderField
          label="Clear-sky illuminance"
          value={env.sunLux}
          min={10000}
          max={140000}
          step={1000}
          format={(v) => `${Math.round(v / 1000)} klux`}
          onChange={(v) => set({ sunLux: v })}
        />
        <Checkbox label="Auto exposure (camera adaptation)" checked={env.autoExposure} onChange={(v) => set({ autoExposure: v })} />
        <Checkbox label="Atmospheric sky + live HDR IBL" checked={env.atmosphericSky} onChange={(v) => set({ atmosphericSky: v })} />
      </Section>

      <Section title="Sky & time of day">
        <SelectField
          label="Sky preset"
          value={env.skybox}
          options={[
            { value: 'studio', label: 'Studio' },
            { value: 'noon', label: 'Noon' },
            { value: 'sunset', label: 'Sunset' },
            { value: 'night', label: 'Night' },
            { value: 'void', label: 'Void' },
          ]}
          onChange={(v) => set({ skybox: v })}
        />
        <SliderField
          label="Time of day"
          value={env.timeOfDay}
          min={0}
          max={24}
          step={0.05}
          format={(v) => formatClock(v)}
          onChange={(v) => set({ timeOfDay: v })}
        />
        <div className="row gap-4">
          {[
            ['Dawn', 6],
            ['Noon', 12],
            ['Dusk', 18.5],
            ['Night', 23],
          ].map(([label, hour]) => (
            <button key={label as string} className="btn xs" onClick={() => set({ timeOfDay: hour as number })}>
              {label as string}
            </button>
          ))}
        </div>
        <Checkbox label="Day / night cycle" checked={env.dayNightCycle} onChange={(v) => set({ dayNightCycle: v })} />
        {env.dayNightCycle && (
          <SliderField label="Cycle speed" value={env.dayNightSpeed} min={0.05} max={8} step={0.05} onChange={(v) => set({ dayNightSpeed: v })} />
        )}
        <SelectField
          label="Weather"
          value={env.weather}
          options={[
            { value: 'clear', label: 'Clear' },
            { value: 'cloudy', label: 'Cloudy' },
            { value: 'rain', label: 'Rain' },
            { value: 'snow', label: 'Snow' },
            { value: 'fog', label: 'Fog' },
            { value: 'storm', label: 'Storm' },
          ]}
          onChange={(v) => set({ weather: v })}
        />
        <SliderField label="Weather intensity" value={env.weatherIntensity} onChange={(v) => set({ weatherIntensity: v })} />
        <SliderField label="Wind" value={env.windStrength} onChange={(v) => set({ windStrength: v })} />
      </Section>

      <Section title="Atmosphere">
        <Checkbox label="Volumetric fog" checked={env.volumetricFog} onChange={(v) => set({ volumetricFog: v })} />
        <SliderField label="Fog density" value={env.fogDensity} min={0} max={0.06} step={0.0005} onChange={(v) => set({ fogDensity: v })} />
        <SliderField label="Height falloff" value={env.fogHeightFalloff} min={0} max={1} onChange={(v) => set({ fogHeightFalloff: v })} />
        <ColorField label="Fog colour" value={env.fogColor} onChange={(v) => set({ fogColor: v })} />
      </Section>

      <Section title="Tone mapping & colour">
        <SelectField
          label="Tone mapping"
          value={env.toneMapping}
          options={[
            { value: 'ACES', label: 'ACES Filmic' },
            { value: 'NEUTRAL', label: 'Khronos Neutral' },
            { value: 'REINHARD', label: 'Reinhard' },
            { value: 'AGX', label: 'AGX (via curves)' },
          ]}
          onChange={(v) => set({ toneMapping: v })}
        />
        <SliderField label="Exposure" value={env.exposure} min={0.1} max={4} step={0.01} onChange={(v) => set({ exposure: v })} />
        <SliderField label="Contrast" value={env.contrast} min={0.5} max={2} step={0.01} onChange={(v) => set({ contrast: v })} />
        <SliderField label="Saturation" value={env.saturation} min={0} max={2} step={0.01} onChange={(v) => set({ saturation: v })} />
        <Checkbox label="Colour grading" checked={env.colorGrading} onChange={(v) => set({ colorGrading: v })} />
      </Section>

      <Section title="Post-processing">
        <Checkbox label="Ambient occlusion (SSAO2)" checked={env.ssao} onChange={(v) => set({ ssao: v })} />
        {env.ssao && <SliderField label="AO strength" value={env.ssaoStrength} min={0} max={3} step={0.05} onChange={(v) => set({ ssaoStrength: v })} />}
        <Checkbox label="Screen-space reflections (experimental)" checked={env.ssr} onChange={(v) => set({ ssr: v })} />
        <Checkbox label="Bloom" checked={env.bloom} onChange={(v) => set({ bloom: v })} />
        {env.bloom && (
          <>
            <SliderField label="Bloom threshold" value={env.bloomThreshold} min={0} max={2} step={0.01} onChange={(v) => set({ bloomThreshold: v })} />
            <SliderField label="Bloom weight" value={env.bloomWeight} max={2} step={0.01} onChange={(v) => set({ bloomWeight: v })} />
          </>
        )}
        <Checkbox label="Depth of field" checked={env.depthOfField} onChange={(v) => set({ depthOfField: v })} />
        {env.depthOfField && (
          <>
            <SliderField label="Focal length" value={env.dofFocalLength} min={10} max={200} step={1} onChange={(v) => set({ dofFocalLength: v })} />
            <SliderField label="Aperture (f-stop)" value={env.dofAperture} min={0.7} max={16} step={0.1} onChange={(v) => set({ dofAperture: v })} />
            <SliderField label="Focus distance" value={env.dofFocusDistance} min={1} max={120} step={0.5} onChange={(v) => set({ dofFocusDistance: v })} />
          </>
        )}
        <Checkbox label="FXAA" checked={env.fxaa} onChange={(v) => set({ fxaa: v })} />
        <Checkbox label="Sharpen" checked={env.sharpen} onChange={(v) => set({ sharpen: v })} />
        <SelectField
          label="Shadow quality"
          value={String(env.shadowQuality)}
          options={[
            { value: '1024', label: '1024 px' },
            { value: '2048', label: '2048 px' },
            { value: '4096', label: '4096 px' },
          ]}
          onChange={(v) => set({ shadowQuality: Number(v) as 1024 | 2048 | 4096 })}
        />
      </Section>

      <Section title="Renderer & memory">
        <SelectField
          label="Backend"
          value={renderer.mode}
          options={[
            { value: 'auto', label: 'Auto (WebGPU → WebGL2)' },
            { value: 'webgpu', label: 'WebGPU' },
            { value: 'webgl2', label: 'WebGL2' },
          ]}
          onChange={(v) => updateRenderer({ mode: v })}
        />
        <SelectField
          label="Quality"
          value={renderer.quality}
          options={[
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'ultra', label: 'Ultra' },
          ]}
          onChange={(v) => updateRenderer({ quality: v })}
        />
        <SliderField label="Resolution scale" value={renderer.resolutionScale} min={0.35} max={1.5} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateRenderer({ resolutionScale: v })} />
        <Checkbox label="Dynamic resolution (adaptive)" checked={renderer.dynamicResolution} onChange={(v) => updateRenderer({ dynamicResolution: v })} />
        <Checkbox label="Frustum culling" checked={renderer.frustumCulling} onChange={(v) => updateRenderer({ frustumCulling: v })} />
        <Checkbox label="Occlusion culling" checked={renderer.occlusionCulling} onChange={(v) => updateRenderer({ occlusionCulling: v })} />
        <Checkbox label="GPU instancing" checked={renderer.instancing} onChange={(v) => updateRenderer({ instancing: v })} />
        <Checkbox label="Texture streaming" checked={renderer.textureStreaming} onChange={(v) => updateRenderer({ textureStreaming: v })} />
        <Checkbox label="Suspend rendering in background tabs" checked={renderer.backgroundSuspension} onChange={(v) => updateRenderer({ backgroundSuspension: v })} />
        <SelectField
          label="Max texture size"
          value={String(renderer.maxTextureSize)}
          options={[
            { value: '1024', label: '1024 px' },
            { value: '2048', label: '2048 px' },
            { value: '4096', label: '4096 px (4K)' },
            { value: '8192', label: '8192 px (8K)' },
          ]}
          onChange={(v) => updateRenderer({ maxTextureSize: Number(v) as 1024 | 2048 | 4096 | 8192 })}
        />
        <div className="row gap-4">
          <button className="btn sm" onClick={() => engine?.applyQuality(renderer.quality, 'manual re-apply')}>
            <Icon.Refresh size={11} /> Apply
          </button>
          <button className="btn sm" onClick={() => engine?.setRenderScale(1)}>Reset scale</button>
        </div>
      </Section>

      <Section title="Active render features" defaultOpen={false}>
        <div className="col gap-2">
          {featureStatus.map((f) => (
            <div key={f.key} className="row-between">
              <span className="row gap-4" style={{ fontSize: 11 }}>
                <span className={`dot ${f.active ? 'ok' : 'idle'}`} />
                {f.label}
              </span>
              <span className="dim" style={{ fontSize: 10 }}>{f.note}</span>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
