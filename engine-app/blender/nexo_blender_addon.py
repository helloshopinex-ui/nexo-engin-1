# SPDX-License-Identifier: MIT
"""
NEXO Engine ⇄ Blender — live connector add-on.

This is the *execution endpoint*. It holds a WebSocket to the NEXO Local Bridge
(default ws://127.0.0.1:8787/blender) and runs the commands it is given with the
real Blender Python API (`bpy`). Nothing else in the chain touches bpy.

Design rules that matter for safety and honesty:

  · Commands arrive as a name + validated arguments. The name is looked up in a
    dispatch table; there is no `eval`, no `exec`, and no path or Python code can
    be smuggled through an argument.
  · Files are confined to the bridge workspace: every path is resolved and then
    checked to be *inside* the workspace root before anything is written.
  · A result is only reported as `ok` after the operation returned. If `bpy`
    raises, the client gets `ok: false` plus the traceback — never a hopeful
    "done".
  · Capabilities are probed once (Blender version, Draco availability, engines)
    and reported, because API differences between Blender versions are real:
    Blender 3.x has no `BLENDER_EEVEE` alias, 4.x renamed it to
    `BLENDER_EEVEE_NEXT`, and the `bpy` wheel ships without the Draco library.

Install:  Edit ▸ Preferences ▸ Add-ons ▸ Install… ▸ this file  (Blender 3.6+)
Panel:    3D Viewport ▸ Sidebar (N) ▸ NEXO

Run headless (no GUI — used by the test suite and by CI):
    blender --background --python nexo_blender_addon.py -- --serve --token <code>
    python -m pip install bpy==5.3.0 && python nexo_blender_addon.py --selftest
"""
from __future__ import annotations

import base64
import json
import math
import os
import queue
import random
import re
import socket
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

import bpy
import mathutils

bl_info = {
    "name": "NEXO Engine Connector",
    "author": "NEXO Engine",
    "version": (1, 0, 0),
    "blender": (3, 6, 0),
    "location": "3D Viewport ▸ Sidebar (N) ▸ NEXO",
    "description": "Live link between NEXO Studio and Blender: inspect, build, "
                   "material, rig, render and export assets straight into a NEXO project.",
    "category": "Game Engine",
}

ADDON_VERSION = "1.0.0"
PROTOCOL = 1
DEFAULT_BRIDGE = os.environ.get("NEXO_BRIDGE_URL", "http://127.0.0.1:8787")
WORKSPACE = os.environ.get("NEXO_BRIDGE_DATA", "/tmp/nexo-bridge")
MAX_HISTORY = 40

# ============================================================================
# small helpers
# ============================================================================


def _log(message: str) -> None:
    """Add-on logging. stdout stays clean for the stdio protocol."""
    print(f"[nexo] {message}", file=sys.stderr, flush=True)


def _safe_name(name: str) -> str:
    """A file name only — never a path. Mirrors isSafeFileName() in the bridge."""
    if not name or len(name) > 128:
        raise ValueError("Invalid file name")
    if "/" in name or "\\" in name or ".." in name or name.startswith("."):
        raise ValueError("File name must not contain a path")
    return name


def workspace_path(kind: str, name: str) -> str:
    """Resolves `name` inside <workspace>/<kind>/ and proves it stayed there."""
    root = os.path.realpath(os.path.join(WORKSPACE, kind))
    os.makedirs(root, exist_ok=True)
    full = os.path.realpath(os.path.join(root, _safe_name(name)))
    if os.path.dirname(full) != root:
        raise ValueError("Path escapes the bridge workspace")
    return full


def _vec(value: Any, default: Tuple[float, float, float] = (0.0, 0.0, 0.0)) -> Tuple[float, float, float]:
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        return default
    try:
        return (float(value[0]), float(value[1]), float(value[2]))
    except (TypeError, ValueError):
        return default


def _obj(name: str) -> Any:
    obj = bpy.data.objects.get(name)
    if obj is None:
        raise LookupError(f'No object named "{name}" in this scene.')
    return obj


def _require_objects(names: Any) -> List[Any]:
    if not isinstance(names, list) or not names:
        raise ValueError("Provide at least one object name.")
    return [_obj(str(n)) for n in names]


def _mesh_objects(names: Any) -> List[Any]:
    objs = _require_objects(names)
    meshes = [o for o in objs if o.type == "MESH"]
    if not meshes:
        raise ValueError("None of those objects is a mesh.")
    return meshes


def _deselect_all() -> None:
    for obj in bpy.context.view_layer.objects:
        obj.select_set(False)


def _activate(obj: Any) -> None:
    _deselect_all()
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def _tri_count(obj: Any) -> int:
    if obj.type != "MESH":
        return 0
    return sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)


# ============================================================================
# capabilities — real version/API differences, probed once
# ============================================================================


