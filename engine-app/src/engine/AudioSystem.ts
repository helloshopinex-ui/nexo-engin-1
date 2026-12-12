import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import type { Entity } from './types';

interface AudioHandle {
  entityId: string;
  sound: import('@babylonjs/core/Audio/sound').Sound;
}

/**
 * Web Audio based sound system. Uses Babylon's `Sound` wrapper (which is a thin
 * layer over Web Audio, including 3D spatialisation) and lazily loads the audio
 * engine when the runtime starts.
 */
export class AudioSystem {
  private scene: Scene;
  private handles = new Map<string, AudioHandle>();
  private started = false;
  private audioEngine: import('@babylonjs/core/Audio/audioEngine').AudioEngine | null = null;
  private masterVolume = 0.8;

  constructor(scene: Scene) {
    this.scene = scene;
  }

  async start() {
    if (this.started) return;
    try {
      const { AudioEngine } = await import('@babylonjs/core/Audio/audioEngine');
      // Babylon 9 exposes the V2 audio engine; Sound falls back to it.
      const engine = new AudioEngine();
      this.audioEngine = engine;
      this.started = true;
    } catch (err) {
      console.warn('[nexo] audio engine unavailable', err);
    }
  }

  setMasterVolume(v: number) {
    this.masterVolume = Math.max(0, Math.min(1, v));
    void this.scene;
  }

  getMasterVolume() {
    return this.masterVolume;
  }

  /** Creates a sound for entities with an audio component + asset url. */
  async syncEntities(entities: Entity[], resolveUrl: (assetId: string) => string | null) {
    this.stopAll();
    if (!this.started) await this.start();
    for (const entity of entities) {
      const cfg = entity.audio;
      if (!cfg?.enabled || !cfg.assetId) continue;
      const url = resolveUrl(cfg.assetId);
      if (!url) continue;
      try {
        const { Sound } = await import('@babylonjs/core/Audio/sound');
        const sound = new Sound(
          `sfx_${entity.id}`,
          url,
          this.scene,
          null,
          {
            loop: cfg.loop,
            autoplay: cfg.autoplay,
            volume: cfg.volume * this.masterVolume,
            spatialSound: cfg.spatial,
            maxDistance: cfg.maxDistance,
            distanceModel: 'linear',
          },
        );
        if (cfg.spatial) {
          sound.setPosition(new Vector3(entity.transform.position[0], entity.transform.position[1], entity.transform.position[2]));
        }
        sound.setVolume(cfg.volume * this.masterVolume);
        this.handles.set(entity.id, { entityId: entity.id, sound });
      } catch (err) {
        console.warn('[nexo] sound failed to load', entity.name, err);
      }
    }
  }

  play(entityId: string) {
    this.handles.get(entityId)?.sound.play();
  }

  stop(entityId: string) {
    this.handles.get(entityId)?.sound.stop();
  }

  stopAll() {
    for (const h of this.handles.values()) {
      try {
        h.sound.stop();
        h.sound.dispose();
      } catch {
        /* non fatal */
      }
    }
    this.handles.clear();
  }

  dispose() {
    this.stopAll();
  }
}
