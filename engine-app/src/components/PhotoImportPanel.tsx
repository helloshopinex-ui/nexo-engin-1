import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { useEditor } from '../state/editorStore';
import { useEngine } from '../engine/EngineProvider';
import { aiClient, AIError } from '../ai/client';
import { analysePhoto, rgbToHex } from '../engine/photo/mask';
import { buildSceneFromPhoto, readPhoto, type VisionScenePlan } from '../engine/photo/sceneFromPhoto';
import { makeSkyImage } from '../engine/photo/skyImage';
import { makeGroundTexture } from '../engine/photo/groundTexture';
import { library } from '../state/libraryStore';
import { peekPhotoRequest, subscribePhotoRequest, takePhotoRequest } from '../state/photoBus';
import { Icon } from './Icons';

/**
 * "Build a scene from a photo."
 *
 * Pipeline, in order, and every step is visible in the status line:
 *   1. shrink the photo to a working proxy (canvas, no network)
 *   2. measure it with the C++-reference mask analyser (sky, horizon, palette)
 *   3. ask the vision model for the light/ground/prop plan (this may fail — the
 *      measured half still works)
 *   4. apply: environment + grading + ground + props + camera framing.
 */
/**
 * Renders the pipeline only when it has something to show, and reports the
 * failure otherwise.
 *
 * A React child that throws during render disappears silently — the centre area
 * just stays empty, which is indistinguishable from "the feature was never
 * built". This boundary turns that into a visible message plus a console error.
 */
export class PhotoGate extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('[nexo] photo pipeline crashed during render', error);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 16 }}>
          <div className="row gap-6" style={{ color: 'var(--danger)', fontWeight: 650, marginBottom: 6 }}>
            <Icon.Warning size={14} /> The photo pipeline failed to open
          </div>
          <p className="dim" style={{ fontSize: 11, lineHeight: 1.6, margin: 0 }}>
            {this.state.error.message}
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

