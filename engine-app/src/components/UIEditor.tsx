import { useState } from 'react';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { ColorField, NumberField, SelectField, Toggle } from './ui';
import { uid } from '../engine/ids';
import { CenterHeader } from './ShaderGraphEditor';
import type { UIElement, UIScreen } from '../engine/types';

/**
 * HUD / game-UI designer.
 *
 * Screens hold absolutely positioned elements in a 1280×720 design space; the
 * player scales them to the viewport. The same data drives the editor overlay and
 * the exported `index.html` HUD, so what you position here ships unchanged.
 */
export function UIEditor() {
  const screens = useEditor((s) => s.doc.game.uiScreens);
  const update = useEditor((s) => s.update);
  const setCenterMode = useEditor((s) => s.setCenterMode);
  const log = useEditor((s) => s.log);
  const [activeScreen, setActiveScreen] = useState(screens[0]?.id ?? '');
  const [selected, setSelected] = useState<string | null>(null);

  const screen = screens.find((s) => s.id === activeScreen) ?? screens[0] ?? null;

  const patchScreen = (next: Partial<UIScreen>) => {
    if (!screen) return;
    update('Edit HUD screen', (doc) => {
      const idx = doc.game.uiScreens.findIndex((s) => s.id === screen.id);
      if (idx >= 0) doc.game.uiScreens[idx] = { ...doc.game.uiScreens[idx], ...next };
    }, `ui:${screen.id}`);
  };

  const addScreen = () => {
    const next: UIScreen = { id: uid('ui'), name: `HUD ${screens.length + 1}`, elements: [] };
    update('Add HUD screen', (doc) => { doc.game.uiScreens.push(next); });
    setActiveScreen(next.id);
    log('info', 'ui', `Created ${next.name}`);
  };

  const addElement = (kind: UIElement['kind']) => {
    if (!screen) return;
    const el: UIElement = {
      id: uid('el'),
      kind,
      text: kind === 'button' ? 'Button' : kind === 'label' ? 'Label' : '',
      x: 520, y: 300, width: kind === 'progressBar' ? 240 : 200, height: kind === 'progressBar' ? 12 : 44,
      color: '#e7ebf3', fontSize: 18, anchor: 'center',
    };
    patchScreen({ elements: [...screen.elements, el] });
    setSelected(el.id);
  };

  const el = screen?.elements.find((e) => e.id === selected) ?? null;
  const patchEl = (next: Partial<UIElement>) => {
    if (!screen || !el) return;
    patchScreen({ elements: screen.elements.map((e) => (e.id === el.id ? { ...e, ...next } : e)) });
  };

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <CenterHeader title="HUD designer" onClose={() => setCenterMode('scene')}>
        <select className="select" style={{ width: 150, height: 22 }} aria-label="HUD screen" value={screen?.id ?? ''} onChange={(e) => setActiveScreen(e.target.value)}>
          {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button className="btn xs" onClick={addScreen}><Icon.Plus size={10} /> Screen</button>
        <button className="btn xs" onClick={() => addElement('label')} disabled={!screen}><Icon.Plus size={10} /> Label</button>
        <button className="btn xs" onClick={() => addElement('button')} disabled={!screen}><Icon.Plus size={10} /> Button</button>
        <button className="btn xs" onClick={() => addElement('progressBar')} disabled={!screen}><Icon.Plus size={10} /> Bar</button>
      </CenterHeader>

      <div className="row" style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, minWidth: 0, display: 'grid', placeItems: 'center', padding: 18, background: 'var(--bg-0)' }}>
          {screen ? (
            <div
              className="hud-canvas"
              style={{ position: 'relative', width: '100%', maxWidth: 900, aspectRatio: '16 / 9', border: '1px solid var(--line-strong)', borderRadius: 6, overflow: 'hidden' }}
              onClick={() => setSelected(null)}
            >
              <div style={{ position: 'absolute', left: '50%', top: '50%', width: 1, height: '100%', background: 'rgba(255,255,255,0.06)', transform: 'translate(-50%,-50%)' }} />
              <div style={{ position: 'absolute', left: 0, top: '50%', height: 1, width: '100%', background: 'rgba(255,255,255,0.06)' }} />
              {screen.elements.map((item) => (
                <div
                  key={item.id}
                  onClick={(e) => { e.stopPropagation(); setSelected(item.id); }}
                  style={{
                    position: 'absolute',
                    left: `${(item.x / 1280) * 100}%`,
                    top: `${(item.y / 720) * 100}%`,
                    width: `${(item.width / 1280) * 100}%`,
                    height: `${(item.height / 720) * 100}%`,
                    border: selected === item.id ? '1px solid var(--accent)' : '1px dashed rgba(140,160,190,0.28)',
                    borderRadius: item.kind === 'progressBar' ? 6 : 4,
                    background: item.kind === 'panel' ? 'rgba(20,26,36,0.72)' : item.kind === 'progressBar' ? 'rgba(255,255,255,0.1)' : 'transparent',
                    color: item.color,
                    fontSize: Math.max(9, item.fontSize * 0.62),
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    cursor: 'pointer', overflow: 'hidden', whiteSpace: 'nowrap',
                  }}
                >
                  {item.kind === 'progressBar' ? (
                    <div style={{ position: 'absolute', inset: 0, width: '62%', background: item.color, opacity: 0.85, borderRadius: 6 }} />
                  ) : null}
                  {item.text}
                </div>
              ))}
              {screen.elements.length === 0 && (
                <div className="empty-state" style={{ position: 'absolute', inset: 0 }}>Empty screen — add a label, button or bar.</div>
              )}
            </div>
          ) : (
            <div className="empty-state">
              <Icon.Layers size={24} />
              <div>No HUD screens</div>
              <button className="btn sm primary" onClick={addScreen}><Icon.Plus size={11} /> Create screen</button>
            </div>
          )}
        </div>

        <div style={{ width: 258, flex: 'none', borderLeft: '1px solid var(--line)', background: 'var(--bg-1)', overflow: 'auto', padding: 10 }}>
          {el ? (
            <>
              <div className="eyebrow">Element</div>
              <SelectField label="Kind" value={el.kind}
                options={[{ value: 'label', label: 'Label' }, { value: 'button', label: 'Button' }, { value: 'progressBar', label: 'Progress bar' }, { value: 'panel', label: 'Panel' }, { value: 'image', label: 'Image' }]}
                onChange={(kind) => patchEl({ kind: kind as UIElement['kind'] })} />
              <div className="prop-row"><span className="prop-label">Text</span>
                <input className="input" value={el.text} aria-label="Element text" onChange={(e) => patchEl({ text: e.target.value })} />
              </div>
              <NumberField label="X" value={el.x} min={-200} max={1400} step={1} precision={0} onChange={(x) => patchEl({ x: Math.round(x) })} />
              <NumberField label="Y" value={el.y} min={-200} max={900} step={1} precision={0} onChange={(y) => patchEl({ y: Math.round(y) })} />
              <NumberField label="Width" value={el.width} min={4} max={1280} step={1} precision={0} onChange={(width) => patchEl({ width: Math.round(width) })} />
              <NumberField label="Height" value={el.height} min={4} max={720} step={1} precision={0} onChange={(height) => patchEl({ height: Math.round(height) })} />
              <NumberField label="Font size" value={el.fontSize} min={6} max={72} step={1} precision={0} onChange={(fontSize) => patchEl({ fontSize: Math.round(fontSize) })} />
              <div className="prop-row"><span className="prop-label">Colour</span><ColorField label="" value={hexToRgb(el.color)} onChange={([r, g, b]) => patchEl({ color: rgbToHex([r, g, b]) })} /></div>
              <SelectField label="Anchor" value={el.anchor} options={[{ value: 'topLeft', label: 'Top left' }, { value: 'center', label: 'Center' }, { value: 'bottomCenter', label: 'Bottom centre' }]}
                onChange={(anchor) => patchEl({ anchor: anchor as UIElement['anchor'] })} />
              <div className="prop-row"><span className="prop-label">Action</span>
                <input className="input" value={el.action ?? ''} placeholder="startGame()" aria-label="Element action" onChange={(e) => patchEl({ action: e.target.value })} />
              </div>
              <button className="btn xs danger" style={{ marginTop: 6 }} onClick={() => { patchScreen({ elements: screen!.elements.filter((x) => x.id !== el.id) }); setSelected(null); }}>
                <Icon.Trash size={10} /> Delete element
              </button>
            </>
          ) : (
            <>
              <div className="eyebrow">Screen</div>
              <div className="prop-row"><span className="prop-label">Name</span>
                <input className="input" value={screen?.name ?? ''} aria-label="Screen name" onChange={(e) => patchScreen({ name: e.target.value })} />
              </div>
              <div className="dim" style={{ fontSize: 10.5, marginTop: 6, lineHeight: 1.7 }}>
                {screen?.elements.length ?? 0} elements. Select an element on the canvas to edit it.
                Screens are scaled to the actual viewport at runtime, so positions stay proportional.
              </div>
              {screen && screen.elements.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <div className="eyebrow">Layers</div>
                  {screen.elements.map((item) => (
                    <button key={item.id} className={`list-item ${selected === item.id ? 'active' : ''}`} onClick={() => setSelected(item.id)}>
                      <Icon.Layers size={10} /> <span className="grow truncate">{item.text || item.kind}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          <div style={{ height: 1, background: 'var(--line)', margin: '10px 0' }} />
          <Toggle label="Show HUD while editing" checked onChange={() => undefined} />
          <p className="dim" style={{ fontSize: 10.5, margin: '8px 0 0', lineHeight: 1.7 }}>
            HUD screens ship with web exports: the player renders them as DOM on top of the canvas.
          </p>
        </div>
      </div>
    </div>
  );
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0.9, 0.92, 0.95];
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('')}`;
}
