import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { Viewport } from './Viewport';
import { PhotoGate, PhotoImportPanel } from './PhotoImportPanel';
import { subscribePhotoRequest } from '../state/photoBus';
import { TopBar } from './TopBar';
import { LeftPanel } from './LeftPanel';
import { RightPanel } from './RightPanel';
import { BottomPanel } from './BottomPanel';
import { ShaderGraphEditor } from './ShaderGraphEditor';
import { ScriptEditor } from './ScriptEditor';
import { UIEditor } from './UIEditor';
import { HtmlGamePanel } from './HtmlGamePanel';
import { BlenderPanel } from '../blender/BlenderPanel';
import { Icon } from './Icons';

/**
 * The editor layout: top bar, three docks and the centre mode (scene, shader
 * graph, script, HUD, settings). Dock sizes are drag-resizable and persist in the
 * store; all panels are unmounted while collapsed so hidden work costs nothing.
 */
export function EditorShell({
  onOpenSettings,
  onOpenAgent,
  onOpenAI,
  onBackToHub,
}: {
  onOpenSettings: () => void;
  onOpenAgent: () => void;
  onOpenAI: () => void;
  onBackToHub: () => void;
}) {
  const layout = useEditor((s) => s.layout);
  const collapsed = useEditor((s) => s.collapsed);
  const setLayout = useEditor((s) => s.setLayout);
  const toggleCollapse = useEditor((s) => s.toggleCollapse);
  const centerMode = useEditor((s) => s.centerMode);
  const [drag, setDrag] = useState<{ edge: 'left' | 'right' | 'bottom'; start: number; base: number } | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);

  // A photo dropped anywhere (viewport, panel) switches the centre area to the
  // photo pipeline. The shell owns this because the pipeline panel may not be
  // mounted when the file arrives.
  useEffect(
    () =>
      // A photo dropped anywhere switches the centre area to the photo pipeline.
      // The shell owns this because the pipeline panel may not be mounted yet.
      subscribePhotoRequest((file) => {
        if (file) useEditor.getState().setCenterMode('photo');
      }),
    [],
  );

  useEffect(() => {
    const onToggle = () => toggleCollapse('bottom');
    window.addEventListener('nexo:toggle-bottom', onToggle);
    return () => window.removeEventListener('nexo:toggle-bottom', onToggle);
  }, [toggleCollapse]);

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      if (drag.edge === 'left') setLayout({ left: Math.max(180, Math.min(460, drag.base + e.clientX - drag.start)) });
      if (drag.edge === 'right') setLayout({ right: Math.max(230, Math.min(520, drag.base - (e.clientX - drag.start))) });
      if (drag.edge === 'bottom') setLayout({ bottom: Math.max(90, Math.min(window.innerHeight * 0.7, drag.base - (e.clientY - drag.start))) });
    };
    const onUp = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    document.body.style.cursor = drag.edge === 'bottom' ? 'row-resize' : 'col-resize';
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
    };
  }, [drag, setLayout]);

  return (
    <div
      className="editor-shell"
      ref={shellRef}
      style={{ ['--left-w' as string]: `${collapsed.left ? 0 : layout.left}px`, ['--right-w' as string]: `${collapsed.right ? 0 : layout.right}px` }}
    >
      <TopBar onOpenSettings={onOpenSettings} onOpenAgent={onOpenAgent} onOpenAI={onOpenAI} onBackToHub={onBackToHub} />

      <div className="dock">
        {!collapsed.left && (
          <>
            <aside className="panel-left" aria-label="Scene panel">
              <LeftPanel />
            </aside>
            <div
              className="splitter vertical"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize scene panel"
              onPointerDown={(e) => setDrag({ edge: 'left', start: e.clientX, base: layout.left })}
            />
          </>
        )}

        <main className="center-area">
          <div className="row-between" style={{ height: 26, flex: 'none', padding: '0 8px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)' }}>
            <div className="row gap-2">
              <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label={collapsed.left ? 'Expand scene panel' : 'Collapse scene panel'} onClick={() => toggleCollapse('left')}>
                <Icon.ChevronRight size={11} style={{ transform: collapsed.left ? 'none' : 'rotate(180deg)' }} />
              </button>
              {(['scene', 'photo', 'html', 'blender', 'shader', 'ui', 'script'] as const).map((mode) => (
                <button
                  key={mode}
                  className={`tab ${centerMode === mode ? 'active' : ''}`}
                  style={{ height: 20, fontSize: 10.5 }}
                  onClick={() => useEditor.getState().setCenterMode(mode)}
                >
                  {mode === 'scene' ? 'Viewport'
                    : mode === 'photo' ? 'Scene from photo'
                    : mode === 'html' ? 'HTML game'
                    : mode === 'blender' ? 'Blender'
                    : mode === 'shader' ? 'Shader graph'
                    : mode === 'ui' ? 'HUD'
                    : 'Script'}
                </button>
              ))}
            </div>
            <div className="row gap-2">
              <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label="Toggle bottom dock" onClick={() => toggleCollapse('bottom')}>
                <Icon.ChevronDown size={11} style={{ transform: collapsed.bottom ? 'rotate(180deg)' : 'none' }} />
              </button>
              <button className="icon-btn" style={{ width: 20, height: 20 }} aria-label={collapsed.right ? 'Expand inspector' : 'Collapse inspector'} onClick={() => toggleCollapse('right')}>
                <Icon.ChevronLeft size={11} style={{ transform: collapsed.right ? 'rotate(180deg)' : 'none' }} />
              </button>
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
            {/* The viewport is always mounted and always laid out. Unmounting it
                (or `display:none`) used to kill the WebGL context and made every
                later frame black; the tools below are overlays on top of it. */}
            <Viewport visible={centerMode === 'scene'} />
            {centerMode !== 'scene' && (
              <div
                style={{
                  position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                  background: 'var(--bg-0)', overflow: 'auto', zIndex: 5,
                }}
              >
                {centerMode === 'photo' && (
                  <PhotoGate>
                    <PhotoImportPanel />
                  </PhotoGate>
                )}
                {centerMode === 'html' && <HtmlGamePanel />}
                {centerMode === 'blender' && <BlenderPanel />}
                {centerMode === 'shader' && <ShaderGraphEditor />}
                {centerMode === 'script' && <ScriptEditor />}
                {centerMode === 'ui' && <UIEditor />}
              </div>
            )}
          </div>

          {!collapsed.bottom && (
            <>
              <div
                className="splitter horizontal"
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize bottom dock"
                onPointerDown={(e) => setDrag({ edge: 'bottom', start: e.clientY, base: layout.bottom })}
              />
              <div style={{ height: layout.bottom, flex: 'none', minHeight: 0 }}>
                <BottomPanel />
              </div>
            </>
          )}
        </main>

        {!collapsed.right && (
          <>
            <div
              className="splitter vertical"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize inspector"
              onPointerDown={(e) => setDrag({ edge: 'right', start: e.clientX, base: layout.right })}
            />
            <aside className="panel-right" aria-label="Inspector panel">
              <RightPanel />
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
