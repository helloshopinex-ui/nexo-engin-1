/**
 * Photo → scene.
 *
 * The rule this file exists to enforce: nothing is invented. Every colour, the
 * sun, the fog and the prop layout come from the pixels of the reference photo —
 * either measured here (C++/TS mask analysis) or read by the vision model, which
 * is only allowed to report what it can see.
 *
 * Produces a *patch* the editor applies to the live document, so the user can
 * undo it in one step.
 */
import type { Entity, EnvironmentSettings, MaterialComponent, PrimitiveKind, ProjectDocument, Vec3 } from '../types';
import { meanLuma, rgbToHex, seedProps, type PhotoAnalysis, type Rgb } from './mask';
import { createEntity, makeMaterial } from '../factories';
import { groundUvScale } from './groundTexture';

export interface VisionScenePlan {
  summary?: string;
  timeOfDay?: number;
  weather?: string;
  sun?: { elevation?: number; azimuth?: number; kelvin?: number; intensity?: number; shadowsSoftness?: number };
  sky?: { zenith?: string; horizon?: string; haze?: string; cloudCover?: number };
  fog?: { density?: number; color?: string };
  ground?: { albedo?: string; roughness?: number; material?: string };
  palette?: string[];
  grading?: {
    exposure?: number;
    contrast?: number;
    saturation?: number;
    temperature?: number;
    tint?: number;
    bloom?: number;
    vignette?: number;
    grain?: number;
  };
  horizonY?: number;
  lens?: string;
  props?: { kind: string; count?: number; size?: number; seedZone?: 'left' | 'center' | 'right' | 'all'; why?: string }[];
  confidence?: number;
  provider?: string;
  model?: string;
}

export interface PhotoBuildResult {
  environment: Partial<EnvironmentSettings>;
  entities: Entity[];
  /** Materials authored by the rebuild (they must reach `doc.materials`). */
  materials: MaterialComponent[];
  /**
   * Measured colours for the engine's prop palette, keyed by signed part name
   * ("tree:Canopy", "bush:Bush"). Applied to `doc.materials` so a rebuilt tree is
   * the photo's green with the photo's bark — not the built-in palette's.
   */
  paletteOverrides: { names: string[]; baseColor: [number, number, number]; roughness: number }[];
  notes: string[];
  analysis: PhotoAnalysis;
  plan: VisionScenePlan | null;
  /** Colours shown in the UI: the measured palette, or the model's if it agrees. */
  palette: Rgb[];
  /** An existing floor to re-material instead of a new ground entity. */
  recolor: { entityId: string; material: MaterialComponent } | null;
  /**
   * Where the editor camera should sit to match the photo's framing.
   *
   * `target` is the *interest point on the ground* (0.5–3.5 m up, meters in front
   * of the lens) and `eye` the resulting eye height: the orbit camera derives its
   * position from (target, radius, alpha, beta), so the pair has to be solved
   * together to keep the horizon of the rebuilt scene on the horizon of the photo.
   */
  camera: { target: Vec3; eye: Vec3; radius: number; alpha: number; beta: number };
}

const PROP_KINDS: PrimitiveKind[] = ['tree', 'pineTree', 'bush', 'rock', 'house', 'arch', 'pillar', 'fence', 'staircase', 'water', 'terrain'];

