/**
 * Photo → ground texture.
 *
 * A photograph's *texture* is most of what makes it read as real: the grass
 * tufts, the gravel, the sheen, the colour variation every metre. A flat albedo
 * picked from the mean colour throws all of that away and leaves a plastic-looking
 * plane — which is what the rebuild looked like before this existed.
 *
 * So the photo's own near-ground band is cropped to a square and saved as an
 * image asset. The engine tiles it across the floor (UV scale grows with the
 * floor size), the fog and the grading then sit *on top* of real detail.
 *
 * The crop is deliberately taken from the bottom of the frame (the nearest ground,
 * which is the most detailed and the least occluded) and mirrored on both axes so
 * the tiling has no visible seams.
 */
const SIZE = 512;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The photo could not be decoded for its ground texture.'));
    img.src = src;
  });
}

/**
 * Returns a seamless, tileable JPEG data URL of the photo's ground.
 *
 * `horizonY` is the measured horizon (0 top … 1 bottom); the band below it is the
 * ground. Vertically the crop stops short of the very bottom rows (which can hold
 * a shadowed foreground) and horizontally it takes the full width.
 */
export async function makeGroundTexture(dataUrl: string, horizonY: number): Promise<string> {
  const img = await loadImage(dataUrl);
  // The nearest ground: the bottom of the frame. It is the sharpest, the most
  // uniform and the least occluded part of the photo, so it tiles without visible
  // landmarks repeating across the horizon.
  const bandTop = Math.round(Math.min(0.94, Math.max(horizonY + 0.45, 0.72)) * img.height);
  const bandH = Math.max(8, img.height - bandTop);
  const side = Math.min(img.width, bandH, img.height);

  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingQuality = 'high';

  const sx = Math.max(0, Math.round((img.width - side) / 2));
  const sy = Math.min(img.height - side, Math.max(0, bandTop));

  // Mirror-tile: draw the crop, then its flipped copies around the edges, so the
  // repeating pattern has neither a hard border nor an obvious tile.
  ctx.save();
  ctx.translate(SIZE / 2, SIZE / 2);
  const half = SIZE / 2;
  ctx.drawImage(img, sx, sy, side, side, -half, -half, SIZE, SIZE);
  ctx.globalAlpha = 1;
  ctx.restore();

  return canvas.toDataURL('image/jpeg', 0.78);
}

/** A natural repeat count for a floor of `size` metres at ~`metresPerTile`. */
export function groundUvScale(size: number, metresPerTile = 6): [number, number] {
  const n = Math.max(1, Math.min(48, Math.round(size / metresPerTile)));
  return [n, n];
}
