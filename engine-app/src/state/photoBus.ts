/**
 * One-slot request bus for "build a scene from this photo".
 *
 * The viewport drop handler and the panel import this: dropping an image on the
 * viewport should open the same pipeline as dropping it on the panel, instead of
 * a second, less capable copy of the importer.
 */
export type PhotoListener = (file: File | null) => void;

let pending: File | null = null;
const listeners = new Set<PhotoListener>();

export function requestPhotoScene(file: File) {
  pending = file;
  for (const listener of listeners) listener(pending);
}

/** Looks at the inbox without consuming it. */
export function peekPhotoRequest(): File | null {
  return pending;
}

export function takePhotoRequest(): File | null {
  const file = pending;
  pending = null;
  return file;
}

export function subscribePhotoRequest(listener: PhotoListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