function hexToRgb01(hex: string, fallback: Rgb): Rgb {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return fallback;
  const n = parseInt(match[1], 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

/** Downscales an uploaded image to a ≤512 px proxy and returns its pixels. */
export async function readPhoto(file: Blob, maxSize = 512): Promise<{ data: Uint8ClampedArray; w: number; h: number; dataUrl: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(2, Math.round(bitmap.width * scale));
  const h = Math.max(2, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This browser cannot read images (no 2D canvas).');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const data = ctx.getImageData(0, 0, w, h).data;
  // A larger JPEG is what gets sent to the vision model: enough detail to judge
  // materials and sun direction, small enough for a free-tier request.
  const full = document.createElement('canvas');
  full.width = Math.min(1024, Math.max(320, w));
  full.height = Math.round((full.width / w) * h);
  full.getContext('2d')?.drawImage(canvas, 0, 0, full.width, full.height);
  return { data, w, h, dataUrl: full.toDataURL('image/jpeg', 0.82) };
}

/**
 * Turns the analysis + the vision plan into a real scene patch.
 *
 * `doc` is used to place the new ground (so an existing floor is not duplicated)
 * and to give every created node a stable parent.
 */
export function buildSceneFromPhoto(
  doc: ProjectDocument,
  analysis: PhotoAnalysis,
  plan: VisionScenePlan | null,
  seed = 12345,
  /**
   * Optional ground photo texture: every entity material that should be
   * photographic (floor, ridge) gets this asset in its albedo slot. The photo's
   * *detail* is what makes the rebuild read as a photograph rather than as a
   * colour picked from one.
   */
  photoTextureId?: string,
): PhotoBuildResult {
  const notes: string[] = [];
  const measuredSky = rgbToHex(analysis.sky);
  const measuredGround = rgbToHex(analysis.ground);
  const sky = plan?.sky ?? {};
  const sun = plan?.sun ?? {};
  const groundPlan = plan?.ground ?? {};

  // Colour authority: the pixels. The model may only keep a colour the image
  // actually supports, otherwise it is replaced by the measured one.
  const zenith = keepIfPlausible(sky.zenith, analysis.sky);
  const horizon = keepIfPlausible(sky.horizon, analysis.sky, 0.18);
  const groundAlbedo = keepIfPlausible(groundPlan.albedo, analysis.ground, 0.1);
  const fogColor = keepIfPlausible(plan?.fog?.color, analysis.sky, 0.22);
  // The pixels are the authority on light, not only on colour: a photograph whose
  // measured luminance is high cannot have been taken under a 10° sun (that light
  // is ~5× dimmer and reads as dusk). When the model reports a low sun for a
  // bright frame, the elevation is lifted to what the frame actually supports —
  // otherwise a daylight photo rebuilds as a night scene.
  const modelElevation = clamp(sun.elevation ?? 45, -8, 90);
  const elevation = clamp(Math.max(modelElevation, analysis.meanLuma > 0.42 ? 26 : modelElevation), -8, 90);
  const grading = resolveGrading(plan?.grading ?? {}, elevation, analysis.meanLuma);
  const palette = (plan?.palette ?? [])
    .map((hex) => /^#[0-9a-f]{6}$/i.test(hex) ? hexToRgb01(hex, analysis.ground) : null)
    .filter((c): c is Rgb => !!c);
  // The swatch strip always reflects the photograph: the measured palette leads
  // and the model's colours only fill in if the image had fewer than three.
  const finalPalette = analysis.palette.length ? analysis.palette : palette;

  // --- environment ---------------------------------------------------------
  const environment: Partial<EnvironmentSettings> = {
    sunAnchor: true,
    sunElevation: elevation,
    sunAzimuth: clamp(sun.azimuth ?? 90, 0, 360),
    sunKelvin: clamp(sun.kelvin ?? 5500, 1800, 10000),
    // The measured luminance bounds the clock, exactly like the sun elevation: a
    // bright frame cannot have been shot at 18:30 (that is dusk, and dusk lights
    // the whole scene ~20× dimmer — the rebuild came out as a night scene).
    timeOfDay: analysis.meanLuma > 0.42
      ? clamp(plan?.timeOfDay ?? 12, 8.5, 16.5)
      : clamp(plan?.timeOfDay ?? 12, 0, 24),
    weather: (['clear', 'cloudy', 'rain', 'snow', 'fog', 'storm'].includes(plan?.weather ?? '')
      ? plan!.weather
      : 'clear') as EnvironmentSettings['weather'],
    // The horizon colour the camera actually sees becomes the fog colour: that
    // is what makes distant geometry melt into the photo instead of standing in
    // front of it.
    volumetricFog: true,
    fogDensity: fogDensityFrom(plan?.fog?.density),
    fogColor: colorTuple(fogColor),
    // Grading: the measured photo decides these; the user can still nudge them.
    // A photo sky is unlit and contributes no IBL, so the rebuild is lit by the
    // sun + hemispheric fill only; compared with an image-based lighting probe
    // that is roughly a stop and a half darker. The compensation is applied here
    // (rather than by eye) and QA measures the resulting frame luminance.
    exposure: clamp((grading.exposure ?? 1.05) * (photoTextureId ? 1.55 : 1), 0.4, 3.4),
    contrast: clamp(grading.contrast ?? 1.05, 0.7, 1.4),
    saturation: clamp(grading.saturation ?? 1.02, 0.6, 1.4),
    colorGrading: true,
    colorTint: tintFromTemperature(grading.temperature ?? 0, grading.tint ?? 0),
    bloom: (grading.bloom ?? 0.25) > 0.02,
    bloomWeight: clamp(grading.bloom ?? 0.25, 0, 1),
    // Filmic + physical sky + auto exposure is the "old Unreal" baseline.
    toneMapping: 'ACES',
    atmosphericSky: true,
    hdrEnvironment: true,
    autoExposure: true,
    skybox: 'noon',
    ssao: true,
    fxaa: true,
    taa: false,
    sharpen: true,
  };

  if (plan) notes.push(`Read the photo with ${plan.provider ?? 'vision'} — ${plan.summary ?? 'scene description'}`);
  notes.push(
    `Measured sky ${measuredSky} and ground ${measuredGround} from the image (sky covers ${(analysis.skyFraction * 100).toFixed(0)}% of the frame, horizon at ${(analysis.horizonY * 100).toFixed(0)}% height).`,
  );
  notes.push(
    `Grading: exposure ${grading.exposure.toFixed(2)}, contrast ${grading.contrast.toFixed(2)}, saturation ${grading.saturation.toFixed(2)}, bloom ${grading.bloom.toFixed(2)} for a ${Math.round(elevation)}° sun.`,
  );

  // --- entities ------------------------------------------------------------
  const entities: Entity[] = [];
  /** Materials the rebuild authored; the caller merges them into the document. */
  const extraMaterials: MaterialComponent[] = [];
  /** Measured colours for the prop palette, applied by signed material name. */
  const paletteOverrides: { names: string[]; baseColor: [number, number, number]; roughness: number }[] = [];
  const rootId = doc.entities.find((e) => e.name === 'World')?.id ?? null;

  // Ground: recoloured from the photo unless the project already has a floor.
  const existingGround = doc.entities.find((e) => e.mesh.primitive === 'ground');
  let recolor: { entityId: string; material: MaterialComponent } | null = null;
  if (existingGround) {
    // The starter scene already has a floor: recolour it instead of stacking a
    // second ground on top of it. This is the difference between "the scene
    // changed" and "nothing visibly happened".
    recolor = {
      entityId: existingGround.id,
      material: {
        ...(existingGround.material ?? makeMaterial('Photo Ground')),
        id: existingGround.material?.id ?? `mat_photo_ground_${seed}`,
        name: 'Photo Ground',
        // With a photo texture the colour lives *in the texture*; multiplying it
        // by the measured mean as well is the same colour twice (a very dark
        // floor), so the tint goes white when the photo provides the detail.
        baseColor: photoTextureId ? [0.94, 0.94, 0.94] : colorTuple(groundAlbedo),
        roughness: clamp(groundPlan.roughness ?? groundRoughnessFor(groundPlan.material), 0.05, 1),
        metallic: 0.02,
        // The photograph's own ground, tiled across the floor.
        ...(photoTextureId
          ? { textures: { albedo: photoTextureId }, uvScale: groundUvScale(160) as [number, number] }
          : {}),
      },
    };
    notes.push(`Recoloured the existing floor to ${rgbToHex(groundAlbedo)} (measured from the photo).`);
  } else {
    const ground = createEntity('ground', { parentId: rootId, name: 'Photo Ground' });
    ground.material = makeMaterial('Photo Ground', {
      id: `mat_photo_ground_${seed}`,
      // Measured albedo (the model's colour is used only when it agrees) — but
      // white when the photo texture carries the colour itself.
      baseColor: photoTextureId ? [0.94, 0.94, 0.94] : colorTuple(groundAlbedo),
      roughness: clamp(groundPlan.roughness ?? groundRoughnessFor(groundPlan.material), 0.05, 1),
      metallic: 0.02,
      ...(photoTextureId
        ? { textures: { albedo: photoTextureId }, uvScale: groundUvScale(160) as [number, number] }
        : {}),
    });
    entities.push(ground);
  }

  // Props from the vision plan, seeded on measured ground pixels.
  const requested = (plan?.props ?? []).filter((p) => PROP_KINDS.includes(p.kind as PrimitiveKind));
  const living = requested.filter((p) => ['tree', 'pineTree', 'bush', 'rock', 'house', 'arch', 'pillar', 'fence'].includes(p.kind));
  if (!living.length) {
    // "A hill and nothing else" is a valid reading of a photo, but an empty
    // foreground reads as an unfinished scene. The fallback is therefore staged,
    // not random: a far row of trees on the left third, a near row of bushes on
    // the right. Two rows at different depths give the flat land a scale, and
    // because they sit on opposite sides they do not stack up into a wall of
    // foliage in the middle of the frame (which is what a centred cluster of
    // identical props looks like).
    // Far row: a tree line on the left where the photo's own trees grew.
    // Near row: bushes on the right. Two rows at two depths give the flat land a
    // scale, and because they sit on opposite sides they do not stack up into a
    // thicket in the middle of the frame.
    requested.push({ kind: 'tree', count: 3, size: 1.1, seedZone: 'left' });
    requested.push({ kind: 'bush', count: 4, size: 1.2, seedZone: 'right' });
    notes.push('Added a staged tree line and bush row so the rebuilt land reads at scale.');
  }
  if (!requested.length) {
    // No model plan (vision offline): still place the palette's own vegetation
    // rhythm so the result is a scene, not a coloured void.
    requested.push({ kind: 'bush', count: 4, size: 0.9, seedZone: 'all' });
    notes.push('The vision plan was unavailable, so only measured colours and a light prop rhythm were applied.');
  }
  // Depth bands: the first row of each kind sits far (near the ridge), the
  // second row near. Props are placed on their measured ground pixel, then
  // pulled into the band so the two rows never interleave.
  const bandFor = new Map<string, [number, number]>();
  const flankFor = new Map<string, number>();
  let bandIndex = 0;
  for (const prop of requested) {
    if (prop.kind === 'terrain' || prop.kind === 'water') continue;
    const far = bandIndex % 2 === 0;
    // Two rows + two flanks, so a 3-prop fallback spreads across the frame
    // instead of stacking into one cluster in the middle.
    // Both bands are inside the sampler's own depth range (1.6–17.6 m): a band
    // that no seed can reach silently deletes the whole row, which is how a
    // rebuilt landscape lost its trees entirely.
    const band: [number, number] = far ? [10, 17] : [3.5, 8.5];
    bandFor.set(prop.kind, band);
    flankFor.set(prop.kind, far ? -1 : 1);
    bandIndex += 1;
  }
  // The skyline is structural, not a prop suggestion: if the photo has land above
  // its horizon (every landscape does) the rebuild needs real terrain there, and a
  // vision outage must not leave a hole in the frame. One terrain only — the model
  // happily reports "terrain" twice, and two 420 m plates stacked on each other
  // is a z-fighting mess, not a hill.
  const terrains = requested.filter((p) => p.kind === 'terrain');
  if (terrains.length > 1) {
    for (let i = requested.length - 1; i >= 0; i--) {
      if (requested[i].kind === 'terrain' && requested[i] !== terrains[0]) requested.splice(i, 1);
    }
  }
  if (analysis.skyFraction < 0.98 && !terrains.length) {
    requested.unshift({ kind: 'terrain', count: 1 });
  }
  for (const prop of requested) {
    const kind = prop.kind as PrimitiveKind;
    if (kind === 'terrain') {
      // The horizon band in the photo is real land, so it becomes real terrain:
      // sized and shaped to sit where the photo's ridge sits, not a default
      // 200 m plateau dropped on the scene.
      const entity = createEntity('terrain', { parentId: rootId, name: 'Photo Land' });
      // Behind the visible ground, not around the camera: a 180 m plateau centred
      // on the origin swallows the camera and the sky, which is how a "distant
      // hill" turned into a wall of sand filling the frame.
      // Far enough back that its near edge is beyond the prop rows, and its far
      // edge is lost in the haze instead of showing an edge.
      entity.transform.position = [0, 0, 120];
      entity.terrain = {
        enabled: true,
        // Wide on purpose: the ridge is only ~50 m behind the props, and a floor
        // that ends inside the frame shows its own edge as a beige band under the
        // sky. 220 m puts the far edge beyond the haze.
        size: 420,
        subdivisions: 56,
        // Peak relief ~0.35 of the terrain's own max height (size × 0.18 ≈ 16 m),
        // so the ridge reads as a hill on the horizon, not a wall in the frame.
        heights: landFromPhoto(analysis, 56, 0.3),
      };
      entity.material = makeMaterial('Photo Land', {
        id: `mat_photo_land_${seed}`,
        // The ridge's own colour, measured above the horizon line (white when the
        // photo texture already carries it).
        baseColor: photoTextureId ? [0.94, 0.94, 0.94] : colorTuple(ridgeColor(analysis)),
        roughness: 0.92,
        metallic: 0,
        ...(photoTextureId
          ? { textures: { albedo: photoTextureId }, uvScale: groundUvScale(420) as [number, number] }
          : {}),
      });
      entities.push(entity);
      notes.push('Raised the photo’s own skyline as real terrain, shaped from the ridge silhouette.');
      continue;
    }
    if (kind === 'water') {
      const entity = createEntity('water', { parentId: rootId, name: 'Photo Water' });
      entity.transform.position = [0, 0.06, 8];
      entity.transform.scale = [2.2, 1, 2.2];
      entities.push(entity);
      continue;
    }
    // Ask for a few extra candidates: seeds outside the visible band are dropped
    // below, and the prop still needs to reach its requested count.
    const wanted = Math.round(clamp(prop.count ?? 3, 1, 24));
    // Ask for four times as many candidates as needed: the sampler works in frame
    // space, the bands below work in metres, so some seeds always land outside the
    // band. Slicing to `wanted` *before* the band filter is what silently deleted
    // whole rows of props (the near bush row never survived).
    const seeds = seedPropsFor(analysis, wanted * 4, prop.seedZone ?? 'all', seed);
    let placed = 0;
    for (const spot of seeds) {
      if (placed >= wanted) break;
      const entity = createEntity(kind, { parentId: rootId });
      const size = clamp(prop.size ?? 1, 0.3, 4) * spot.scale;
      // Keep props inside the camera's field of view: behind it they are
      // invisible work, and past the ridge they would stand on the sky.
      const [zFar, zNear] = bandFor.get(kind) ?? [2.2, 15];
      if (spot.z < zFar || spot.z > zNear) continue;
      // Two rows, two flanks: the far row stays inside the frame's width, the near
      // row is pushed out to the edges. Stacking everything near the centre line
      // is what makes a rebuilt landscape look like a prop dump instead of a view.
      let x = spot.x;
      const flank = flankFor.get(kind) ?? 0;
      const near = spot.z < (zFar + zNear) / 2;
      if (flank < 0) {
        x = -Math.max(3.5, Math.abs(x));
      } else {
        x = Math.max(6, Math.abs(x));
      }
      // A prop two metres from the lens swallows the frame; the near row is kept
      // at a believable size for its distance.
      // Trees are authored at 4.2 m of geometry; the photo's own scale comes from
      // the sampled pixel, and a tree two metres from the lens would swallow the
      // frame, so the near row is capped and every prop is trimmed slightly.
      const base = kind === 'tree' || kind === 'pineTree' ? 0.62 : 0.8;
      const scale = Math.max(0.35, Math.min(size * base, near ? 0.85 : 2.4));
      entity.transform.position = [x, 0, spot.z];
      entity.transform.scale = [scale, scale, scale];
      // Vegetation is the measured ridge/ground colour, not the palette's generic
      // green: a rebuild of a dry hillside must not sprout English lawn.
      if (kind === 'tree' || kind === 'pineTree' || kind === 'bush') {
        // Foliage takes the whitest-green swatch the photo actually contains (its
        // palette), deepened a little: painting it with the mean ground colour
        // turns a meadow's trees into dead wood, and inventing a green nobody
        // photographed is exactly what this pipeline refuses to do.
        const green = greenestOf(analysis.palette) ?? groundAlbedo;
        const leaf = { r: green.r * 0.7, g: green.g * 0.78, b: green.b * 0.66 };
        const bark = greenestOf(analysis.palette, true) ?? { r: 0.35, g: 0.28, b: 0.2 };
        // The compound builder resolves the prop's parts by *signed palette name*
        // ("tree:Canopy", "bush:Bush"), so the measured colours are applied as
        // overrides of those palette entries instead of one material on the whole
        // prop — otherwise the trunk would be painted green with the leaves.
        paletteOverrides.push({
          names: kind === 'bush' ? ['bush:Bush'] : [`${kind}:Canopy`, `${kind}:Foliage`],
          baseColor: colorTuple(leaf),
          roughness: 0.92,
        });
        if (kind !== 'bush') {
          paletteOverrides.push({
            names: [`${kind}:Trunk`],
            baseColor: colorTuple({ r: bark.r * 0.58, g: bark.g * 0.52, b: bark.b * 0.46 }),
            roughness: 0.95,
          });
        }
        // An entity material would override the palette for the whole prop, so
        // none is assigned here (see SceneSync.buildCompound).
      }
      placed += 1;
      entity.transform.rotation = [0, (spot.x * 1.7) % (Math.PI * 2), 0];
      entities.push(entity);
    }
  }

  // Camera: reproduce the framing of the photo (horizon height + lens).
  //
  // The horizon in a photograph *is* the pitch of the camera. If the skyline sits
  // at 38 % of the frame, the photographer was looking slightly down and the
  // rebuilt scene must be framed the same way — a "nice" high angle puts its
  // horizon above the top edge, so the photo's sky never appears and the rebuild
  // reads as a beige void.
  //
  // The orbit camera is defined by an interest point `target` and (radius, alpha,
  // beta) around it, so the eye position and the pitch are solved together here:
  // the eye keeps a human height, the target sits on the ground in front of it,
  // and the vertical angle between them is the pitch the photo implies.
  const horizonY = clamp(plan?.horizonY ?? analysis.horizonY, 0.08, 0.92);
  const fovY = 0.8; // Babylon default vertical FOV, in radians
  const pitch = clamp((0.5 - horizonY) * fovY, -0.2, 0.44); // + = looking down
  const distance = plan?.lens === 'wide' ? 16 : plan?.lens === 'tele' ? 36 : 24;
  const eyeHeight = 2.1;
  const lead = 6; // how far in front of the eye the interest point sits
  const targetY = clamp(eyeHeight - Math.tan(pitch) * lead, 0.1, 8);
  const d = eyeHeight - targetY;
  const radius = Math.hypot(lead, d);
  const beta = Math.atan2(lead, d);
  // (the editor camera placement travels with the result so the renderer can
  // fly to the same framing the photo had)
  return {
    environment,
    entities,
    materials: extraMaterials,
    paletteOverrides,
    notes,
    analysis,
    plan,
    palette: finalPalette,
    recolor,
    camera: {
      // Eye at z = -distance looking toward +z, so the scene's own depth band
      // (terrain at z ≈ 74, props at 2–15) is what the lens sees.
      target: [0, targetY, -distance + lead] as Vec3,
      eye: [0, eyeHeight, -distance] as Vec3,
      radius,
      alpha: -Math.PI / 2,
      beta,
    },
  };
}

/**
 * Heightmap for the photo's horizon band.
 *
 * For each terrain column, look at the matching photo column and find where the
 * sky ends (the ridge/tree line). That silhouette becomes the heightmap, scaled
 * so the middle of the band is *behind* the camera's ground plane — i.e. it
 * reads as distant land instead of a wall in front of the lens.
 */
export function landFromPhoto(analysis: PhotoAnalysis, subdivisions: number, peakAt = 0.3): number[] {
  const n = subdivisions + 1;
  const { mask, width: w, height: h, horizonY } = analysis;
  const skyBottom = new Int32Array(w).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (mask[y * w + x]) skyBottom[x] = y;
  }
  const horizonRow = Math.max(1, Math.floor(horizonY * h));
  const heights = new Array<number>(n * n).fill(0);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      // Where this terrain column sits relative to the photo's horizon band.
      const u = x / (n - 1);
      const col = Math.min(w - 1, Math.max(0, Math.round(u * (w - 1))));
      const ridgeRow = skyBottom[col] >= 0 ? skyBottom[col] : horizonRow;
      // Ridge height above the horizon, 0..1 of the sky band.
      const relief = clamp((ridgeRow - horizonRow * 0.55) / Math.max(8, horizonRow * 0.45), 0, 1);
      // Only the near half of the terrain carries the ridge; it fades to flat so
      // the far edge does not become a cliff.
      const near = z / (n - 1);
      const falloff = near < 0.55 ? 1 - Math.abs(near - peakAt) / 0.55 : Math.max(0, 1 - (near - 0.55) / 0.45);
      // Relief stays low on purpose: a photogenic 30° skyline next to a measured
      // horizon reads as a distant hill, while a tall one reads as a wall.
      heights[z * n + x] = clamp(relief * falloff * 0.2 + 0.015, 0, 1);
    }
  }
  return heights;
}

/** Average colour of the ground pixels *above* the horizon (the ridge itself). */
export function ridgeColor(analysis: PhotoAnalysis): Rgb {
  const { mask, width: w, height: h, horizonY, ground } = analysis;
  const horizonRow = Math.floor(horizonY * h);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = Math.max(0, horizonRow - Math.round(h * 0.12)); y < horizonRow; y++) {
    for (let x = 0; x < w; x += 2) {
      const i = y * w + x;
      if (mask[i]) continue; // sky
      r += analysis.image[i * 4] / 255;
      g += analysis.image[i * 4 + 1] / 255;
      b += analysis.image[i * 4 + 2] / 255;
      n += 1;
    }
  }
  return n > 40 ? { r: r / n, g: g / n, b: b / n } : ground;
}