export function PhotoImportPanel() {
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const { engine } = useEngine();
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [plan, setPlan] = useState<VisionScenePlan | null>(null);
  const [palette, setPalette] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // A file already waiting (dropped on the viewport before this panel mounted)
    // must still be picked up: the bus is a one-slot inbox, not an event.
    const waiting = peekPhotoRequest();
    if (waiting) {
      takePhotoRequest();
      void run(waiting);
    }
    return subscribePhotoRequest((file) => {
      if (file) void run(file);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(file: File) {
    if (busy) return;
    setBusy('Reading the photo…');
    setNotes([]);
    setPlan(null);
    setPalette([]);
    try {
      const photo = await readPhoto(file);
      setPreview(photo.dataUrl);

      // 1. Measure locally — this always works, even with the AI server down.
      setBusy('Measuring sky, horizon and palette…');
      const analysis = analysePhoto(photo.data, photo.w, photo.h, 12345);

      // 2. Ask the vision model to read the light. A failure here is not fatal:
      //    the measured colours alone still produce a photo-matched scene.
      setBusy('Reading the light with the vision model…');
      let vision: VisionScenePlan | null = null;
      try {
        vision = await aiClient.sceneFromImage({
          image: photo.dataUrl,
          request: 'Describe this exact place so a 3D engine can rebuild it: time of day, sun elevation/azimuth/colour temperature, sky zenith and horizon colours, fog density and colour, ground albedo/roughness/material, a 6-colour palette, grading values, horizon height, lens, and which props (trees, rocks, houses, water…) appear and how many.',
        });
        setPlan(vision);
      } catch (err) {
        const message = err instanceof AIError ? err.message : String(err);
        log('warn', 'photo', `Vision model unavailable (${message}); using measured colours only.`);
      }

      // 3. Build and apply.
      setBusy('Building the scene…');
      // The photo's own sky becomes the dome: geometry alone can rebuild the
      // land, but the sky is what makes a render look like *that* photograph.
      let skyImage = '';
      try {
        skyImage = await makeSkyImage(photo.dataUrl, analysis.horizonY);
      } catch (err) {
        log('warn', 'photo', `Sky backdrop skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
      // The photo's ground band becomes a tiled texture (real detail on the floor
      // instead of one averaged colour), saved to the 3D library so it survives a
      // reload and can be reused on other objects.
      let groundTextureId: string | undefined;
      try {
        const groundUrl = await makeGroundTexture(photo.dataUrl, analysis.horizonY);
        if (groundUrl) {
          const blob = await (await fetch(groundUrl)).blob();
          const entry = await library.addFile(
            new File([blob], `${file.name.replace(/\.[^.]+$/, '')} — ground.jpg`, { type: 'image/jpeg' }),
            'photo',
          );
          if (entry) {
            groundTextureId = entry.id;
            // The renderer resolves texture asset ids through `doc.assets`, so the
            // record has to be projected onto the document as well as the library.
            useEditor.getState().update('Photo ground texture', (doc) => {
              if (!doc.assets.some((a) => a.id === entry.id)) {
                doc.assets.push({ ...entry, url: groundUrl });
              }
            });
          }
        }
      } catch (err) {
        log('warn', 'photo', `Ground texture skipped: ${err instanceof Error ? err.message : String(err)}`);
      }

      const store = useEditor.getState();
      const result = buildSceneFromPhoto(store.doc, analysis, vision, 12345, groundTextureId);
      store.update('Build scene from photo', (doc) => {
        doc.environment = { ...doc.environment, ...result.environment, skyImage };
        // The starter demo props are a stage, not part of the photograph: with the
        // photo's sky, land and props in place they read as objects floating in a
        // landscape that never had them. Hide (not delete) the ones the rebuild
        // does not own, so the user can bring them back from the hierarchy.
        for (const e of doc.entities) {
          if (result.entities.some((r) => r.id === e.id)) continue;
          if (e.id === result.recolor?.entityId) continue;
          if (['box', 'sphere', 'torus', 'cylinder'].includes(e.mesh?.primitive ?? '') && e.visible) {
            e.visible = false;
            e.tags = [...(e.tags ?? []), 'hidden-by-photo'];
          }
        }
        if (result.recolor) {
          const ground = doc.entities.find((e) => e.id === result.recolor!.entityId);
          if (ground) ground.material = result.recolor.material;
        }
        // Dedupe by id: a result may carry an entity the document already has
        // (a recoloured floor), and pushing it twice produces duplicate ids.
        const known = new Set(doc.entities.map((e) => e.id));
        doc.entities.push(...result.entities.filter((e) => !known.has(e.id)));
        // Materials the rebuild authored (measured vegetation colours, the photo
        // floor and land) have to be in the document for the renderer to find
        // them; an unregistered material silently falls back to the palette.
        // Measured prop colours: the palette entries the compound builder looks up
        // by name are re-coloured in place, so every tree/bush in the rebuild uses
        // the photograph's own foliage and bark.
        for (const override of result.paletteOverrides ?? []) {
          for (const base of doc.materials) {
            if (!override.names.includes(base.name)) continue;
            base.baseColor = override.baseColor;
            base.roughness = override.roughness;
          }
        }
        for (const mat of result.materials ?? []) {
          if (!doc.materials.some((m) => m.id === mat.id)) doc.materials.push(mat);
        }
        if (result.recolor && !doc.materials.some((m) => m.id === result.recolor!.material.id)) {
          doc.materials.push(result.recolor.material);
        }
      });
      setNotes([
        ...result.notes,
        ...(skyImage ? ['Painted the sky dome with the photo’s own sky band, so the horizon is the photographed one.'] : []),
        ...(groundTextureId ? ['Tiled the photo’s near ground into the floor and the ridge materials (saved to the library).'] : []),
      ]);
      setPalette(result.palette.map((c) => rgbToHex(c)));

      // 4. Frame the result exactly like the photo (horizon height + direction).
      if (engine?.camera) {
        const cam = engine.camera;
        cam.setTarget(new Vector3(...result.camera.target));
        cam.radius = result.camera.radius;
        cam.alpha = result.camera.alpha;
        cam.beta = result.camera.beta;
      }
      useEditor.getState().setBottomTab('console');
      log('info', 'photo', `Scene built from ${file.name}: ${result.entities.length} objects, ${vision?.provider ?? 'local'} plan.`);
      toast('Scene built from photo', 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log('error', 'photo', `Photo import failed: ${message}`);
      toast(`Photo import failed: ${message}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="col gap-6" style={{ padding: 10 }} data-testid="photo-import">
      <div className="row gap-6">
        <div className="grow">
          <div style={{ fontSize: 12, fontWeight: 650 }}>Scene from a photo</div>
          <div className="dim" style={{ fontSize: 10.5, lineHeight: 1.5 }}>
            Drop a reference photo. The engine measures its sky, horizon and palette, reads its light,
            and rebuilds the land, sun and grading to match.
          </div>
        </div>
      </div>

      <div
        className="card"
        style={{
          borderStyle: 'dashed', padding: 14, textAlign: 'center', cursor: busy ? 'progress' : 'pointer',
          background: preview ? 'var(--bg-1)' : undefined,
        }}
        onClick={() => !busy && inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files?.[0];
          if (file) void run(file);
        }}
      >
        {preview ? (
          <img src={preview} alt="Reference photo" style={{ maxHeight: 120, maxWidth: '100%', borderRadius: 4 }} />
        ) : (
          <div className="col gap-4" style={{ alignItems: 'center' }}>
            <Icon.Image size={20} style={{ color: 'var(--text-4)' }} />
            <span style={{ fontSize: 11 }}>Click or drop a photo here</span>
          </div>
        )}
        {busy && (
          <div className="row gap-4" style={{ justifyContent: 'center', marginTop: 8, fontSize: 10.5 }}>
            <span className="spinner" /> {busy}
          </div>
        )}
      </div>
      <input
        ref={inputRef} type="file" accept="image/*" style={{ display: 'none' }} aria-label="Reference photo"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void run(file);
        }}
      />

      {notes.length > 0 && (
        <div className="col gap-2" style={{ fontSize: 10.5, lineHeight: 1.5 }}>
          {notes.map((note, i) => (
            <div key={i} className="dim">· {note}</div>
          ))}
        </div>
      )}

      {palette.length > 0 && (
        <div className="col gap-2" style={{ fontSize: 10.5 }}>
          <div className="row gap-4" style={{ flexWrap: 'wrap' }}>
            {palette.slice(0, 6).map((hex, i) => (
              <span
                key={i} title={hex}
                style={{ width: 16, height: 16, borderRadius: 3, background: hex, border: '1px solid var(--line)' }}
              />
            ))}
          </div>
          {plan && (
            <div className="dim">
              Sun {Math.round(plan.sun?.elevation ?? 0)}° · {Math.round(plan.sun?.kelvin ?? 5500)}K ·{' '}
              {plan.weather ?? 'clear'} · confidence {Math.round((plan.confidence ?? 0) * 100)}%
            </div>
          )}
        </div>
      )}
    </div>
  );
}