def probe_capabilities() -> Dict[str, Any]:
    engines = []
    try:
        engines = [i.identifier for i in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    except Exception:  # pragma: no cover - very old builds
        pass
    # EEVEE was renamed in 4.2; pick whichever this build actually has.
    eevee = next((e for e in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT") if e in engines), None)
    draco = False
    try:
        lib = os.path.join(bpy.utils.system_resource("DATAFILES"), "..", "lib", "libbf_intern_draco_bridge.so")
        draco = os.path.exists(os.path.realpath(lib))
    except Exception:
        draco = False
    return {
        "blenderVersion": bpy.app.version_string,
        "blenderTuple": list(bpy.app.version),
        "pythonVersion": sys.version.split()[0],
        "platform": sys.platform,
        "background": bool(bpy.app.background),
        "engines": engines,
        "eevee": eevee,
        "draco": draco,
        "smartProject": hasattr(bpy.ops.uv, "smart_project"),
        "gltfImport": hasattr(bpy.ops.import_scene, "gltf"),
        "objImport": hasattr(bpy.ops.wm, "obj_import"),
        "fkImport": hasattr(bpy.ops.import_scene, "fbx"),
    }


CAPS: Dict[str, Any] = {}


def _preferred_engine(requested: Optional[str]) -> Optional[str]:
    """Maps a requested engine onto one this Blender really has."""
    engines = CAPS.get("engines", [])
    if requested == "BLENDER_EEVEE":
        return CAPS.get("eevee")
    if requested == "CYCLES" and "CYCLES" in engines:
        return "CYCLES"
    if requested == "WORKBENCH" and "BLENDER_WORKBENCH" in engines:
        return "BLENDER_WORKBENCH"
    return CAPS.get("eevee") or (engines[0] if engines else None)


# ============================================================================
# materials — real Principled BSDF, real procedural nodes
# ============================================================================

# Physical presets. Values are the kind of numbers a PBR author would type:
# asphalt is dark, rough, slightly specular; sand is bright and matte; water is
# nearly smooth with low roughness and high specular.
PRESETS: Dict[str, Dict[str, Any]] = {
    "asphalt": {"base": (0.045, 0.047, 0.052), "rough": 0.92, "metal": 0.0, "noise": 120.0, "bump": 0.35},
    "paint_white": {"base": (0.88, 0.88, 0.86), "rough": 0.55, "metal": 0.0, "noise": 40.0, "bump": 0.05},
    "concrete": {"base": (0.42, 0.41, 0.38), "rough": 0.88, "metal": 0.0, "noise": 60.0, "bump": 0.18},
    "sand": {"base": (0.76, 0.66, 0.46), "rough": 0.95, "metal": 0.0, "noise": 220.0, "bump": 0.12},
    "water": {"base": (0.02, 0.09, 0.13), "rough": 0.06, "metal": 0.0, "noise": 8.0, "bump": 0.02},
    "rock": {"base": (0.28, 0.27, 0.25), "rough": 0.85, "metal": 0.0, "noise": 35.0, "bump": 0.45},
    "foliage": {"base": (0.06, 0.22, 0.05), "rough": 0.78, "metal": 0.0, "noise": 90.0, "bump": 0.2},
    "bark": {"base": (0.15, 0.10, 0.06), "rough": 0.9, "metal": 0.0, "noise": 70.0, "bump": 0.5},
    "glass": {"base": (0.85, 0.92, 0.95), "rough": 0.03, "metal": 0.0, "noise": 0.0, "bump": 0.0},
    "metal": {"base": (0.62, 0.64, 0.66), "rough": 0.28, "metal": 1.0, "noise": 30.0, "bump": 0.05},
    "none": {"base": (0.6, 0.6, 0.6), "rough": 0.5, "metal": 0.0, "noise": 0.0, "bump": 0.0},
}


def principled_of(mat: Any) -> Any:
    """Returns the Principled BSDF node, whatever the socket layout of this build."""
    if not mat.use_nodes:
        mat.use_nodes = True
    tree = mat.node_tree
    for node in tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    node = tree.nodes.new("ShaderNodeBsdfPrincipled")
    out = next((n for n in tree.nodes if n.type == "OUTPUT_MATERIAL"), None) or tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(node.outputs["BSDF"], out.inputs["Surface"])
    return node


def set_principled(node: Any, *, base=None, rough=None, metal=None, emission=None) -> Dict[str, Any]:
    """Sets only the sockets this Blender version exposes (4.x dropped 'Specular')."""
    applied: Dict[str, Any] = {}
    inputs = node.inputs
    if base is not None and "Base Color" in inputs:
        inputs["Base Color"].default_value = (base[0], base[1], base[2], 1.0)
        applied["baseColor"] = list(base)
    if rough is not None and "Roughness" in inputs:
        inputs["Roughness"].default_value = float(rough)
        applied["roughness"] = float(rough)
    if metal is not None and "Metallic" in inputs:
        inputs["Metallic"].default_value = float(metal)
        applied["metallic"] = float(metal)
    if emission is not None and "Emission Strength" in inputs:
        inputs["Emission Strength"].default_value = float(emission)
        applied["emissionStrength"] = float(emission)
    return applied


def add_bump_noise(node: Any, *, scale: float, strength: float) -> bool:
    """Procedural micro-relief: noise → bump → normal. Cheap, no textures on disk."""
    if strength <= 0 or scale <= 0:
        return False
    tree = node.id_data
    noise = tree.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = scale
    if "Detail" in noise.inputs:
        noise.inputs["Detail"].default_value = 6.0
    bump = tree.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = strength
    tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    tree.links.new(bump.outputs["Normal"], node.inputs["Normal"])
    return True


def op_material_create(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    name = str(command.get("name") or "NexoMaterial")
    preset_name = str(command.get("preset") or "none")
    preset = PRESETS.get(preset_name, PRESETS["none"])
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    node = principled_of(mat)
    base = _vec(command.get("baseColor"), preset["base"])
    rough = command.get("roughness", preset["rough"])
    metal = command.get("metallic", preset["metal"])
    applied = set_principled(node, base=base, rough=rough, metal=metal)
    noise_scale = float(command.get("noiseScale", preset["noise"]))
    bumped = add_bump_noise(node, scale=noise_scale, strength=preset["bump"])
    mat["nexo_preset"] = preset_name

    assigned_to = None
    if command.get("assignTo"):
        target = _obj(str(command["assignTo"]))
        if target.type == "MESH":
            if target.data.materials:
                target.data.materials[0] = mat
            else:
                target.data.materials.append(mat)
            assigned_to = target.name
    return {
        "material": mat.name,
        "preset": preset_name,
        "applied": applied,
        "proceduralBump": bumped,
        "assignedTo": assigned_to,
    }


def op_material_assign(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    mat = bpy.data.materials.get(str(command.get("material") or ""))
    if mat is None:
        raise LookupError(f'No material named "{command.get("material")}"')
    mode = str(command.get("mode") or "replace")
    changed = []
    for obj in _mesh_objects(command.get("names")):
        slots = obj.data.materials
        if mode == "append" or not len(slots):
            slots.append(mat)
        else:
            slots[0] = mat
        changed.append(obj.name)
    return {"material": mat.name, "mode": mode, "objects": changed}


def op_material_set(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    mat = bpy.data.materials.get(str(command.get("material") or ""))
    if mat is None:
        raise LookupError(f'No material named "{command.get("material")}"')
    node = principled_of(mat)
    base = _vec(command["baseColor"]) if command.get("baseColor") else None
    applied = set_principled(
        node,
        base=base,
        rough=command.get("roughness"),
        metal=command.get("metallic"),
        emission=command.get("emissionStrength"),
    )
    return {"material": mat.name, "applied": applied}


# ============================================================================
# scene / object operations
# ============================================================================


def op_scene_inspect(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    include_materials = bool(command.get("includeMaterials", True))
    include_meshes = bool(command.get("includeMeshes", True))
    objects = []
    for obj in bpy.context.view_layer.objects:
        entry: Dict[str, Any] = {
            "name": obj.name,
            "type": obj.type,
            "location": [round(v, 4) for v in obj.location],
            "rotation": [round(v, 4) for v in obj.rotation_euler],
            "scale": [round(v, 4) for v in obj.scale],
            "dimensions": [round(v, 4) for v in obj.dimensions],
            "parent": obj.parent.name if obj.parent else None,
            "hidden": bool(obj.hide_get()),
            "selected": bool(obj.select_get()),
        }
        if include_meshes and obj.type == "MESH":
            entry["mesh"] = {
                "vertices": len(obj.data.vertices),
                "polygons": len(obj.data.polygons),
                "triangles": _tri_count(obj),
                "uvMaps": [uv.name for uv in obj.data.uv_layers],
            }
            entry["materials"] = []
            for slot in obj.data.materials:
                if slot is None:
                    continue
                info = {"name": slot.name}
                if include_materials:
                    node = principled_of(slot)
                    inputs = {
                        k: node.inputs[k].default_value
                        for k in ("Base Color", "Roughness", "Metallic")
                        if k in node.inputs
                    }
                    base = inputs.get("Base Color")
                    info["values"] = {
                        "baseColor": [round(base[0], 4), round(base[1], 4), round(base[2], 4)] if base else None,
                        "roughness": round(float(inputs["Roughness"]), 4) if "Roughness" in inputs else None,
                        "metallic": round(float(inputs["Metallic"]), 4) if "Metallic" in inputs else None,
                        "preset": slot.get("nexo_preset"),
                    }
                entry["materials"].append(info)
        if obj.type == "ARMATURE":
            entry["bones"] = [b.name for b in obj.data.bones][:60]
        objects.append(entry)

    total_tris = sum(_tri_count(o) for o in bpy.context.view_layer.objects)
    return {
        "scene": bpy.context.scene.name,
        "file": bpy.data.filepath or None,
        "objects": objects,
        "counts": {
            "objects": len(objects),
            "meshes": sum(1 for o in objects if o["type"] == "MESH"),
            "armatures": sum(1 for o in objects if o["type"] == "ARMATURE"),
            "materials": len(bpy.data.materials),
            "images": len(bpy.data.images),
            "triangles": total_tris,
        },
        "selected": [o.name for o in bpy.context.selected_objects],
        "blender": bpy.app.version_string,
    }


def op_scene_stats(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    objs = list(bpy.context.view_layer.objects)
    return {
        "scene": bpy.context.scene.name,
        "objects": len(objs),
        "meshes": sum(1 for o in objs if o.type == "MESH"),
        "triangles": sum(_tri_count(o) for o in objs),
        "materials": len(bpy.data.materials),
        "images": len(bpy.data.images),
        "fileBytes": os.path.getsize(bpy.data.filepath) if bpy.data.filepath and os.path.exists(bpy.data.filepath) else None,
        "dirty": bool(bpy.data.is_dirty),
    }


def op_scene_frame(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    scene = bpy.context.scene
    if command.get("frame") is not None:
        scene.frame_set(int(command["frame"]))
    return {"frame": scene.frame_current, "start": scene.frame_start, "end": scene.frame_end}


PRIMITIVES: Dict[str, str] = {
    "cube": "primitive_cube_add",
    "plane": "primitive_plane_add",
    "cylinder": "primitive_cylinder_add",
    "cone": "primitive_cone_add",
    "sphere": "primitive_uv_sphere_add",
    "torus": "primitive_torus_add",
    "circle": "primitive_circle_add",
    "grid": "primitive_grid_add",
}


def op_object_create(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    kind = str(command.get("kind") or "cube")
    op_name = PRIMITIVES.get(kind)
    if not op_name:
        raise ValueError(f'Unsupported primitive "{kind}"')
    size = float(command.get("size") or 1.0)
    # The geometry keyword differs per primitive *and* per Blender version:
    # a torus takes major_radius/minor_radius, a cone radius1/radius2, a cylinder
    # radius+depth, a cube/plane `size`. Passing the wrong one raises
    # "keyword \"radius\" unrecognized" — which is exactly what a real Studio run
    # hit for a torus. So: try the version-appropriate spellings in order and let
    # Blender itself tell us which one it accepts. The final attempt is bare, so a
    # primitive is always created at default size rather than failing outright.
    candidates: List[Dict[str, Any]] = []
    if kind in ("cube", "plane"):
        candidates.append({"size": size})
    elif kind == "grid":
        candidates.append({"x_subdivisions": 10, "y_subdivisions": 10, "size": size})
        candidates.append({"size": size})
    elif kind == "circle":
        candidates.append({"radius": size, "vertices": 32})
        candidates.append({"radius": size})
    elif kind == "torus":
        candidates.append({"major_radius": size, "minor_radius": size * 0.25})
        candidates.append({"abso_major_rad": size * 1.25, "abso_minor_rad": size * 0.25})
    elif kind == "cone":
        candidates.append({"radius1": size, "radius2": 0.0, "depth": size * 2.0})
        candidates.append({"radius1": size, "depth": size * 2.0})
    elif kind == "cylinder":
        candidates.append({"radius": size, "depth": size * 2.0})
        candidates.append({"radius": size})
    else:  # sphere
        candidates.append({"radius": size, "segments": 32, "ring_count": 16})
        candidates.append({"radius": size})
    candidates.append({})  # last resort: Blender's defaults, still a real object

    last_error = None
    for geometry in candidates:
        try:
            getattr(bpy.ops.mesh, op_name)(location=_vec(command.get("position")), **geometry)
            break
        except Exception as exc:  # noqa: BLE001 — we probe each spelling in turn
            last_error = exc
            # Only a keyword rejection justifies trying the next spelling; a real
            # failure (no context, etc.) is reported as-is.
            if "unrecognized" not in str(exc) and "Converting py args" not in str(exc):
                raise
    else:
        raise RuntimeError(f'Could not create a {kind}: {last_error}')
    obj = bpy.context.active_object
    if command.get("name"):
        obj.name = str(command["name"])
    if command.get("rotation"):
        obj.rotation_euler = _vec(command["rotation"])
    if command.get("scale"):
        obj.scale = _vec(command["scale"], (1.0, 1.0, 1.0))
    collection = command.get("collection")
    if collection:
        target = bpy.data.collections.get(str(collection))
        if target and obj.name not in target.objects:
            for coll in list(obj.users_collection):
                coll.objects.unlink(obj)
            target.objects.link(obj)
    bpy.context.view_layer.update()
    return {
        "name": obj.name,
        "kind": kind,
        "location": [round(v, 4) for v in obj.location],
        "dimensions": [round(v, 4) for v in obj.dimensions],
        "triangles": _tri_count(obj),
    }


def op_object_transform(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    obj = _obj(str(command.get("name") or ""))
    if command.get("position") is not None:
        obj.location = _vec(command["position"])
    if command.get("rotation") is not None:
        obj.rotation_euler = _vec(command["rotation"])
    if command.get("scale") is not None:
        obj.scale = _vec(command["scale"], (1.0, 1.0, 1.0))
    bpy.context.view_layer.update()
    return {
        "name": obj.name,
        "location": [round(v, 4) for v in obj.location],
        "rotation": [round(v, 4) for v in obj.rotation_euler],
        "scale": [round(v, 4) for v in obj.scale],
        "dimensions": [round(v, 4) for v in obj.dimensions],
    }


def op_object_duplicate(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    src = _obj(str(command.get("name") or ""))
    copy = src.copy()
    # `linked=True` shares mesh data: duplicating a fence post 200× costs one mesh.
    if not command.get("linked"):
        copy.data = src.data.copy()
    copy.name = str(command.get("newName") or f"{src.name}_copy")
    for coll in src.users_collection:
        coll.objects.link(copy)
    copy.location = [
        src.location[0] + _vec(command.get("offset"))[0],
        src.location[1] + _vec(command.get("offset"))[1],
        src.location[2] + _vec(command.get("offset"))[2],
    ]
    bpy.context.view_layer.update()
    return {"source": src.name, "name": copy.name, "linked": bool(command.get("linked"))}


def op_object_delete(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    deleted, missing = [], []
    for name in command.get("names") or []:
        obj = bpy.data.objects.get(str(name))
        if obj is None:
            missing.append(str(name))
            continue
        bpy.data.objects.remove(obj, do_unlink=True)
        deleted.append(str(name))
    if not deleted:
        raise LookupError("None of those objects exist, so nothing was deleted.")
    bpy.context.view_layer.update()
    return {"deleted": deleted, "missing": missing}


def op_object_rename(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    obj = _obj(str(command.get("name") or ""))
    old = obj.name
    obj.name = str(command.get("newName") or old)
    return {"old": old, "name": obj.name}


def op_object_select(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    if command.get("exclusive", True):
        _deselect_all()
    selected = []
    for obj in _require_objects(command.get("names")):
        obj.select_set(True)
        selected.append(obj.name)
    if selected:
        bpy.context.view_layer.objects.active = bpy.data.objects[selected[0]]
    return {"selected": selected, "count": len(selected)}


def op_object_join(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    objs = _mesh_objects(command.get("names"))
    if len(objs) < 2:
        raise ValueError("Joining needs at least two mesh objects.")
    _deselect_all()
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    before = sum(_tri_count(o) for o in objs)
    bpy.ops.object.join()
    joined = bpy.context.active_object
    if command.get("name"):
        joined.name = str(command["name"])
    return {
        "name": joined.name,
        "sources": [o.name for o in objs],
        "triangles": _tri_count(joined),
        "trianglesBefore": before,
    }


# ============================================================================
# modifiers, optimisation, UV
# ============================================================================


def op_modifier_add(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    obj = _obj(str(command.get("name") or ""))
    mtype = str(command.get("type") or "")
    if mtype not in {"SUBSURF", "BEVEL", "SOLIDIFY", "ARRAY", "MIRROR", "DISPLACE", "DECIMATE", "WEIGHTED_NORMAL"}:
        raise ValueError(f'Unsupported modifier "{mtype}"')
    mod = obj.modifiers.new(name=f"nexo_{mtype.lower()}", type=mtype)
    if mtype == "SUBSURF":
        mod.levels = int(command.get("levels", 1))
        mod.render_levels = mod.levels
    elif mtype == "BEVEL":
        mod.width = float(command.get("width", 0.02))
        mod.segments = 2
    elif mtype == "SOLIDIFY":
        mod.thickness = float(command.get("width", 0.05))
    elif mtype == "ARRAY":
        mod.count = int(command.get("count", 2))
        offset = _vec(command.get("offset"), (1.0, 0.0, 0.0))
        mod.use_relative_offset = False
        mod.use_constant_offset = True
        mod.constant_offset_displace = offset
    elif mtype == "MIRROR":
        axis = _vec(command.get("offset"), (1.0, 0.0, 0.0))
        mod.use_axis[0] = axis[0] > 0.5
        mod.use_axis[1] = axis[1] > 0.5
        mod.use_axis[2] = axis[2] > 0.5
    elif mtype == "DECIMATE":
        ratio = 1.0 / max(1, int(command.get("levels", 1)) + 1)
        mod.ratio = max(0.01, min(1.0, ratio))
    before = _tri_count(obj)
    applied = bool(command.get("apply"))
    if applied:
        _activate(obj)
        bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.context.view_layer.update()
    return {
        "object": obj.name,
        "modifier": mod.name,
        "type": mtype,
        "applied": applied,
        "trianglesBefore": before,
        "trianglesAfter": _tri_count(obj),
    }


def op_mesh_optimise(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    angle = math.radians(float(command.get("angle", 5.0)))
    merge = float(command.get("merge", 0.0001))
    results = []
    objs = _mesh_objects(command.get("names"))
    for index, obj in enumerate(objs):
        before = _tri_count(obj)
        _activate(obj)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.remove_doubles(threshold=merge)
        bpy.ops.mesh.dissolve_limited(angle_limit=angle)
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode="OBJECT")
        after = _tri_count(obj)
        results.append({"object": obj.name, "trianglesBefore": before, "trianglesAfter": after})
        progress(step=index + 1, total=len(objs), note=f"optimised {obj.name}")
    total_before = sum(r["trianglesBefore"] for r in results)
    total_after = sum(r["trianglesAfter"] for r in results)
    return {
        "objects": results,
        "trianglesBefore": total_before,
        "trianglesAfter": total_after,
        "savedPercent": round(100.0 * (1 - (total_after / total_before)), 1) if total_before else 0.0,
    }


def op_uv_unwrap(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    method = str(command.get("method") or "smart")
    angle_limit = math.radians(float(command.get("angleLimit", 66.0)))
    margin = float(command.get("margin", 0.02))
    out = []
    objs = _mesh_objects(command.get("names"))
    for obj in objs:
        _activate(obj)
        if not obj.data.uv_layers:
            obj.data.uv_layers.new(name="UVMap")
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        if method == "smart" and CAPS.get("smartProject"):
            bpy.ops.uv.smart_project(angle_limit=angle_limit, island_margin=margin)
        elif method == "cube":
            bpy.ops.uv.cube_project(cube_size=1.0)
        elif method == "sphere":
            bpy.ops.uv.sphere_project()
        else:
            bpy.ops.uv.cylinder_project()
        bpy.ops.object.mode_set(mode="OBJECT")
        out.append({"object": obj.name, "method": method, "uvMaps": [uv.name for uv in obj.data.uv_layers]})
    return {"objects": out}


# ============================================================================
# export / import — the part that feeds NEXO
# ============================================================================


def _select_for_export(selection: bool) -> int:
    if not selection:
        return 0
    count = len(bpy.context.selected_objects)
    if count == 0:
        raise ValueError("Nothing is selected, and selection-only export was requested.")
    return count


def op_asset_export(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    file_name = str(command.get("fileName") or "nexo-asset.glb")
    if not file_name.lower().endswith(".glb"):
        file_name += ".glb"
    path = workspace_path("exports", file_name)
    selection = bool(command.get("selection", True))
    selected = _select_for_export(selection)

    tris = command.get("tris")
    if tris:
        # Triangle budget: decimate the biggest contributors until it fits.
        objs = [o for o in (bpy.context.selected_objects if selection else bpy.context.view_layer.objects) if o.type == "MESH"]
        total = sum(_tri_count(o) for o in objs)
        if total > int(tris):
            ratio = max(0.05, min(1.0, float(tris) / float(total)))
            for obj in objs:
                mod = obj.modifiers.new(name="nexo_budget", type="DECIMATE")
                mod.ratio = ratio
            progress(note=f"decimating {total} → ~{int(tris)} triangles")
            for obj in objs:
                _activate(obj)
                for mod in [m for m in obj.modifiers if m.name == "nexo_budget"]:
                    bpy.ops.object.modifier_apply(modifier=mod.name)

    kwargs: Dict[str, Any] = {
        "filepath": path,
        "export_format": "GLB",
        "use_selection": selection,
        "export_apply": bool(command.get("applyModifiers", True)),
        # Preserve what the game needs: hierarchy, materials, UVs, skin, animation.
        "export_yup": True,
        "export_materials": "EXPORT",
        "export_skins": True,
        "export_animations": True,
        "export_texcoords": True,
        "export_normals": True,
    }
    draco = bool(command.get("draco"))
    if draco:
        if not CAPS.get("draco"):
            raise RuntimeError(
                "This Blender build has no Draco library, so Draco compression is unavailable. Retry with draco:false."
            )
        kwargs.update(
            export_draco_mesh_compression_enable=True,
            export_draco_mesh_compression_level=6,
        )
    progress(note="exporting GLB")
    bpy.ops.export_scene.gltf(**kwargs)
    if not os.path.exists(path):
        raise RuntimeError("The glTF exporter returned without writing a file.")
    size = os.path.getsize(path)
    if size < 32:
        raise RuntimeError(f"The exported GLB is only {size} bytes — treating that as a failure.")
    return {
        "fileName": file_name,
        "bytes": size,
        "selection": selection,
        "selectedObjects": selected,
        "draco": draco and CAPS.get("draco", False),
        "applyModifiers": bool(command.get("applyModifiers", True)),
        "triangles": sum(_tri_count(o) for o in bpy.context.selected_objects) if selection else sum(_tri_count(o) for o in bpy.context.view_layer.objects),
    }


def op_asset_import(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    file_name = str(command.get("fileName") or "")
    path = os.path.join(os.path.realpath(os.path.join(WORKSPACE, "imports")), _safe_name(file_name))
    if not os.path.exists(path):
        raise FileNotFoundError(f'"{file_name}" is not in the bridge imports folder.')
    before = set(bpy.data.objects.keys())
    lower = file_name.lower()
    if lower.endswith(".glb") or lower.endswith(".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif lower.endswith(".obj") and CAPS.get("objImport"):
        bpy.ops.wm.obj_import(filepath=path)
    elif lower.endswith(".fbx") and CAPS.get("fbxImport"):
        bpy.ops.import_scene.fbx(filepath=path)
    elif lower.endswith(".stl"):
        bpy.ops.wm.stl_import(filepath=path)
    else:
        raise ValueError(f"Unsupported import format for {file_name}")
    added = [name for name in bpy.data.objects.keys() if name not in before]
    collection = command.get("collection")
    if collection:
        target = bpy.data.collections.get(str(collection))
        if target:
            for name in added:
                obj = bpy.data.objects[name]
                for coll in list(obj.users_collection):
                    coll.objects.unlink(obj)
                target.objects.link(obj)
    return {"fileName": file_name, "added": added, "count": len(added)}


# ============================================================================
# rigging and animation — a real armature, real weights, real keyframes
# ============================================================================

# Mixamo-compatible bone names, so retargeting onto standard animation libraries
# works without renaming anything.
HUMAN_BONES: List[Tuple[str, str, Tuple[float, float, float], Tuple[float, float, float]]] = [
    # (bone, parent, head, tail) — measured for a 1.8 m character, scaled at build time
    ("Hips", None, (0.0, 0.0, 0.95), (0.0, 0.0, 1.08)),
    ("Spine", "Hips", (0.0, 0.0, 1.08), (0.0, 0.0, 1.24)),
    ("Spine1", "Spine", (0.0, 0.0, 1.24), (0.0, 0.0, 1.40)),
    ("Neck", "Spine1", (0.0, 0.0, 1.48), (0.0, 0.0, 1.60)),
    ("Head", "Neck", (0.0, 0.0, 1.60), (0.0, 0.0, 1.78)),
    ("LeftShoulder", "Spine1", (0.03, 0.0, 1.44), (0.18, 0.0, 1.44)),
    ("LeftArm", "LeftShoulder", (0.18, 0.0, 1.44), (0.44, 0.0, 1.44)),
    ("LeftForeArm", "LeftArm", (0.44, 0.0, 1.44), (0.68, 0.0, 1.44)),
    ("LeftHand", "LeftForeArm", (0.68, 0.0, 1.44), (0.78, 0.0, 1.44)),
    ("RightShoulder", "Spine1", (-0.03, 0.0, 1.44), (-0.18, 0.0, 1.44)),
    ("RightArm", "RightShoulder", (-0.18, 0.0, 1.44), (-0.44, 0.0, 1.44)),
    ("RightForeArm", "RightArm", (-0.44, 0.0, 1.44), (-0.68, 0.0, 1.44)),
    ("RightHand", "RightForeArm", (-0.68, 0.0, 1.44), (-0.78, 0.0, 1.44)),
    ("LeftUpLeg", "Hips", (0.09, 0.0, 0.92), (0.09, 0.0, 0.52)),
    ("LeftLeg", "LeftUpLeg", (0.09, 0.0, 0.52), (0.09, 0.0, 0.10)),
    ("LeftFoot", "LeftLeg", (0.09, 0.0, 0.10), (0.09, 0.14, 0.03)),
    ("RightUpLeg", "Hips", (-0.09, 0.0, 0.92), (-0.09, 0.0, 0.52)),
    ("RightLeg", "RightUpLeg", (-0.09, 0.0, 0.52), (-0.09, 0.0, 0.10)),
    ("RightFoot", "RightLeg", (-0.09, 0.0, 0.10), (-0.09, 0.14, 0.03)),
]


def op_rig_humanoid(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    name = str(command.get("name") or "NexoRig")
    height = float(command.get("height") or 1.8)
    position = _vec(command.get("position"))
    scale = height / 1.8
    armature_data = bpy.data.armatures.new(f"{name}_data")
    armature = bpy.data.objects.new(name, armature_data)
    bpy.context.collection.objects.link(armature)
    armature.location = position
    _activate(armature)
    bpy.ops.object.mode_set(mode="EDIT")
    created: Dict[str, Any] = {}
    for bone_name, parent, head, tail in HUMAN_BONES:
        bone = armature_data.edit_bones.new(bone_name)
        bone.head = (head[0] * scale, head[1] * scale, head[2] * scale)
        bone.tail = (tail[0] * scale, tail[1] * scale, tail[2] * scale)
        if parent and parent in created:
            bone.parent = created[parent]
            bone.use_connect = False
        created[bone_name] = bone
    bpy.ops.object.mode_set(mode="OBJECT")
    for bone in armature.pose.bones:
        bone.rotation_mode = "XYZ"
    bpy.context.view_layer.update()
    return {
        "name": armature.name,
        "bones": [b.name for b in armature.data.bones],
        "count": len(armature.data.bones),
        "height": height,
        "position": [round(v, 3) for v in armature.location],
        "namingScheme": "Mixamo-compatible (retarget-ready)",
    }


def op_rig_skin(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    armature = _obj(str(command.get("armature") or ""))
    if armature.type != "ARMATURE":
        raise ValueError(f'"{armature.name}" is not an armature.')
    meshes = _mesh_objects(command.get("names"))
    _deselect_all()
    for mesh in meshes:
        mesh.select_set(True)
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature
    progress(note="computing automatic weights")
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    bpy.context.view_layer.update()
    return {
        "armature": armature.name,
        "meshes": [
            {
                "object": m.name,
                "vertexGroups": len(m.vertex_groups),
                "modifiers": [mod.type for mod in m.modifiers],
            }
            for m in meshes
        ],
    }


# Procedural locomotion. Real keyframes on real bones — not a shader trick.
MOTION_PRESETS: Dict[str, Dict[str, Any]] = {
    "idle": {"length": 96, "swing": 0.0, "legLift": 0.0, "bob": 0.02, "armSwing": 0.03},
    "walk": {"length": 32, "swing": 0.5, "legLift": 0.35, "bob": 0.03, "armSwing": 0.3},
    "run": {"length": 24, "swing": 0.85, "legLift": 0.7, "bob": 0.06, "armSwing": 0.6},
    "turn": {"length": 48, "swing": 0.0, "legLift": 0.1, "bob": 0.01, "armSwing": 0.05},
}


def op_anim_action(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    obj = _obj(str(command.get("name") or ""))
    preset_name = str(command.get("preset") or "walk")
    preset = MOTION_PRESETS.get(preset_name, MOTION_PRESETS["walk"])
    length = int(command.get("length") or preset["length"])
    action_name = str(command.get("actionName") or f"Nexo_{preset_name}")
    scene = bpy.context.scene

    if obj.animation_data is None:
        obj.animation_data_create()
    action = bpy.data.actions.new(action_name)
    obj.animation_data.action = action

    keyframes = 0
    if obj.type == "ARMATURE":
        cycle = max(2, length // 4)
        for bone_name, phase in (
            ("LeftUpLeg", 0.0),
            ("RightUpLeg", 0.5),
            ("LeftArm", 0.5),
            ("RightArm", 0.0),
        ):
            bone = obj.pose.bones.get(bone_name)
            if bone is None:
                continue
            for step in range(5):
                frame = 1 + int(step * (cycle / 4))
                swing = math.sin((step / 4.0 + phase) * 2 * math.pi) * preset["swing"]
                bone.rotation_euler[0] = swing
                bone.keyframe_insert("rotation_euler", frame=frame)
                keyframes += 1
        # Vertical bob on the hips sells the locomotion more than anything else.
        hips = obj.pose.bones.get("Hips")
        if hips:
            for step in range(5):
                frame = 1 + int(step * (cycle / 4))
                hips.location[2] = abs(math.sin((step / 4.0) * 2 * math.pi)) * preset["bob"]
                hips.keyframe_insert("location", frame=frame)
                keyframes += 1
    else:
        for step, (frame, rot) in enumerate(((1, -0.1), (length // 2, 0.1), (length, -0.1))):
            obj.rotation_euler[1] = rot * preset["armSwing"]
            obj.keyframe_insert("rotation_euler", frame=frame)
            keyframes += 1

    # Blender 4.4+ replaced `Action.fcurves` with layered actions (`action.layers`).
    fcurve_count = 0
    if hasattr(action, "fcurves"):
        fcurve_count = len(action.fcurves)
    else:
        for layer in getattr(action, "layers", []):
            for strip in getattr(layer, "strips", []):
                for bag in getattr(strip, "channelbags", []):
                    fcurve_count += len(getattr(bag, "fcurves", []))
    scene.frame_start = 1
    scene.frame_end = max(scene.frame_end, length)
    return {
        "name": obj.name,
        "preset": preset_name,
        "action": action.name,
        "frames": length,
        "keyframes": keyframes,
        "fcurves": fcurve_count,
        "bones": [b.name for b in obj.pose.bones][:8] if obj.type == "ARMATURE" else [],
    }


# ============================================================================
# render
# ============================================================================


def ensure_camera(fov_margin: float = 1.45) -> Any:
    """
    A render needs a camera; frame one around the scene bounds if there is none.

    The distance is derived from the bounding radius and the camera's *actual*
    field of view rather than a guessed multiplier: `radius * k` framed a lone 2 m
    cube edge-to-edge, which looks like a broken preview even though the render is
    correct. Using tan(fov/2) means any scene — a single box or a whole street —
    lands inside the frame with the same margin.
    """
    for obj in bpy.context.scene.objects:
        if obj.type == "CAMERA":
            return obj

    cam_data = bpy.data.cameras.new("NexoPreviewCam")
    cam = bpy.data.objects.new("NexoPreviewCam", cam_data)
    bpy.context.collection.objects.link(cam)
    bpy.context.scene.camera = cam

    points: List["mathutils.Vector"] = []
    for obj in bpy.context.view_layer.objects:
        if obj.type != "MESH" or not obj.visible_get():
            continue
        points.extend([obj.matrix_world @ mathutils.Vector(corner) for corner in obj.bound_box])
    if points:
        center = sum(points, mathutils.Vector()) / len(points)
        radius = max((p - center).length for p in points) or 1.0
    else:
        center, radius = mathutils.Vector((0.0, 0.0, 0.0)), 2.0

    # Fit the sphere: distance so the radius subtends half the (smaller) FOV.
    half_fov = min(cam_data.angle_x, cam_data.angle_y * 1.0) / 2.0
    distance = (radius * fov_margin) / max(0.05, math.tan(half_fov))

    # Three-quarter view from the front-right, slightly above the centre.
    direction = mathutils.Vector((0.62, -0.72, 0.32)).normalized()
    cam.location = center + direction * distance
    look = center - cam.location
    cam.rotation_euler = look.to_track_quat("-Z", "Y").to_euler()
    cam_data.lens = 50.0
    return cam


def ensure_light() -> bool:
    for obj in bpy.context.scene.objects:
        if obj.type == "LIGHT":
            return False
    light_data = bpy.data.lights.new("NexoKeyLight", type="SUN")
    light_data.energy = 4.0
    light = bpy.data.objects.new("NexoKeyLight", light_data)
    light.rotation_euler = (math.radians(55), 0.0, math.radians(35))
    bpy.context.collection.objects.link(light)
    world = bpy.context.scene.world or bpy.data.worlds.new("NexoWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.05, 0.07, 0.10, 1.0)
        bg.inputs[1].default_value = 1.0
    return True


def op_render_preview(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    file_name = str(command.get("fileName") or "preview.png")
    if not file_name.lower().endswith(".png"):
        file_name += ".png"
    path = workspace_path("renders", file_name)
    scene = bpy.context.scene
    created_light = ensure_light()
    ensure_camera()
    engine = _preferred_engine(command.get("engine"))
    if engine:
        scene.render.engine = engine
    scene.render.resolution_x = int(command.get("width") or 960)
    scene.render.resolution_y = int(command.get("height") or 540)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = path
    if command.get("frame"):
        scene.frame_set(int(command["frame"]))
    if scene.render.engine == "CYCLES" and command.get("samples"):
        scene.cycles.samples = int(command["samples"])
    elif command.get("samples") and hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = int(command["samples"])
    progress(note=f"rendering with {scene.render.engine}")
    bpy.ops.render.render(write_still=True)
    if not os.path.exists(path):
        raise RuntimeError("Blender finished rendering but wrote no PNG.")
    return {
        "fileName": file_name,
        "bytes": os.path.getsize(path),
        "engine": scene.render.engine,
        "width": scene.render.resolution_x,
        "height": scene.render.resolution_y,
        "createdLight": created_light,
    }


# ============================================================================
# project
# ============================================================================


def op_project_save(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    if command.get("fileName"):
        path = workspace_path("projects", str(command["fileName"]))
        bpy.ops.wm.save_as_mainfile(filepath=path)
    else:
        if not bpy.data.filepath:
            raise RuntimeError("This scene has never been saved; provide a fileName.")
        bpy.ops.wm.save_mainfile()
        path = bpy.data.filepath
    return {"file": os.path.basename(path), "bytes": os.path.getsize(path), "pathInWorkspace": path.startswith(WORKSPACE)}


def op_project_open(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    name = str(command.get("fileName") or "")
    path = os.path.join(os.path.realpath(os.path.join(WORKSPACE, "projects")), _safe_name(name))
    if not os.path.exists(path):
        raise FileNotFoundError(f'"{name}" is not in the bridge projects folder.')
    bpy.ops.wm.open_mainfile(filepath=path)
    return {"file": os.path.basename(path), "objects": len(bpy.data.objects)}


# ============================================================================
# system
# ============================================================================


HISTORY: "queue.deque" = queue.deque(maxlen=MAX_HISTORY)  # type: ignore[assignment]


def op_system_ping(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    return {
        "blenderVersion": bpy.app.version_string,
        "addonVersion": ADDON_VERSION,
        "pythonVersion": sys.version.split()[0],
        "scene": bpy.context.scene.name,
        "file": bpy.data.filepath or None,
        "background": bool(bpy.app.background),
    }


def op_system_history(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    limit = int(command.get("limit") or 20)
    return {"entries": list(HISTORY)[-limit:][::-1]}


DISPATCH: Dict[str, Callable[[Dict[str, Any], Callable[..., None]], Dict[str, Any]]] = {
    "system.ping": op_system_ping,
    "system.history": op_system_history,
    "scene.inspect": op_scene_inspect,
    "scene.stats": op_scene_stats,
    "scene.frame": op_scene_frame,
    "object.create": op_object_create,
    "object.transform": op_object_transform,
    "object.duplicate": op_object_duplicate,
    "object.delete": op_object_delete,
    "object.rename": op_object_rename,
    "object.select": op_object_select,
    "object.join": op_object_join,
    "material.create": op_material_create,
    "material.assign": op_material_assign,
    "material.set": op_material_set,
    "modifier.add": op_modifier_add,
    "mesh.optimise": op_mesh_optimise,
    "uv.unwrap": op_uv_unwrap,
    "asset.export": op_asset_export,
    "asset.import": op_asset_import,
    "rig.humanoid": op_rig_humanoid,
    "rig.skin": op_rig_skin,
    "anim.action": op_anim_action,
    "render.preview": op_render_preview,
    "project.save": op_project_save,
    "project.open": op_project_open,
}


def execute(command: Dict[str, Any], progress: Callable[..., None]) -> Dict[str, Any]:
    """
    Runs one command. This is the only place that touches bpy for a request.

    Unknown names are refused here too (belt and braces with the bridge): an add-on
    that trusts its input is one refactor away from being an RPC hole.
    """
    name = str(command.get("name") or "")
    args = command.get("args") or {}
    if name not in DISPATCH:
        raise ValueError(f'Unknown command "{name}"')
    if not isinstance(args, dict):
        raise ValueError("Command arguments must be an object.")
    started = time.time()
    try:
        result = DISPATCH[name](args, progress)
        HISTORY.append(
            {"command": name, "ok": True, "ms": int((time.time() - started) * 1000), "at": time.time()}
        )
        return result
    except Exception as err:  # noqa: BLE001 - translated for the caller below
        HISTORY.append(
            {
                "command": name,
                "ok": False,
                "error": str(err),
                "ms": int((time.time() - started) * 1000),
                "at": time.time(),
            }
        )
        raise


# ============================================================================
# transport: WebSocket client (stdlib only — Blender has no third-party ws lib)
# ============================================================================


class WsClient:
    """
    A minimal RFC 6455 client: text frames only, no extensions.

    Written by hand because Blender's Python has no `websockets` package and
    asking a user to pip-install into Blender's interpreter is how add-ons fail to
    install. ~150 lines, and it is verified against the real bridge in the tests.
    """

    def __init__(self, url: str, timeout: float = 10.0) -> None:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != "ws":
            raise ValueError("Only ws:// is supported (the bridge is loopback).")
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or 80
        self.path = parsed.path or "/"
        self.sock = socket.create_connection((self.host, self.port), timeout=timeout)
        self.sock.settimeout(None)
        self._handshake()

    def _handshake(self) -> None:
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            f"GET {self.path} HTTP/1.1\r\n"
            f"Host: {self.host}:{self.port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(request.encode())
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("Bridge closed the socket during the handshake.")
            data += chunk
            if len(data) > 65536:
                raise ConnectionError("Handshake response too large.")
        head, _, rest = data.partition(b"\r\n\r\n")
        status_line = head.split(b"\r\n", 1)[0].decode(errors="replace")
        if "101" not in status_line:
            raise ConnectionError(f"Bridge refused the WebSocket handshake: {status_line}")
        self._buffer = rest

    def send_text(self, text: str) -> None:
        payload = text.encode()
        header = bytearray([0x81])  # FIN + text
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(length.to_bytes(2, "big"))
        else:
            header.append(0x80 | 127)
            header.extend(length.to_bytes(8, "big"))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def _read_exact(self, count: int) -> bytes:
        while len(self._buffer) < count:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("Bridge closed the connection.")
            self._buffer += chunk
        out, self._buffer = self._buffer[:count], self._buffer[count:]
        return out

    def recv_text(self) -> Optional[str]:
        """Returns the next text message, or None for a control frame."""
        first = self._read_exact(2)
        opcode = first[0] & 0x0F
        length = first[1] & 0x7F
        if length == 126:
            length = int.from_bytes(self._read_exact(2), "big")
        elif length == 127:
            length = int.from_bytes(self._read_exact(8), "big")
        payload = self._read_exact(length) if length else b""
        if opcode == 0x8:
            raise ConnectionError("Bridge sent a close frame.")
        if opcode == 0x9:  # ping → pong
            self._send_control(0xA, payload)
            return None
        if opcode == 0xA:
            return None
        return payload.decode(errors="replace")

    def _send_control(self, opcode: int, payload: bytes) -> None:
        header = bytearray([0x80 | opcode])
        header.append(0x80 | len(payload))
        mask = os.urandom(4)
        header.extend(mask)
        self.sock.sendall(bytes(header) + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

    def close(self) -> None:
        try:
            self._send_control(0x8, b"")
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


# ============================================================================
# the connector — connect, join, serve, reconnect
# ============================================================================


class NexoConnector:
    """
    Holds the link to the bridge.

    Reconnection is deliberately explicit: after a drop it retries with backoff,
    and every rejoin is announced, because a silent reconnect makes "the asset
    went somewhere" impossible to explain. Commands run on the main thread via a
    queue when Blender has a UI; in background mode the loop itself is the caller.
    """

    def __init__(self, bridge_http: str = DEFAULT_BRIDGE) -> None:
        self.bridge_http = bridge_http.rstrip("/")
        self.ws_url = self.bridge_http.replace("http://", "ws://").replace("https://", "wss://") + "/blender"
        self.client: Optional[WsClient] = None
        self.status = "disconnected"
        self.last_error: Optional[str] = None
        self.blender_info: Dict[str, Any] = {}
        self.pairing_code: Optional[str] = None
        self.stats = {"commands": 0, "failures": 0, "lastCommand": None}
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    # --- connection -------------------------------------------------------
    def connect(self) -> bool:
        try:
            self.status = "connecting"
            self.client = WsClient(self.ws_url)
            self.status = "connected"
            self.last_error = None
            self._join()
            return True
        except Exception as err:  # noqa: BLE001
            self.status = "error"
            self.last_error = str(err)
            self.client = None
            _log(f"connect failed: {err}")
            return False

    def _join(self) -> None:
        assert self.client is not None
        self.client.send_text(
            json.dumps(
                {
                    "type": "join",
                    "blenderVersion": bpy.app.version_string,
                    "addonVersion": ADDON_VERSION,
                    "pythonVersion": sys.version.split()[0],
                    "platform": sys.platform,
                    "capabilities": CAPS,
                }
            )
        )
        self.status = "joined"

    def request_pairing_code(self) -> Optional[str]:
        """Asks the bridge for a pairing code to display in the Blender panel."""
        try:
            request = urllib.request.Request(
                f"{self.bridge_http}/api/bridge/pairing", data=b"{}", method="POST",
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(request, timeout=5) as response:
                payload = json.loads(response.read().decode())
            self.pairing_code = payload.get("code")
            return self.pairing_code
        except Exception as err:  # noqa: BLE001
            self.last_error = f"Could not get a pairing code: {err}"
            return None

    def disconnect(self) -> None:
        self._stop.set()
        if self.client:
            self.client.close()
        self.client = None
        self.status = "disconnected"

    # --- message loop -----------------------------------------------------
    def serve_once(self, idle_timeout: float = 1.0) -> None:
        """Handles one message (blocking up to idle_timeout)."""
        if not self.client:
            raise ConnectionError("not connected")
        try:
            self.client.sock.settimeout(idle_timeout)
            try:
                text = self.client.recv_text()
            except socket.timeout:
                return
            finally:
                self.client.sock.settimeout(None)
        except ConnectionError:
            raise
        if text is None:
            return
        try:
            message = json.loads(text)
        except json.JSONDecodeError:
            return
        self.on_message(message)

    def on_message(self, message: Dict[str, Any]) -> None:
        kind = message.get("type")
        if kind == "hello":
            self.blender_info["protocol"] = message.get("protocol")
            self.blender_info["bridgeVersion"] = message.get("bridgeVersion")
            return
        if kind == "welcome":
            self.status = "ready"
            _log("joined the NEXO bridge")
            return
        if kind == "superseded":
            self.status = "superseded"
            self.last_error = "Another Blender instance took over the bridge."
            return
        if kind == "command":
            self.handle_command(message)
            return
        if kind == "ping":
            assert self.client
            self.client.send_text(json.dumps({"type": "pong"}))

    def handle_command(self, message: Dict[str, Any]) -> None:
        assert self.client
        command_id = message.get("id")
        command = {"name": message.get("command"), "args": message.get("args") or {}}
        self.stats["commands"] += 1
        self.stats["lastCommand"] = command["name"]

        def progress(step=None, total=None, note=None):  # noqa: ANN001
            try:
                self.client.send_text(
                    json.dumps(
                        {
                            "type": "progress",
                            "id": command_id,
                            "command": command["name"],
                            "step": step,
                            "total": total,
                            "note": note,
                        }
                    )
                )
            except Exception:
                pass

        try:
            result = execute(command, progress)
            self.client.send_text(json.dumps({"type": "result", "id": command_id, "ok": True, "result": result}))
        except Exception as err:  # noqa: BLE001
            self.stats["failures"] += 1
            self.client.send_text(
                json.dumps(
                    {
                        "type": "result",
                        "id": command_id,
                        "ok": False,
                        "error": str(err) or err.__class__.__name__,
                        "where": f"nexo_blender_addon:{command['name']}",
                        "traceback": traceback.format_exc()[-2000:],
                    }
                )
            )

    def run_forever(self, max_idle: Optional[float] = None) -> None:
        """
        Serves until stopped. `max_idle` ends the loop early (tests, headless runs)
        instead of hanging a CI job forever.
        """
        started = time.time()
        while not self._stop.is_set():
            if not self.client or self.status in ("error", "disconnected", "superseded"):
                if not self.connect():
                    time.sleep(1.0)
                    if max_idle and time.time() - started > max_idle:
                        return
                    continue
            try:
                self.serve_once()
            except ConnectionError as err:
                _log(f"disconnected: {err}")
                self.status = "disconnected"
                self.client = None
                if max_idle and time.time() - started > max_idle:
                    return
            if max_idle and time.time() - started > max_idle:
                return


CONNECTOR = NexoConnector()


# ============================================================================
# Blender UI
# ============================================================================

try:
    import bpy  # noqa: F811  (already imported; keeps the UI block optional)
    _HAS_UI = hasattr(bpy.types, "Operator")
except Exception:  # pragma: no cover
    _HAS_UI = False


if _HAS_UI:

    class NEXO_OT_connect(bpy.types.Operator):
        """Connect to the NEXO Local Bridge"""

        bl_idname = "nexo.connect"
        bl_label = "Connect to NEXO"
        bl_options = {"REGISTER"}

        def execute(self, context):  # noqa: N802
            ok = CONNECTOR.connect()
            self.report({"INFO" if ok else "ERROR"}, "Connected" if ok else CONNECTOR.last_error or "Failed")
            return {"FINISHED"} if ok else {"CANCELLED"}

    class NEXO_OT_disconnect(bpy.types.Operator):
        """Disconnect from NEXO"""

        bl_idname = "nexo.disconnect"
        bl_label = "Disconnect"

        def execute(self, context):  # noqa: N802
            CONNECTOR.disconnect()
            return {"FINISHED"}

    class NEXO_OT_pairing_code(bpy.types.Operator):
        """Ask the bridge for a pairing code to paste into NEXO Studio"""

        bl_idname = "nexo.pairing_code"
        bl_label = "Get Pairing Code"

        def execute(self, context):  # noqa: N802
            code = CONNECTOR.request_pairing_code()
            self.report({"INFO" if code else "ERROR"}, code or CONNECTOR.last_error or "No code")
            return {"FINISHED"} if code else {"CANCELLED"}

    class NEXO_OT_inspect(bpy.types.Operator):
        """Print a scene report to the console (and keep it on the clipboard-ready panel)"""

        bl_idname = "nexo.inspect_scene"
        bl_label = "Inspect Scene"

        def execute(self, context):  # noqa: N802
            report = op_scene_inspect({"includeMaterials": True, "includeMeshes": True}, lambda **k: None)
            _log(json.dumps(report["counts"]))
            context.scene["nexo_last_report"] = json.dumps(report["counts"])
            self.report({"INFO"}, str(report["counts"]))
            return {"FINISHED"}

    class NEXO_OT_export(bpy.types.Operator):
        """Export the selection as GLB into the bridge workspace"""

        bl_idname = "nexo.export_glb"
        bl_label = "Export Selection to NEXO"
        bl_options = {"REGISTER"}

        file_name: bpy.props.StringProperty(name="File name", default="nexo-asset.glb")  # type: ignore[valid-type]

        def execute(self, context):  # noqa: N802
            try:
                result = op_asset_export({"fileName": self.file_name, "selection": True}, lambda **k: None)
                self.report({"INFO"}, f'{result["fileName"]} · {result["bytes"]} B')
                return {"FINISHED"}
            except Exception as err:  # noqa: BLE001
                self.report({"ERROR"}, str(err))
                return {"CANCELLED"}

    class NEXO_OT_render(bpy.types.Operator):
        """Render a preview PNG into the bridge workspace"""

        bl_idname = "nexo.render_preview"
        bl_label = "Render Preview"

        def execute(self, context):  # noqa: N802
            try:
                result = op_render_preview({}, lambda **k: None)
                self.report({"INFO"}, f'{result["fileName"]} · {result["engine"]}')
                return {"FINISHED"}
            except Exception as err:  # noqa: BLE001
                self.report({"ERROR"}, str(err))
                return {"CANCELLED"}

    class NEXO_OT_save(bpy.types.Operator):
        """Save the current .blend into the bridge workspace"""

        bl_idname = "nexo.save_project"
        bl_label = "Save Project"

        def execute(self, context):  # noqa: N802
            try:
                result = op_project_save({"fileName": "session.blend"}, lambda **k: None)
                self.report({"INFO"}, result["file"])
                return {"FINISHED"}
            except Exception as err:  # noqa: BLE001
                self.report({"ERROR"}, str(err))
                return {"CANCELLED"}

    class NEXO_PT_panel(bpy.types.Panel):
        bl_label = "NEXO Engine"
        bl_idname = "NEXO_PT_panel"
        bl_space_type = "VIEW_3D"
        bl_region_type = "UI"
        bl_category = "NEXO"

        def draw(self, context):  # noqa: N802
            layout = self.layout
            status = CONNECTOR.status
            icon = "LINKED" if status in ("ready", "joined") else "UNLINKED"
            box = layout.box()
            box.label(text=f"Bridge: {status}", icon=icon)
            box.label(text=f"Blender {bpy.app.version_string} · add-on {ADDON_VERSION}")
            if CONNECTOR.last_error:
                box.label(text=CONNECTOR.last_error[:48], icon="ERROR")
            row = box.row(align=True)
            row.operator("nexo.connect", icon="PLUGIN")
            row.operator("nexo.disconnect", icon="UNPLUG")
            box.operator("nexo.pairing_code", icon="KEY_HLT")
            if CONNECTOR.pairing_code:
                box.label(text=f"Code: {CONNECTOR.pairing_code}", icon="COPYDOWN")
                box.label(text="Paste it in NEXO Studio → Blender")

            box = layout.box()
            box.label(text="Scene", icon="SCENE_DATA")
            counts = f'{len(bpy.context.view_layer.objects)} objects · {len(bpy.data.materials)} materials'
            box.label(text=counts)
            box.operator("nexo.inspect_scene", icon="VIEWZOOM")

            box = layout.box()
            box.label(text="Send to NEXO", icon="EXPORT")
            box.operator("nexo.export_glb", icon="MESH_DATA")
            box.operator("nexo.render_preview", icon="RENDER_STILL")
            box.operator("nexo.save_project", icon="FILE_TICK")

            box = layout.box()
            box.label(text="Sync status", icon="SORTTIME")
            box.label(text=f'Commands: {CONNECTOR.stats["commands"]} · failures: {CONNECTOR.stats["failures"]}')
            last = CONNECTOR.stats["lastCommand"] or "—"
            box.label(text=f"Last: {last}")

    CLASSES = (
        NEXO_OT_connect,
        NEXO_OT_disconnect,
        NEXO_OT_pairing_code,
        NEXO_OT_inspect,
        NEXO_OT_export,
        NEXO_OT_render,
        NEXO_OT_save,
        NEXO_PT_panel,
    )
else:  # pragma: no cover
    CLASSES = ()


def register() -> None:
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    CAPS.update(probe_capabilities())
    _log(f'add-on registered · Blender {bpy.app.version_string} · EEVEE={CAPS.get("eevee")} · draco={CAPS.get("draco")}')


def unregister() -> None:
    CONNECTOR.disconnect()
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


# ============================================================================
# headless entry points
# ============================================================================


def _argv_after_dashdash() -> List[str]:
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def _selftest() -> int:
    """Builds, inspecs, rigs, keys, renders and exports — then verifies the GLB."""
    CAPS.update(probe_capabilities())
    print(json.dumps({"capabilities": CAPS}))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    op_object_create({"kind": "cube", "name": "TestCube", "position": [0, 0, 1], "size": 1.0}, lambda **k: None)
    op_material_create({"name": "TestMat", "preset": "asphalt", "assignTo": "TestCube"}, lambda **k: None)
    op_uv_unwrap({"names": ["TestCube"], "method": "smart"}, lambda **k: None)
    rig = op_rig_humanoid({"name": "TestRig", "height": 1.8}, lambda **k: None)
    op_anim_action({"name": "TestRig", "preset": "walk", "length": 32}, lambda **k: None)
    op_object_select({"names": ["TestCube"], "exclusive": True}, lambda **k: None)
    exported = op_asset_export({"fileName": "selftest.glb", "selection": True}, lambda **k: None)
    rendered = op_render_preview({"fileName": "selftest.png", "width": 320, "height": 180}, lambda **k: None)
    print(
        json.dumps(
            {
                "ok": True,
                "rig": rig["count"],
                "export": exported,
                "render": rendered,
            }
        )
    )
    return 0


def _serve(token: Optional[str]) -> int:
    CAPS.update(probe_capabilities())
    connector = NexoConnector()
    if not connector.connect():
        _log("could not reach the bridge; is `npm run bridge` running?")
        return 2
    _log(f"serving headless · Blender {bpy.app.version_string} · EEVEE {CAPS.get('eevee')}")
    # Headless: the main thread is ours, so the loop can run inline.
    connector.run_forever(max_idle=float(os.environ.get("NEXO_SERVE_SECONDS", "0")) or None)
    return 0


if __name__ == "__main__":
    args = _argv_after_dashdash() or sys.argv[1:]
    if "--selftest" in args:
        sys.exit(_selftest())
    if "--serve" in args:
        token = None
        if "--token" in args:
            token = args[args.index("--token") + 1]
        sys.exit(_serve(token))
    if bpy.app.background:
        print(json.dumps({"capabilities": CAPS or probe_capabilities()}))
    else:
        register()
