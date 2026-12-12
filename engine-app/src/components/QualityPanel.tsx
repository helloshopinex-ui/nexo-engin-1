import { Checkbox, SelectField, SliderField } from './ui';
import type { EngineBootInfo } from '../engine/RenderingManager';
import type { RendererSettings } from '../engine/types';
import { formatBytes } from '../engine/math';

/** Shared graphics settings block used by the Settings modal. */
export function QualityPanel({
  renderer, onChange, bootInfo, onApplyQuality,
}: {
  renderer: RendererSettings;
  onChange: (patch: Partial<RendererSettings>) => void;
  bootInfo: EngineBootInfo | null;
  onApplyQuality: () => void;
}) {
  const caps = bootInfo?.capabilities;
  return (
    <div className="col gap-12">
      <div className="card" style={{ padding: 10, background: 'var(--bg-1)' }}>
        <div className="eyebrow" style={{ marginBottom: 6 }}>Detected hardware</div>
        {[
          ['Backend', bootInfo?.backend?.toUpperCase() ?? '—'],
          ['GPU', caps?.gpu.renderer ?? '—'],
          ['Tier', caps?.gpu.tier ?? '—'],
          ['Suggested preset', caps?.suggestedQuality ?? '—'],
          ['WebGPU', caps?.webgpu ? 'yes' : 'no'],
          ['WEBGL2', caps?.webgl2 ? 'yes' : 'no'],
          ['Cores / memory', caps ? `${caps.hardwareConcurrency} cores · ${caps.deviceMemoryGB} GB` : '—'],
          ['Max texture', caps ? `${caps.maxTextureSize}px` : '—'],
          ['Storage quota', caps?.storageEstimate ? formatBytes(caps.storageEstimate.quota) : '—'],
        ].map(([k, v]) => (
          <div className="row-between" key={k} style={{ padding: '1px 0' }}>
            <span className="dim" style={{ fontSize: 11 }}>{k}</span>
            <span className="mono" style={{ fontSize: 10.5 }}>{v}</span>
          </div>
        ))}
        {caps && caps.suggestedQuality !== renderer.quality && (
          <button className="btn xs" style={{ marginTop: 8 }} onClick={() => onChange({ quality: caps.suggestedQuality })}>
            Use suggested preset ({caps.suggestedQuality})
          </button>
        )}
      </div>

      <SelectField
        label="Quality preset"
        value={renderer.quality}
        options={[
          { value: 'low', label: 'Low — integrated / mobile' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
          { value: 'ultra', label: 'Ultra — MSAA + SSR' },
        ]}
        onChange={(v) => onChange({ quality: v })}
      />
      <SelectField
        label="Rendering backend"
        value={renderer.mode}
        options={[
          { value: 'auto', label: 'Auto (WebGPU, fallback WebGL2)' },
          { value: 'webgpu', label: 'Force WebGPU' },
          { value: 'webgl2', label: 'Force WebGL2' },
        ]}
        onChange={(v) => onChange({ mode: v })}
      />
      <SliderField
        label="Resolution scale"
        value={renderer.resolutionScale}
        min={0.35}
        max={1.5}
        step={0.05}
        format={(v) => `${Math.round(v * 100)}%`}
        onChange={(v) => onChange({ resolutionScale: v })}
      />
      <Checkbox label="Dynamic resolution" checked={renderer.dynamicResolution} onChange={(v) => onChange({ dynamicResolution: v })} />
      <Checkbox label="Frustum culling" checked={renderer.frustumCulling} onChange={(v) => onChange({ frustumCulling: v })} />
      <Checkbox label="Occlusion culling" checked={renderer.occlusionCulling} onChange={(v) => onChange({ occlusionCulling: v })} />
      <Checkbox label="GPU instancing" checked={renderer.instancing} onChange={(v) => onChange({ instancing: v })} />
      <Checkbox label="Texture streaming" checked={renderer.textureStreaming} onChange={(v) => onChange({ textureStreaming: v })} />
      <Checkbox label="Background rendering suspension" checked={renderer.backgroundSuspension} onChange={(v) => onChange({ backgroundSuspension: v })} />
      <SelectField
        label="Max texture size"
        value={String(renderer.maxTextureSize)}
        options={[
          { value: '1024', label: '1024 px' },
          { value: '2048', label: '2048 px' },
          { value: '4096', label: '4096 px (4K)' },
          { value: '8192', label: '8192 px (8K)' },
        ]}
        onChange={(v) => onChange({ maxTextureSize: Number(v) as 1024 | 2048 | 4096 | 8192 })}
      />
      <SliderField
        label="LOD bias"
        value={renderer.lodBias}
        min={0.4}
        max={1.6}
        step={0.05}
        onChange={(v) => onChange({ lodBias: v })}
      />
      <button className="btn primary sm" onClick={onApplyQuality}>Apply graphics settings</button>
    </div>
  );
}
