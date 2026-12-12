/**
 * Library model previews.
 *
 * The library is a *visual* storage: a card shows the model itself, not a file
 * name. So every uploaded model gets a thumbnail rendered from its own geometry:
 *
 *   bytes → SceneLoader (into a throwaway scene) → frame the bounding box →
 *   orthographic-ish 3/4 view → JPEG data URL.
 *
 * Nothing leaves the browser, no network, no worker: the loader runs on the
 * offscreen engine, renders one frame and disposes everything. A GLB with
 * textures gets its textures; one without gets the engine's neutral studio light
 * so its silhouette reads.
 *
 * Failure is expected for formats Babylon cannot parse without extra loaders
 * (FBX, DAE, 3DS, STL). For those the caller falls back to a kind icon — a card
 * that lies about what it holds is worse than a card with an icon.
 */
import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import '@babylonjs/core/Loading/Plugins/babylonFileLoader';
import '@babylonjs/loaders/glTF';

const SIZE = 1024;

/** One reusable offscreen engine: creating a WebGL context per upload is wasteful. */
let cached: { engine: Engine; canvas: HTMLCanvasElement } | null = null;

function makeEngine(): { engine: Engine; canvas: HTMLCanvasElement } | null {
  if (cached) return cached;
  try {
    const canvas = document.createElement('canvas');
    const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: false }, true);
    cached = { engine, canvas };
    return cached;
  } catch (err) {
    console.warn('[nexo] no offscreen renderer for library previews', err);
    return null;
  }
}

/** Diagnostic hook: the last preview attempt, readable from the QA harness. */
export const modelPreviewDebug: { lastError: string | null; rendered: number } = {
  lastError: null,
  rendered: 0,
};

export interface ModelPreviewResult {
  /** JPEG data URL, or null when the format could not be parsed. */
  image: string | null;
  /** Triangle count of the model (shown on the card), when known. */
  triangles: number;
  /** Bounding-box size, useful as a hint beside the preview. */
  size: [number, number, number];
}

/**
 * Renders a thumbnail of a model file.
 *
 * `name` is only used to pick the loader (its extension); the result never
 * depends on it, so an unnamed upload previews exactly like a named one.
 */
export async function renderModelPreview(file: File): Promise<ModelPreviewResult> {
  const context = makeEngine();
  if (!context) {
    modelPreviewDebug.lastError = 'no offscreen WebGL engine';
    return { image: null, triangles: 0, size: [0, 0, 0] };
  }
  const { engine } = context;
  engine.setSize(SIZE, SIZE);

  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.105, 0.113, 0.129, 1); // --bg-1, so the card is seamless
  const camera = new ArcRotateCamera('preview', -Math.PI / 3, Math.PI / 3.1, 4, Vector3.Zero(), scene);
  camera.minZ = 0.01;
  camera.maxZ = 500;
  camera.fov = 0.62;
  const key = new DirectionalLight('preview-key', new Vector3(-0.6, -1, 0.7), scene);
  key.intensity = 2.4;
  key.diffuse = new Color3(1, 0.98, 0.94);
  const fill = new HemisphericLight('preview-fill', new Vector3(0, 1, 0), scene);
  fill.intensity = 0.85;
  fill.diffuse = new Color3(0.72, 0.78, 0.9);
  fill.groundColor = new Color3(0.24, 0.23, 0.22);

  const url = URL.createObjectURL(file);
  const ext = (file.name.split('.').pop() ?? 'glb').toLowerCase();
  try {
    const result = await SceneLoader.ImportMeshAsync('', url, '', scene, undefined, `.${ext}`);
    const meshes = result.meshes.filter((m: AbstractMesh) => m.getTotalVertices() > 0);
    if (!meshes.length) return { image: null, triangles: 0, size: [0, 0, 0] };

    // Frame the real bounds: (min + max) / 2 as the pivot, the diagonal as radius.
    let min = new Vector3(Infinity, Infinity, Infinity);
    let max = new Vector3(-Infinity, -Infinity, -Infinity);
    let triangles = 0;
    for (const mesh of meshes) {
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo(true, true);
      const box = mesh.getBoundingInfo().boundingBox;
      min = Vector3.Minimize(min, box.minimumWorld);
      max = Vector3.Maximize(max, box.maximumWorld);
      triangles += mesh.getTotalIndices() / 3;
    }
    const centre = min.add(max).scale(0.5);
    const span = max.subtract(min);
    // Fit the bounding sphere into the vertical FOV with a small margin: framing by
    // "diagonal × constant" left a thumbnail that was mostly empty background.
    const radius = Math.max(0.01, span.length() / 2);
    camera.setTarget(centre);
    camera.radius = (radius / Math.sin(camera.fov / 2)) * 1.06;
    camera.alpha = -Math.PI / 3;
    camera.beta = Math.PI / 3.1;

    // Pump frames until the scene reports ready, then read the pixels back.
    // One `render()` is not enough: on a software rasteriser the material shaders
    // are still compiling on the first pass, so the frame comes out as the clear
    // colour (a blank card that silently claims the model has no shape).
    for (let i = 0; i < 90; i++) {
      scene.render();
      if (scene.isReady()) break;
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    // A couple of settled frames so the ready frame is the one that is captured.
    scene.render();
    scene.render();
    const image = engine.getRenderingCanvas()?.toDataURL('image/jpeg', 0.92) ?? null;
    modelPreviewDebug.rendered += 1;
    modelPreviewDebug.lastError = null;
    return {
      image,
      triangles: Math.round(triangles),
      size: [span.x, span.y, span.z],
    };
  } catch (err) {
    modelPreviewDebug.lastError = err instanceof Error ? err.message : String(err);
    console.warn('[nexo] model preview failed', file.name, err);
    return { image: null, triangles: 0, size: [0, 0, 0] };
  } finally {
    scene.dispose();
    URL.revokeObjectURL(url);
  }
}
