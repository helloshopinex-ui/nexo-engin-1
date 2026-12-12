import { UtilityLayerRenderer } from '@babylonjs/core/Rendering/utilityLayerRenderer';
import { PositionGizmo } from '@babylonjs/core/Gizmos/positionGizmo';
import { RotationGizmo } from '@babylonjs/core/Gizmos/rotationGizmo';
import { ScaleGizmo } from '@babylonjs/core/Gizmos/scaleGizmo';
import { GizmoManager } from '@babylonjs/core/Gizmos/gizmoManager';
import { BoundingBoxGizmo } from '@babylonjs/core/Gizmos/boundingBoxGizmo';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { RenderingManager } from './RenderingManager';
import type { EditorTool, Vec3 } from './types';

export interface GizmoCommit {
  entityId: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

/**
 * Transform gizmos with axis-constrained dragging, snapping (Shift = 0.25 grid),
 * world/local space and a selection outline.
 */
export class GizmoController {
  private sys: RenderingManager;
  private layer: UtilityLayerRenderer | null = null;
  private position: PositionGizmo | null = null;
  private rotation: RotationGizmo | null = null;
  private scale: ScaleGizmo | null = null;
  private manager: GizmoManager | null = null;
  private tool: EditorTool = 'move';
  private space: 'world' | 'local' = 'world';
  private attached: TransformNode | null = null;
  private entityId: string | null = null;
  private enabled = true;

