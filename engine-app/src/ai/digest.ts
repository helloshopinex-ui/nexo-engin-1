/**
 * Scene digest — the compact, token-bounded view of the project that is sent to
 * the models. Ids are included so generated tool calls can target real objects.
 */
import type { ProjectDocument } from '../engine/types';

export interface SceneDigest {
  project: { id: string; name: string; updatedAt: number };
  counts: { entities: number; assets: number };
  environment: unknown;
  renderer: unknown;
  physics: unknown;
  entities: {
    id: string;
    name: string;
    kind: string;
    parentId: string | null;
    visible: boolean;
    position: number[];
    rotation: number[];
    scale: number[];
    material?: { baseColor: number[]; metallic: number; roughness: number };
    hasGeometry?: boolean;
    childCount?: number;
    compound?: boolean;
    light?: { type: string; intensity: number };
    script?: string | null;
  }[];
  truncated: boolean;
}

const NON_GEOMETRY_KINDS = new Set(['empty', 'boxCollider', 'directionalLight', 'pointLight', 'spotLight', 'hemisphericLight', 'camera']);

/** True when an entity renders geometry itself (not just via children). */
function hasOwnGeometry(entity: ProjectDocument['entities'][number]): boolean {
  if (!entity.mesh.enabled || !entity.visible) return false;
  return !NON_GEOMETRY_KINDS.has(entity.mesh.primitive);
}

export function digestScene(doc: ProjectDocument, { maxEntities = 60, includeMaterials = true } = {}): SceneDigest {
  const round = (n: number, p = 100) => Math.round(n * p) / p;
  return {
    project: { id: doc.id, name: doc.name, updatedAt: doc.updatedAt },
    counts: { entities: doc.entities.length, assets: doc.assets.length },
    environment: doc.environment,
    renderer: doc.renderer,
    physics: doc.physics,
    entities: doc.entities.slice(0, maxEntities).map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.mesh.primitive,
      parentId: e.parentId,
      visible: e.visible,
      // A node with no renderable geometry of its own contributes nothing to
      // the picture. Saying so explicitly stops a verification pass from
      // counting an empty "Tree" parent as a delivered tree.
      hasGeometry: hasOwnGeometry(e),
      childCount: doc.entities.filter((c) => c.parentId === e.id).length,
      // Compound props (tree, house, rock…) are one node with built-in parts;
      // telling the model this stops it "fixing" them by adding extra spheres.
      compound: e.mesh.compound === true,
      position: e.transform.position.map((n) => round(n)),
      rotation: e.transform.rotation.map((n) => round(n)),
      scale: e.transform.scale.map((n) => round(n)),
      material:
        includeMaterials && e.material
          ? {
              baseColor: e.material.baseColor.map((n) => round(n, 1000)),
              metallic: round(e.material.metallic, 100),
              roughness: round(e.material.roughness, 100),
            }
          : undefined,
      light: e.light ? { type: e.light.type, intensity: e.light.intensity } : undefined,
      script: e.scripts?.[0]?.name ?? null,
    })),
    truncated: doc.entities.length > maxEntities,
  };
}
