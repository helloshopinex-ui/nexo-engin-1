/**
 * Harness — the real HTML game panel, no 3D engine.
 *
 * `HtmlGamePanel`, the stores and the console bridge are mounted exactly as the
 * editor mounts them; only the WebGL viewport is left out. On a 2 GB SwiftShader
 * box the Babylon viewport costs minutes per boot, which made the full-editor
 * suite unmeasurable — this measures the feature itself, deterministically.
 */
import { createRoot } from 'react-dom/client';
import { HtmlGamePanel } from '/src/components/HtmlGamePanel';
import { useEditor } from '/src/state/editorStore';
import { useHtmlGame } from '/src/state/htmlGameStore';
import '/src/styles/components.css';

// Expose the stores the way the editor does, so the harness is inspected with the
// same calls a QA script (or the share link) would use.
window.__nexoStore = useEditor;
window.__nexoHtml = useHtmlGame;

const root = createRoot(document.getElementById('root')!);
root.render(<HtmlGamePanel />);

// Headless Chromium throttles timers; keep a frame pulse visible to the harness.
let ticks = 0;
let last = performance.now();
let fps = 0;
const loop = () => {
  const now = performance.now();
  ticks++;
  if (now - last > 1000) {
    fps = ticks * 1000 / (now - last);
    ticks = 0;
    last = now;
  }
  const el = document.getElementById('harness-fps');
  if (el) el.textContent = `${fps.toFixed(1)} fps`;
  requestAnimationFrame(loop);
};
requestAnimationFrame(loop);
window.__harnessReady = true;