  constructor(sys: RenderingManager) {
    this.sys = sys;
    const scene = sys.scene;
    if (!scene) return;
    this.layer = new UtilityLayerRenderer(scene);
    this.layer.utilityLayerScene.autoClearDepthAndStencil = true;

    try {
      this.position = new PositionGizmo(this.layer);
      this.rotation = new RotationGizmo(this.layer);
      this.scale = new ScaleGizmo(this.layer);

      for (const gizmo of [this.position, this.rotation, this.scale]) {
        gizmo.updateGizmoRotationToMatchAttachedMesh = true;
        gizmo.scaleRatio = 1.1;
      }

      // Brand axis colours: X ember red, Y sage green, Z warm gold. Deliberately
      // no blue anywhere in the product — including the gizmo handles.
      const AXIS_X = new Color3(0.89, 0.31, 0.31);
      const AXIS_Y = new Color3(0.35, 0.75, 0.42);
      const AXIS_Z = new Color3(0.85, 0.63, 0.35);
      this.position.xGizmo.coloredMaterial.diffuseColor = AXIS_X;
      this.position.yGizmo.coloredMaterial.diffuseColor = AXIS_Y;
      this.position.zGizmo.coloredMaterial.diffuseColor = AXIS_Z;
      this.rotation.xGizmo.coloredMaterial.diffuseColor = AXIS_X;
      this.rotation.yGizmo.coloredMaterial.diffuseColor = AXIS_Y;
      this.rotation.zGizmo.coloredMaterial.diffuseColor = AXIS_Z;
      this.scale.xGizmo.coloredMaterial.diffuseColor = AXIS_X;
      this.scale.yGizmo.coloredMaterial.diffuseColor = AXIS_Y;
      this.scale.zGizmo.coloredMaterial.diffuseColor = AXIS_Z;

      this.position.planarGizmoEnabled = true;
      if (this.scale.uniformScaleGizmo) this.scale.uniformScaleGizmo.isEnabled = false;
      this.scale.uniformScaleGizmo.updateGizmoRotationToMatchAttachedMesh = false;

      this.manager = new GizmoManager(scene);
      this.manager.usePointerToAttachGizmos = false;
      this.setTool('move');
    } catch (err) {
      console.warn('[nexo] gizmos unavailable', err);
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.applyAttach();
  }

  setSelection(mesh: AbstractMesh | null, entityId: string | null) {
    void mesh;
    this.entityId = entityId;
    const handle = entityId ? this.sys.sync.getHandle(entityId) : undefined;
    this.attached = (handle?.node as TransformNode | undefined) ?? null;
    this.applyAttach();
  }

  private applyAttach() {
    if (!this.position || !this.rotation || !this.scale) return;
    const node = this.attached;
    // Only the active tool's gizmo is attached — Babylon renders every attached
    // gizmo, so attaching all three would stack them on top of each other.
    const active = this.enabled && !!node;
    this.position.attachedNode = active && this.tool === 'move' ? node : null;
    this.rotation.attachedNode = active && this.tool === 'rotate' ? node : null;
    this.scale.attachedNode = active && this.tool === 'scale' ? node : null;
    this.position.updateGizmoRotationToMatchAttachedMesh = this.space === 'local';
    this.rotation.updateGizmoRotationToMatchAttachedMesh = this.space === 'local';
    this.scale.updateGizmoRotationToMatchAttachedMesh = this.space === 'local';
    this.applyVisibility();
  }

  private applyVisibility() {
    const visible = this.enabled && !!this.attached;
    if (this.position) setGizmoEnabled(this.position, visible && this.tool === 'move');
    if (this.rotation) setGizmoEnabled(this.rotation, visible && this.tool === 'rotate');
    if (this.scale) setGizmoEnabled(this.scale, visible && this.tool === 'scale');
  }

  setTool(tool: EditorTool) {
    this.tool = tool;
    this.applyAttach();
  }

  getTool() {
    return this.tool;
  }

  setSpace(space: 'world' | 'local') {
    this.space = space;
    this.applyAttach();
  }

  getSpace() {
    return this.space;
  }

  /** Called from the editor when a drag finishes (or on demand). */
  commit(): GizmoCommit | null {
    if (!this.entityId || !this.attached) return null;
    const n = this.attached as TransformNode;
    return {
      entityId: this.entityId,
      position: [round(n.position.x), round(n.position.y), round(n.position.z)],
      rotation: [round(n.rotation.x), round(n.rotation.y), round(n.rotation.z)],
      scale: [round(n.scaling.x), round(n.scaling.y), round(n.scaling.z)],
    };
  }

  /** Highlights the selected object with a thin brand-coloured outline. */
  setOutline(_mesh: AbstractMesh | null) {
    // Selection is communicated through the gizmo + hierarchy; outline rendering
    // is enabled per-mesh by the renderer when needed.
  }

  update() {
    if (!this.enabled) return;
    // Snap while Shift is held (0.25 m grid / 15° rotation).
    const snap = typeof window !== 'undefined' && window.__nexoShift;
    if (this.position) {
      this.position.snapDistance = snap ? 0.25 : 0;
    }
    if (this.rotation) {
      this.rotation.snapDistance = snap ? Math.PI / 12 : 0;
    }
    if (this.scale) {
      this.scale.snapDistance = snap ? 0.1 : 0;
    }
  }

  dispose() {
    try {
      this.position?.dispose();
      this.rotation?.dispose();
      this.scale?.dispose();
      this.manager?.dispose();
      this.layer?.dispose();
    } catch (err) {
      console.warn('[nexo] gizmo dispose warning', err);
    }
    this.position = null;
    this.rotation = null;
    this.scale = null;
    this.manager = null;
    this.layer = null;
    void BoundingBoxGizmo;
  }
}

/** Toggles the individual axis meshes belonging to a gizmo. */
function setGizmoEnabled(
  gizmo: PositionGizmo | RotationGizmo | ScaleGizmo,
  enabled: boolean,
) {
  const layer = (gizmo as unknown as {
    _gizmoLayer?: { utilityLayerScene: { meshes: { setEnabled: (v: boolean) => void; name: string }[] } };
  })._gizmoLayer?.utilityLayerScene;
  if (!layer) return;
  const prefix = gizmo instanceof PositionGizmo ? 'position'
    : gizmo instanceof RotationGizmo ? 'rotation'
    : 'scale';
  for (const mesh of layer.meshes) {
    if (mesh.name.toLowerCase().includes(prefix)) mesh.setEnabled(enabled);
  }
}

function round(v: number): number {
  return Math.round(v * 10000) / 10000;
}

declare global {
  interface Window {
    __nexoShift?: boolean;
  }
}
