/**
 * Builds the sky texture for "scene from a photo".
 *
 * Rebuilding a photograph as geometry alone never looks like the photograph: the
 * sky carries most of the recognition (colour, gradient, cloud, light
 * direction), and a procedural blue dome next to a measured tan ground reads as
 * a generic 3D scene rather than as *that* place.
 *
 * So the photo's own sky band is cropped, straightened to an equirectangular
 * sheet and handed to `EnvironmentRig` as the sky dome texture. Everything below
 * the horizon line is filled with the photo's ground colours, blurred, so that:
 *
 *   - the rebuilt geometry (terrain, props) sits on top of its own photograph's
 *     land colour and the seam is invisible;
 *   - the horizon of the dome and the horizon of the rebuilt terrain agree,
 *     because both are taken from the same `horizonY` measurement.
 *
 * Output is a small JPEG data URL (1024 × 512, quality 0.72 — a few tens of kB),
 * which keeps it inside a saved project and inside the environment block.
 */
const W = 1024;
const H = 512;

/** Loads an image element from a data/object URL. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The photo could not be decoded for its sky.'));
    img.src = src;
  });
}

/**
 * Photo → equirectangular sky.
 *
 * `horizonY` is the measured horizon as a fraction of the frame height (0 top,
 * 1 bottom). The photo's sky above it is stretched to the top half of the dome,
 * and its ground below it is smeared to a vertical gradient on the bottom half.
 * Returns `''` when the photo has no usable sky (a close-up of the ground, say).
 */
export async function makeSkyImage(dataUrl: string, horizonY: number): Promise<string> {
  const img = await loadImage(dataUrl);
  const skyFrac = Math.max(0.02, Math.min(0.95, horizonY));
  if (skyFrac < 0.06) return '';

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // --- lower half: the photo's own ground, smeared into a gradient ----------
  const groundTop = Math.min(img.height - 1, Math.max(0, Math.round(skyFrac * img.height)));
  const groundH = Math.max(4, img.height - groundTop);
  // The bottom of the dome is never seen from a level camera; two cheap bands
  // are enough and keep the whole backdrop cheap.
  const bands = 8;
  for (let i = 0; i < bands; i++) {
    const t = i / bands;
    ctx.fillStyle = sampleBand(ctx, img, groundTop, groundH, t);
    ctx.fillRect(0, H * 0.5 + (H * 0.5 * i) / bands, W, H * 0.5 / bands + 1);
  }

  // --- upper half: the photographed sky -------------------------------------
  const skyH = Math.max(2, Math.round(skyFrac * img.height));
  // Flip vertically? No: equirect v = 0 is the zenith, and the photo's row 0 is
  // its zenith, so the crop is drawn straight into the top half.
  ctx.drawImage(img, 0, 0, img.width, skyH, 0, 0, W, H * 0.5);

  // The bottom edge of the crop becomes the horizon; a soft 6 % band blends it
  // into the ground half so the seam never shows as a hard line.
  const horizonRow = ctx.getImageData(0, Math.round(H * 0.5) - 1, W, 1).data;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let x = 0; x < W; x++) {
    r += horizonRow[x * 4];
    g += horizonRow[x * 4 + 1];
    b += horizonRow[x * 4 + 2];
  }
  const grad = ctx.createLinearGradient(0, H * 0.44, 0, H * 0.56);
  grad.addColorStop(0, `rgba(${Math.round(r / W)},${Math.round(g / W)},${Math.round(b / W)},0)`);
  grad.addColorStop(0.5, `rgba(${Math.round(r / W)},${Math.round(g / W)},${Math.round(b / W)},0.9)`);
  grad.addColorStop(1, `rgba(${Math.round(r / W)},${Math.round(g / W)},${Math.round(b / W)},0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, H * 0.44, W, H * 0.12);

  return canvas.toDataURL('image/jpeg', 0.72);
}

/** Average colour of one horizontal slice of the photo's ground region. */
function sampleBand(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  top: number,
  height: number,
  t: number,
): string {
  // Draw the slice off-canvas at low resolution and average it: nearest-band
  // colour is enough for a dome that is always seen out of focus.
  const y = Math.min(img.height - 1, Math.round(top + t * (height - 1)));
  const probe = document.createElement('canvas');
  probe.width = 8;
  probe.height = 1;
  const pctx = probe.getContext('2d');
  if (!pctx) return 'rgb(120,100,70)';
  pctx.drawImage(img, 0, y, img.width, 1, 0, 0, 8, 1);
  const d = pctx.getImageData(0, 0, 8, 1).data;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < 8; i++) {
    r += d[i * 4];
    g += d[i * 4 + 1];
    b += d[i * 4 + 2];
  }
  // Mirrors fade toward their own aerial perspective, so the lower dome is
  // slightly lifted (a ground plane at the horizon is never as bright as the
  // photo's near foreground).
  const lift = 1.04 + t * 0.06;
  return `rgb(${Math.round((r / 8) * lift)},${Math.round((g / 8) * lift)},${Math.round((b / 8) * lift)})`;
}