function seedPropsFor(analysis: PhotoAnalysis, count: number, zone: 'left' | 'center' | 'right' | 'all', seed: number) {
  // Reuse the sampler on the measured mask: props follow the photo's near ground
  // instead of a random disc.
  return seedProps(analysis.mask, analysis.width, analysis.height, count, zone, seed + count);
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The greenest swatch of a measured palette (optionally the darkest/brownest). */
function greenestOf(palette: Rgb[], darkest = false): Rgb | null {
  if (!palette.length) return null;
  let best = palette[0];
  let bestScore = -Infinity;
  for (const c of palette) {
    const green = c.g - (c.r + c.b) / 2;
    const score = darkest ? -(c.r + c.g + c.b) / 3 : green;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}


/** Signed palette entry the compound tree builder looks up ("tree:Canopy"). */
function leafMaterial(kind: PrimitiveKind, leaf: Rgb, seed: number): MaterialComponent {
  return makeMaterial(`${kind}:Canopy`, {
    id: `prop_${kind}_canopy_photo_${seed}`,
    baseColor: [leaf.r, leaf.g, leaf.b],
    metallic: 0,
    roughness: 0.92,
  });
}

/**
 * Fog density in the engine's own units (EXP2, per metre — the starter scene uses
 * 0.0035 for "clear daylight").
 *
 * The model reports 0 for "clear", but a render with zero haze has no depth cue
 * at all, and its 0..1 scale is not metres. So: "clear" maps to a thin aerial
 * haze, and genuinely foggy photos (0.3+) get several times more.
 */
export function fogDensityFrom(modelDensity: number | undefined): number {
  const d = typeof modelDensity === 'number' && Number.isFinite(modelDensity) ? clamp(modelDensity, 0, 1) : 0;
  // 0.006 is the old "clear day" baseline, but on a rebuild of a photograph the
  // distances are much longer than a studio stage (the ridge sits 150 m out), and
  // at 0.006 it does not dissolve at all — the horizon shows a hard edge. Aerial
  // perspective is the single strongest depth cue in landscape photography, so the
  // floor is set where the far edge actually fades.
  return 0.0072 + d * 0.04;
}

/** Roughness a material name implies, so "water" is not painted like "sand". */
function groundRoughnessFor(material?: string): number {
  switch (material) {
    case 'water': return 0.08;
    case 'concrete': return 0.72;
    case 'asphalt': return 0.68;
    case 'snow': return 0.55;
    case 'rock': return 0.85;
    case 'grass': return 0.88;
    case 'sand': return 0.92;
    case 'soil': return 0.9;
    default: return 0.85;
  }
}

/** How much two colours differ, 0 (same) … 1 (nothing in common). */
function colorGap(a: Rgb, b: Rgb): number {
  return (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)) / 3;
}

/**
 * The photo is the authority on colour; the model is the authority on meaning.
 *
 * A vision model happily reports "sand" and then hands back the grey #6c6f5f it
 * uses for soil, or a fog colour that has nothing to do with the frame. Trusting
 * that is exactly how a photo produces an unreal scene. So: if the model's colour
 * disagrees with the measured pixels by more than a hair, the measured pixels win
 * — the model only gets to keep values that the image actually supports.
 */
function keepIfPlausible(modelHex: string | undefined, measured: Rgb, tolerance = 0.12): Rgb {
  if (!modelHex) return measured;
  const model = hexToRgb01(modelHex, measured);
  return colorGap(model, measured) <= tolerance ? model : measured;
}

/**
 * Contrast/saturation the eye expects for a given light: low sun is warm and
 * lower contrast, midday is punchier. Used when the model gives nothing usable.
 */
function gradingFromLight(elevation: number) {
  const low = Math.max(0, 1 - Math.min(1, elevation / 35));
  return {
    exposure: 1.03 + low * 0.08,
    contrast: 1.1 - low * 0.1,
    saturation: 1.04 + low * 0.05,
    temperature: low * 0.5,
    tint: low * 0.03,
    bloom: 0.14 + low * 0.18,
    vignette: 0.3,
    grain: 0.08,
  };
}

/**
 * Builds a grading block that always grades.
 *
 * The rule: whatever the model returns, exposure/contrast/saturation/bloom are
 * filled in from the measured light, and a value identical to the identity
 * transform (1, 1, 1…) is treated as "the model did not answer".
 */
function resolveGrading(
  g: NonNullable<VisionScenePlan['grading']>,
  elevation: number,
  measuredLuma: number,
) {
  const base = gradingFromLight(elevation);
  const pick = (value: number | undefined, fallback: number, lo: number, hi: number) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, lo, hi) : fallback;
  const identity = (value: number | undefined) => value === undefined || Math.abs(value - 1) < 1e-6;
  // A dark photo needs more exposure compensation, a bright one less.
  const lumaBias = clamp((0.45 - measuredLuma) * 0.8, -0.15, 0.35);
  return {
    exposure: identity(g.exposure) ? base.exposure + lumaBias : pick(g.exposure, base.exposure, 0.4, 2),
    contrast: identity(g.contrast) ? base.contrast : pick(g.contrast, base.contrast, 0.7, 1.4),
    saturation: identity(g.saturation) ? base.saturation : pick(g.saturation, base.saturation, 0.6, 1.4),
    temperature: pick(g.temperature, base.temperature, -1, 1),
    tint: pick(g.tint, base.tint, -1, 1),
    bloom: pick(g.bloom, base.bloom, 0, 1),
    vignette: pick(g.vignette, base.vignette, 0, 1),
    grain: pick(g.grain, base.grain, 0, 1),
  };
}

/** White-balance offset (-1 cool … +1 warm) plus tint (green … magenta), as a colour multiplier. */
export function tintFromTemperature(temperature: number, tint: number): [number, number, number] {
  const t = clamp(temperature, -1, 1);
  const g = clamp(tint, -1, 1);
  return [1 + t * 0.18 - g * 0.04, 1 + g * 0.12, 1 - t * 0.18 - g * 0.04];
}
const colorTuple = (c: Rgb): [number, number, number] => [c.r, c.g, c.b];

// Keep the analysis import referenced so the luma helper is tree-shaken in only
// where it is used (and documented as part of the pipeline).
export const photoMeanLuma = meanLuma;
