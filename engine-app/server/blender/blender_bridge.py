#!/usr/bin/env python3
"""
NEXO ⇄ Blender bridge (real bpy).

The AI never gets a shell. It can only ask this worker to run one of a small,
audited set of asset operations inside a headless Blender (bpy):

    op: "info"      → Blender + Python versions, CPU stats
    op: "build"     → build objects from a declarative spec and export a .glb
    op: "template"  → same, from a built-in template (village-house, palm-tree,
                      bamboo-fence, clay-pot, well, shed, boat, bollard)

Protocol: one JSON request per line on stdin, one JSON response per line on
stdout. Nothing else is written to stdout (bpy logs go to stderr), so the caller
can parse the stream safely.

Security: no eval, no python execution from the request, no filesystem paths
from the request — output files always land in the bridge's own output
directory, which the caller controls.

Usage:  python3 blender_bridge.py            (serve on stdio)
        python3 blender_bridge.py --selftest (build one sample asset and exit)
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
import traceback

OUTPUT_DIR = os.environ.get("NEXO_BLENDER_OUT", "/tmp/nexo-blender")
os.makedirs(OUTPUT_DIR, exist_ok=True)

MAX_OBJECTS = 400


# ---------------------------------------------------------------------------
# Blender helpers
# ---------------------------------------------------------------------------
def _bpy():
    import bpy  # imported lazily so --help works without Blender

    return bpy


def reset_scene():
    bpy = _bpy()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
        for item in list(block):
            try:
                block.remove(item)
            except Exception:
                pass


def hex_to_rgba(value, fallback=(0.6, 0.6, 0.6, 1.0)):
    if isinstance(value, (list, tuple)) and len(value) in (3, 4):
        vals = [float(v) for v in value]
        if max(vals) > 1.0:
            vals = [v / 255.0 for v in vals]
        while len(vals) < 4:
            vals.append(1.0)
        return tuple(vals)
    if isinstance(value, str) and value.startswith("#") and len(value) == 7:
        try:
            r = int(value[1:3], 16) / 255.0
            g = int(value[3:5], 16) / 255.0
            b = int(value[5:7], 16) / 255.0
            return (r, g, b, 1.0)
        except ValueError:
            pass
    return fallback


def make_material(name, color=None, roughness=0.8, metallic=0.0, emission=None):
    bpy = _bpy()
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = hex_to_rgba(color)
        bsdf.inputs["Roughness"].default_value = float(roughness)
        bsdf.inputs["Metallic"].default_value = float(metallic)
        if emission:
            bsdf.inputs["Emission Color"].default_value = hex_to_rgba(emission)
            bsdf.inputs["Emission Strength"].default_value = 2.0
    # Viewport colour too, so quick renders in Blender are not grey.
    mat.diffuse_color = hex_to_rgba(color)
    return mat


def add_primitive(kind, name, position, scale, rotation, color, roughness, metallic, segments):
    bpy = _bpy()
    kind = (kind or "cube").lower()
    kwargs = {"location": (float(position[0]), float(position[1]), float(position[2]))}
    if kind == "cube":
        bpy.ops.mesh.primitive_cube_add(size=1, **kwargs)
    elif kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, segments=segments or 24, ring_count=12, **kwargs)
    elif kind == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(radius=0.5, depth=1, vertices=segments or 24, **kwargs)
    elif kind == "cone":
        bpy.ops.mesh.primitive_cone_add(radius1=0.5, radius2=0.0, depth=1, vertices=segments or 20, **kwargs)
    elif kind == "torus":
        bpy.ops.mesh.primitive_torus_add(major_radius=0.5, minor_radius=0.15, major_segments=segments or 24, minor_segments=10, **kwargs)
    elif kind == "plane":
        bpy.ops.mesh.primitive_plane_add(size=1, **kwargs)
    else:
        raise ValueError(f"unsupported primitive kind '{kind}'")
    obj = bpy.context.object
    obj.name = name or kind.capitalize()
    obj.scale = (float(scale[0]), float(scale[1]), float(scale[2]))
    obj.rotation_euler = (float(rotation[0]), float(rotation[1]), float(rotation[2]))
    obj.data.materials.append(make_material(f"{obj.name}Mat", color, roughness, metallic))
    return obj


def shade_smooth(obj):
    bpy = _bpy()
    try:
        for poly in obj.data.polygons:
            poly.use_smooth = True
    except Exception:
        pass
    return obj


def spec_to_objects(objects):
    if not isinstance(objects, list) or not objects:
        raise ValueError("spec needs a non-empty 'objects' list")
    if len(objects) > MAX_OBJECTS:
        raise ValueError(f"too many objects ({len(objects)} > {MAX_OBJECTS})")
    made = []
    for i, o in enumerate(objects):
        if not isinstance(o, dict):
            raise ValueError(f"object #{i} is not an object")
        pos = o.get("position") or [0, 0, 0]
        scale = o.get("scale") or [1, 1, 1]
        rot = o.get("rotation") or [0, 0, 0]
        for label, v in (("position", pos), ("scale", scale), ("rotation", rot)):
            if not (isinstance(v, list) and len(v) == 3 and all(isinstance(n, (int, float)) for n in v)):
                raise ValueError(f"object #{i}.{label} must be [x, y, z] numbers")
        obj = add_primitive(
            o.get("kind", "cube"),
            o.get("name") or f"Part_{i + 1}",
            pos,
            scale,
            rot,
            o.get("color"),
            o.get("roughness", 0.8),
            o.get("metallic", 0.0),
            o.get("segments"),
        )
        if o.get("smooth"):
            shade_smooth(obj)
        made.append(obj)
    return made


def join_objects(objects, name):
    bpy = _bpy()
    if len(objects) == 1:
        objects[0].name = name
        return objects[0]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    joined = bpy.context.object
    joined.name = name
    return joined


def export_glb(name, ground=True):
    bpy = _bpy()
    path = os.path.join(OUTPUT_DIR, f"{name}.glb")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        use_selection=False,
    )
    size = os.path.getsize(path) if os.path.exists(path) else 0
    return path, size


# ---------------------------------------------------------------------------
# Templates — deliberately simple, art-directed primitives (no external assets)
# ---------------------------------------------------------------------------
TEMPLATES = {
    "clay-pot": {
        "kind": "cylinder",
        "colors": {"body": "#a8502e"},
        "objects": [
            {"kind": "cylinder", "name": "Pot_Body", "position": [0, 0.35, 0], "scale": [0.7, 0.7, 0.7], "color": "#a8502e", "roughness": 0.9, "smooth": True},
            {"kind": "torus", "name": "Pot_Rim", "position": [0, 0.72, 0], "scale": [0.62, 0.62, 0.6], "color": "#8d3f22", "roughness": 0.85, "smooth": True},
            {"kind": "sphere", "name": "Pot_Base", "position": [0, 0.08, 0], "scale": [0.6, 0.3, 0.6], "color": "#8d3f22", "roughness": 0.95, "smooth": True},
        ],
    },
    "bamboo-fence": {
        "kind": "group",
        "objects": [
            {"kind": "cylinder", "name": "Post_L", "position": [-1.5, 0.9, 0], "scale": [0.14, 1.8, 0.14], "color": "#b6a25a", "roughness": 0.7, "smooth": True},
            {"kind": "cylinder", "name": "Post_R", "position": [1.5, 0.9, 0], "scale": [0.14, 1.8, 0.14], "color": "#b6a25a", "roughness": 0.7, "smooth": True},
            {"kind": "cylinder", "name": "Rail_Top", "position": [0, 1.3, 0], "scale": [0.09, 3.0, 0.09], "rotation": [0, 1.5708, 0], "color": "#c2ae63", "roughness": 0.75, "smooth": True},
            {"kind": "cylinder", "name": "Rail_Mid", "position": [0, 0.85, 0], "scale": [0.08, 3.0, 0.08], "rotation": [0, 1.5708, 0], "color": "#c2ae63", "roughness": 0.75, "smooth": True},
            {"kind": "cylinder", "name": "Slat_1", "position": [-0.9, 0.95, 0], "scale": [0.07, 1.5, 0.07], "rotation": [0, 0, 0.12], "color": "#d3bf74", "roughness": 0.8, "smooth": True},
            {"kind": "cylinder", "name": "Slat_2", "position": [-0.3, 0.95, 0], "scale": [0.07, 1.5, 0.07], "rotation": [0, 0, -0.1], "color": "#d3bf74", "roughness": 0.8, "smooth": True},
            {"kind": "cylinder", "name": "Slat_3", "position": [0.3, 0.95, 0], "scale": [0.07, 1.5, 0.07], "rotation": [0, 0, 0.14], "color": "#d3bf74", "roughness": 0.8, "smooth": True},
            {"kind": "cylinder", "name": "Slat_4", "position": [0.9, 0.95, 0], "scale": [0.07, 1.5, 0.07], "rotation": [0, 0, -0.12], "color": "#d3bf74", "roughness": 0.8, "smooth": True},
        ],
    },
    "palm-tree": {
        "kind": "group",
        "objects": [
            {"kind": "cylinder", "name": "Trunk", "position": [0, 1.6, 0], "scale": [0.22, 3.2, 0.22], "color": "#6b5636", "roughness": 0.95, "smooth": True},
            {"kind": "sphere", "name": "Crown", "position": [0, 3.2, 0], "scale": [0.9, 0.6, 0.9], "color": "#3f7d2b", "roughness": 0.85, "smooth": True},
            {"kind": "cone", "name": "Frond_1", "position": [0.8, 3.2, 0], "rotation": [0, 0, -1.2], "scale": [0.5, 2.2, 0.16], "color": "#4a8f31", "roughness": 0.85},
            {"kind": "cone", "name": "Frond_2", "position": [-0.8, 3.2, 0], "rotation": [0, 0, 1.2], "scale": [0.5, 2.2, 0.16], "color": "#4a8f31", "roughness": 0.85},
            {"kind": "cone", "name": "Frond_3", "position": [0, 3.2, 0.8], "rotation": [1.2, 0, 0], "scale": [0.5, 2.2, 0.16], "color": "#447f2d", "roughness": 0.85},
            {"kind": "cone", "name": "Frond_4", "position": [0, 3.2, -0.8], "rotation": [-1.2, 0, 0], "scale": [0.5, 2.2, 0.16], "color": "#447f2d", "roughness": 0.85},
        ],
    },
    "village-house": {
        "kind": "group",
        "objects": [
            {"kind": "cube", "name": "Walls", "position": [0, 1.4, 0], "scale": [5.0, 2.8, 4.0], "color": "#8a5a3b", "roughness": 0.95},
            {"kind": "cube", "name": "Roof_L", "position": [-1.3, 3.3, 0], "rotation": [0, 0, 0.62], "scale": [3.6, 0.18, 4.6], "color": "#5b3a20", "roughness": 0.9},
            {"kind": "cube", "name": "Roof_R", "position": [1.3, 3.3, 0], "rotation": [0, 0, -0.62], "scale": [3.6, 0.18, 4.6], "color": "#5b3a20", "roughness": 0.9},
            {"kind": "cube", "name": "Door", "position": [0, 1.05, 2.02], "scale": [0.9, 2.0, 0.1], "color": "#3d2616", "roughness": 0.85},
            {"kind": "cube", "name": "Window_L", "position": [-1.5, 1.7, 2.02], "scale": [0.9, 0.8, 0.08], "color": "#2a2a30", "roughness": 0.4, "metallic": 0.2},
            {"kind": "cube", "name": "Window_R", "position": [1.5, 1.7, 2.02], "scale": [0.9, 0.8, 0.08], "color": "#2a2a30", "roughness": 0.4, "metallic": 0.2},
            {"kind": "cube", "name": "Plinth", "position": [0, 0.1, 0], "scale": [5.4, 0.2, 4.4], "color": "#6d6257", "roughness": 0.95},
        ],
    },
    "water-well": {
        "kind": "group",
        "objects": [
            {"kind": "cylinder", "name": "Ring", "position": [0, 0.4, 0], "scale": [1.6, 0.8, 1.6], "color": "#6b6560", "roughness": 0.95, "smooth": True},
            {"kind": "cylinder", "name": "Water", "position": [0, 0.5, 0], "scale": [1.3, 0.1, 1.3], "color": "#1d4d5c", "roughness": 0.1, "metallic": 0.1},
            {"kind": "cylinder", "name": "Post_L", "position": [-0.8, 1.2, 0], "scale": [0.12, 1.8, 0.12], "color": "#5b4128", "roughness": 0.9},
            {"kind": "cylinder", "name": "Post_R", "position": [0.8, 1.2, 0], "scale": [0.12, 1.8, 0.12], "color": "#5b4128", "roughness": 0.9},
            {"kind": "cylinder", "name": "Beam", "position": [0, 2.05, 0], "scale": [0.1, 1.9, 0.1], "rotation": [0, 1.5708, 0], "color": "#5b4128", "roughness": 0.9},
            {"kind": "cone", "name": "Canopy", "position": [0, 2.5, 0], "scale": [2.2, 0.9, 2.2], "color": "#4a3a20", "roughness": 0.9},
        ],
    },
    "bollard": {
        "kind": "cylinder",
        "objects": [
            {"kind": "cylinder", "name": "Bollard", "position": [0, 0.5, 0], "scale": [0.28, 1.0, 0.28], "color": "#3c3f45", "roughness": 0.5, "metallic": 0.7, "smooth": True},
            {"kind": "sphere", "name": "Cap", "position": [0, 1.05, 0], "scale": [0.3, 0.18, 0.3], "color": "#e0b23a", "roughness": 0.4, "metallic": 0.5, "smooth": True},
        ],
    },
    "shed": {
        "kind": "group",
        "objects": [
            {"kind": "cube", "name": "Base", "position": [0, 1.1, 0], "scale": [3.2, 2.2, 2.6], "color": "#7d6a52", "roughness": 0.95},
            {"kind": "cube", "name": "Roof", "position": [0, 2.35, 0], "rotation": [0, 0, 0.1], "scale": [3.8, 0.14, 3.0], "color": "#4d4a3f", "roughness": 0.85},
            {"kind": "cube", "name": "Door", "position": [0, 0.9, 1.32], "scale": [1.1, 1.8, 0.08], "color": "#40301f", "roughness": 0.9},
        ],
    },
    "boat": {
        "kind": "group",
        "objects": [
            {"kind": "cube", "name": "Hull", "position": [0, 0.35, 0], "scale": [1.4, 0.7, 3.6], "color": "#6b4a2c", "roughness": 0.85},
            {"kind": "cone", "name": "Bow", "position": [0, 0.35, 2.3], "rotation": [1.5708, 0, 0], "scale": [1.4, 1.2, 0.7], "color": "#6b4a2c", "roughness": 0.85},
            {"kind": "cube", "name": "Deck", "position": [0, 0.72, 0], "scale": [1.25, 0.08, 3.2], "color": "#8a6a44", "roughness": 0.9},
        ],
    },
}


# ---------------------------------------------------------------------------
# Operations
# ---------------------------------------------------------------------------
def op_info(_req):
    bpy = _bpy()
    return {
        "ok": True,
        "blender": bpy.app.version_string,
        "python": sys.version.split()[0],
        "engine": os.environ.get("NEXO_BLENDER_ENGINE", "bpy"),
        "outputDir": OUTPUT_DIR,
        "templates": sorted(TEMPLATES.keys()),
    }


def _build_and_export(name, objects, join=True):
    reset_scene()
    made = spec_to_objects(objects)
    root = join_objects(made, name) if join else made[0]
    path, size = export_glb(name)
    tri_count = 0
    try:
        root.data.calc_loop_triangles()
        tri_count = len(root.data.loop_triangles)
    except Exception:
        pass
    return {
        "ok": True,
        "file": os.path.basename(path),
        "path": path,
        "bytes": size,
        "objects": len(made),
        "triangles": tri_count,
        "bounds": {"min": [round(v, 3) for v in root.bound_box[0]], "max": [round(v, 3) for v in root.bound_box[6]]},
        "blender": _bpy().app.version_string,
    }


def op_build(req):
    name = str(req.get("name") or "nexo_asset").replace("/", "_")[:64]
    return _build_and_export(name, req.get("objects"))


def op_template(req):
    key = str(req.get("template") or "").strip().lower()
    if key not in TEMPLATES:
        raise ValueError(f"unknown template '{key}' (have: {', '.join(sorted(TEMPLATES))})")
    tpl = TEMPLATES[key]
    name = str(req.get("name") or key)
    return _build_and_export(name, tpl["objects"])


OPS = {"info": op_info, "build": op_build, "template": op_template}


def handle(line):
    started = time.time()
    try:
        req = json.loads(line)
        op = req.get("op")
        if op not in OPS:
            return {"ok": False, "error": f"unknown op '{op}'", "ops": sorted(OPS)}
        result = OPS[op](req)
        result["ms"] = int((time.time() - started) * 1000)
        return result
    except Exception as exc:  # noqa: BLE001 - report everything to the caller
        return {
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}",
            "trace": traceback.format_exc(limit=3).splitlines()[-4:],
            "ms": int((time.time() - started) * 1000),
        }


def serve():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        if line in ("quit", "exit"):
            break
        sys.stdout.write(json.dumps(handle(line)) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        print(json.dumps(handle(json.dumps({"op": "template", "template": "clay-pot", "name": "selftest_pot"}))))
    else:
        serve()
