import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { EnvironmentPanel } from './EnvironmentPanel';
import { QualityPanel } from './QualityPanel';
import { Icon } from './Icons';

/**
 * World panel.
 *
 * Wraps the recovered environment + quality editors (sky, time of day, weather,
 * fog, tone mapping, post FX and the renderer presets) in the right dock header
 * used by the current shell.
 */
export function WorldPanel() {
  const env = useEditor((s) => s.doc.environment);
  const renderer = useEditor((s) => s.doc.renderer);
  const updateRenderer = useEditor((s) => s.updateRenderer);
  const updateEnvironment = useEditor((s) => s.updateEnvironment);
  const featureStatus = useEditor((s) => s.featureStatus);
  const { engine, bootInfo } = useEngine();

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="panel-head">
        <Icon.Sun size={12} />
        <span className="panel-title">World &amp; rendering</span>
        <div className="grow" />
        <span className="chip mono">{bootInfo?.backend.toUpperCase() ?? '—'}</span>
        <span className="chip" title={bootInfo?.adapterInfo ?? ''}>{env.weather}</span>
      </div>
      <div className="panel-body">
        <EnvironmentPanel />
        <div className="section">
          <div className="section-head"><span className="eyebrow">Renderer</span></div>
          <div className="section-content">
            <QualityPanel
              renderer={renderer}
              onChange={(patch) => {
                updateRenderer(patch);
                if (patch.quality) engine?.applyQuality(patch.quality, 'manual');
                if (typeof patch.resolutionScale === 'number') engine?.setRenderScale(patch.resolutionScale, false);
              }}
              bootInfo={bootInfo}
              onApplyQuality={() => {
                updateRenderer({ quality: renderer.quality });
                engine?.applyQuality(renderer.quality, 'manual');
              }}
            />
          </div>
        </div>
        {featureStatus.length > 0 && (
          <div className="section">
            <div className="section-head"><span className="eyebrow">Active features</span></div>
            <div className="section-content">
              {featureStatus.map((f) => (
                <div key={f.key} className="row-between" style={{ fontSize: 10.5 }}>
                  <span className="row gap-4">
                    <span className={`dot ${f.active ? 'ok' : 'warn'}`} />
                    {f.label}
                    {f.experimental && <span className="chip warn" style={{ height: 14, fontSize: 8.5 }}>experimental</span>}
                  </span>
                  <span className="dim truncate" style={{ maxWidth: 150 }} title={f.note}>{f.note}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="status-line" style={{ padding: '8px 10px' }}>
          <span className="dot ok" /> time {env.timeOfDay.toFixed(1)}h · exposure {env.exposure.toFixed(2)} · fog {env.fogDensity.toFixed(3)}
          <button className="btn ghost xs" onClick={() => updateEnvironment({ timeOfDay: 10.5, exposure: 1, fogDensity: 0.014 })}>reset</button>
        </div>
      </div>
    </div>
  );
}
