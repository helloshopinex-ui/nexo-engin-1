/**
 * The NEXO ↔ Blender command protocol — one table, five consumers.
 *
 *   src/shared/blenderProtocol.mjs        (this file — the contract; plain JS so
 *                                          Node runs it directly with no build)
 *   src/shared/blenderProtocol.d.mts      (types for the TypeScript side)
 *   src/blender/BlenderPanel.tsx          (Studio UI: what to show, confirm, run)
 *   server/lib/blenderBridge.mjs          (bridge: validation, permissions, audit)
 *   server/lib/bridgeCli.mjs              (the same bridge, standalone)
 *   blender/nexo_blender_addon.py         (Blender: what is actually executed)
 *
 * Why plain JavaScript: the bridge is started with `node server/lib/bridgeCli.mjs`
 * and the add-on is Python. A `.ts` file would need a build step in front of the
 * security-critical path, and a stale build is exactly how "validated command"
 * turns into "whatever the last build allowed". One file, imported by both sides,
 * cannot drift.
 *
 * A command that is not in BLENDER_COMMANDS cannot reach bpy.
 */
const vec3 = (name, description, required = false) => ({
    name,
    type: 'array',
    items: 'number',
    maxItems: 3,
    required,
    description,
});
/**
 * The complete command surface. Anything not listed here is refused by the
 * bridge with `E_UNKNOWN_COMMAND` before Blender is ever contacted.
 */
export const BLENDER_COMMANDS = [
    // --- system -------------------------------------------------------------
    {
        name: 'system.ping',
        group: 'system',
        summary: 'Round-trip check: Blender version, add-on version, scene name, open file.',
        args: [],
    },
    {
        name: 'system.join',
        group: 'system',
        summary: 'Add-on handshake: identifies the Blender instance and its capabilities.',
        args: [
            { name: 'addonVersion', type: 'string', description: 'Version string of the installed add-on.' },
            { name: 'token', type: 'string', description: 'Short-lived session token issued by the bridge.' },
        ],
    },
    {
        name: 'system.history',
        group: 'system',
        summary: 'Recent executed commands with durations and outcomes (from the add-on).',
        args: [{ name: 'limit', type: 'integer', min: 1, max: 100, description: 'How many entries.' }],
    },
    // --- scene --------------------------------------------------------------
    {
        name: 'scene.inspect',
        group: 'scene',
        summary: 'Full scene report: objects, transforms, dimensions, materials, mesh stats.',
        args: [
            { name: 'includeMaterials', type: 'boolean', description: 'Include material node values.' },
            { name: 'includeMeshes', type: 'boolean', description: 'Include per-object vertex/face counts.' },
        ],
    },
    {
        name: 'scene.stats',
        group: 'scene',
        summary: 'Cheap totals (objects, vertices, materials, images, file size) for progress bars.',
        args: [],
    },
    {
        name: 'scene.frame',
        group: 'scene',
        summary: 'Read or set the current frame (for animation work).',
        args: [{ name: 'frame', type: 'integer', min: 1, max: 100000, description: 'Frame to set; omit to read.' }],
    },
    // --- objects ------------------------------------------------------------
    {
        name: 'object.create',
        group: 'object',
        summary: 'Create a primitive mesh (cube, plane, cylinder, cone, sphere, torus, circle).',
        args: [
            { name: 'kind', type: 'string', required: true, enum: ['cube', 'plane', 'cylinder', 'cone', 'sphere', 'torus', 'circle', 'grid'], description: 'Primitive kind.' },
            { name: 'name', type: 'string', description: 'Object name.' },
            vec3('position', '[x,y,z] world location in metres.'),
            vec3('rotation', '[x,y,z] euler radians.'),
            vec3('scale', '[x,y,z] scale.'),
            { name: 'size', type: 'number', min: 0.001, max: 10000, description: 'Primary dimension (radius/edge).' },
            { name: 'collection', type: 'string', description: 'Collection to link into.' },
        ],
    },
    {
        name: 'object.transform',
        group: 'object',
        summary: 'Set location / rotation / scale of one object.',
        args: [
            { name: 'name', type: 'string', required: true, description: 'Object name in the Blender scene.' },
            vec3('position', '[x,y,z] world location.'),
            vec3('rotation', '[x,y,z] euler radians.'),
            vec3('scale', '[x,y,z] scale.'),
        ],
        requires: ['objects'],
    },
    {
        name: 'object.duplicate',
        group: 'object',
        summary: 'Duplicate an object (linked or full copy).',
        args: [
            { name: 'name', type: 'string', required: true, description: 'Source object name.' },
            { name: 'newName', type: 'string', description: 'Name for the copy.' },
            vec3('offset', 'Offset applied to the copy.'),
            { name: 'linked', type: 'boolean', description: 'Share mesh data instead of copying it (low RAM).' },
        ],
        requires: ['objects'],
    },
    {
        name: 'object.delete',
        group: 'object',
        summary: 'Delete objects by name.',
        destructive: true,
        args: [{ name: 'names', type: 'array', items: 'string', maxItems: 200, required: true, description: 'Object names to delete.' }],
    },
    {
        name: 'object.rename',
        group: 'object',
        summary: 'Rename an object.',
        args: [
            { name: 'name', type: 'string', required: true, description: 'Current name.' },
            { name: 'newName', type: 'string', required: true, description: 'New name.' },
        ],
        requires: ['objects'],
    },
    {
        name: 'object.select',
        group: 'object',
        summary: 'Select (and optionally deselect the rest) — drives the render/scene context.',
        args: [
            { name: 'names', type: 'array', items: 'string', maxItems: 200, required: true, description: 'Object names.' },
            { name: 'exclusive', type: 'boolean', description: 'Deselect everything else first.' },
        ],
    },
    {
        name: 'object.join',
        group: 'object',
        summary: 'Join several mesh objects into one (reduces draw calls and memory).',
        args: [
            { name: 'names', type: 'array', items: 'string', maxItems: 200, required: true, description: 'Objects to join.' },
            { name: 'name', type: 'string', description: 'Name for the joined result.' },
        ],
        requires: ['objects'],
    },
    // --- materials ----------------------------------------------------------
    {
        name: 'material.create',
        group: 'material',
        summary: 'Create a Principled BSDF material (optionally procedural: asphalt, sand, water, rock, foliage).',
        args: [
            { name: 'name', type: 'string', required: true, description: 'Material name.' },
            { name: 'preset', type: 'string', enum: ['none', 'asphalt', 'paint_white', 'concrete', 'sand', 'water', 'rock', 'foliage', 'glass', 'metal', 'bark'], description: 'Physical preset driving roughness/specular/noise.' },
            vec3('baseColor', 'Linear RGB 0–1 base colour.'),
            { name: 'roughness', type: 'number', min: 0, max: 1, description: 'Roughness.' },
            { name: 'metallic', type: 'number', min: 0, max: 1, description: 'Metallic.' },
            { name: 'noiseScale', type: 'number', min: 0.01, max: 500, description: 'Procedural noise scale for the preset bump.' },
            { name: 'assignTo', type: 'string', description: 'Object to assign the material to.' },
        ],
    },
    {
        name: 'material.assign',
        group: 'material',
        summary: 'Assign an existing material to one or more objects.',
        args: [
            { name: 'material', type: 'string', required: true, description: 'Material name.' },
            { name: 'names', type: 'array', items: 'string', maxItems: 200, required: true, description: 'Objects to receive it.' },
            { name: 'mode', type: 'string', enum: ['replace', 'append'], description: 'Replace the slot or append a new one.' },
        ],
        requires: ['objects'],
    },
    {
        name: 'material.set',
        group: 'material',
        summary: 'Change properties of an existing material.',
        args: [
            { name: 'material', type: 'string', required: true, description: 'Material name.' },
            vec3('baseColor', 'Linear RGB 0–1.'),
            { name: 'roughness', type: 'number', min: 0, max: 1, description: 'Roughness.' },
            { name: 'metallic', type: 'number', min: 0, max: 1, description: 'Metallic.' },
            { name: 'emissionStrength', type: 'number', min: 0, max: 1000, description: 'Emission strength.' },
        ],
    },
    // --- modifiers ----------------------------------------------------------
    {
        name: 'modifier.add',
        group: 'modifier',
        summary: 'Add a modifier (subsurf, bevel, solidify, array, mirror, displace, decimate).',
        args: [
            { name: 'name', type: 'string', required: true, description: 'Object name.' },
            { name: 'type', type: 'string', required: true, enum: ['SUBSURF', 'BEVEL', 'SOLIDIFY', 'ARRAY', 'MIRROR', 'DISPLACE', 'DECIMATE', 'WEIGHTED_NORMAL'], description: 'Modifier type.' },
            { name: 'levels', type: 'integer', min: 0, max: 6, description: 'Subdivision/decimate levels.' },
            { name: 'width', type: 'number', min: 0, max: 100, description: 'Bevel width / solidify thickness.' },
            { name: 'count', type: 'integer', min: 1, max: 200, description: 'Array count.' },
            vec3('offset', 'Array offset / mirror axis.'),
            { name: 'apply', type: 'boolean', description: 'Apply immediately (bakes into the mesh).' },
        ],
        requires: ['objects'],
    },
    {
        name: 'mesh.optimise',
        group: 'modifier',
        summary: 'Budget pass: limited dissolve, merge doubles, weighted normals — fewer triangles, same silhouette.',
        args: [
            { name: 'names', type: 'array', items: 'string', maxItems: 200, required: true, description: 'Objects to optimise.' },
            { name: 'angle', type: 'number', min: 0.1, max: 45, description: 'Dissolve angle in degrees (default 5).' },
            { name: 'merge', type: 'number', min: 0.0001, max: 1, description: 'Merge-distance threshold (default 0.0001).' },
        ],
        requires: ['objects'],
    },
    // --- UV -----------------------------------------------------------------
    {
        name: 'uv.unwrap',
        group: 'uv',
        summary: 'UV unwrap (smart project / cube / sphere / cylinder projection), replacing or adding a UV map.',
        args: [
            { name: 'names', type: 'array', items: 'string', maxItems: 200, required: true, description: 'Mesh objects.' },
            { name: 'method', type: 'string', enum: ['smart', 'cube', 'sphere', 'cylinder'], description: 'Projection method.' },
            { name: 'angleLimit', type: 'number', min: 1, max: 89, description: 'Smart-project angle limit.' },
            { name: 'margin', type: 'number', min: 0, max: 1, description: 'Island margin.' },
        ],
        requires: ['mesh'],
    },
    // --- assets -------------------------------------------------------------
    {
        name: 'asset.export',
        group: 'asset',
        summary: 'Export the selection (or whole scene) to GLB inside the bridge workspace.',
        writesFile: true,
        args: [
            { name: 'fileName', type: 'string', required: true, description: 'Output name, e.g. coastal-road.glb.' },
            { name: 'selection', type: 'boolean', description: 'Export only selected objects (default true).' },
            { name: 'applyModifiers', type: 'boolean', description: 'Apply modifiers on export (default true).' },
            { name: 'draco', type: 'boolean', description: 'Draco-compress the mesh buffers.' },
            { name: 'tris', type: 'integer', min: 0, max: 2000000, description: 'Optional triangle budget: decimate to fit it.' },
        ],
        requires: ['file'],
    },
    {
        name: 'asset.import',
        group: 'asset',
        summary: 'Import a GLB/OBJ/FBX/STL file *inside the bridge workspace* into the scene.',
        writesFile: true,
        args: [
            { name: 'fileName', type: 'string', required: true, description: 'File in the bridge imports/ folder.' },
            { name: 'collection', type: 'string', description: 'Target collection.' },
        ],
        requires: ['file'],
    },
    // --- rigging ------------------------------------------------------------
    {
        name: 'rig.humanoid',
        group: 'rig',
        summary: 'Build a real humanoid armature (22-bone Mixamo-compatible skeleton) at a location.',
        args: [
            { name: 'name', type: 'string', description: 'Armature name (default "NexoRig").' },
            vec3('position', 'Armature origin.'),
            { name: 'height', type: 'number', min: 0.5, max: 3, description: 'Character height in metres (default 1.8).' },
        ],
    },
    {
        name: 'rig.skin',
        group: 'rig',
        summary: 'Parent meshes to an armature with automatic weights.',
        args: [
            { name: 'armature', type: 'string', required: true, description: 'Armature object name.' },
            { name: 'names', type: 'array', items: 'string', maxItems: 50, required: true, description: 'Meshes to skin.' },
        ],
        requires: ['armature'],
    },
    {
        name: 'anim.action',
        group: 'anim',
        summary: 'Create a keyframed action on an armature or object (walk/idle/turn preset or explicit keys).',
        args: [
            { name: 'name', type: 'string', required: true, description: 'Object or armature to animate.' },
            { name: 'preset', type: 'string', enum: ['idle', 'walk', 'run', 'turn'], description: 'Procedural motion preset.' },
            { name: 'actionName', type: 'string', description: 'Action name.' },
            { name: 'length', type: 'integer', min: 1, max: 10000, description: 'Length in frames.' },
        ],
        requires: ['objects'],
    },
    // --- render -------------------------------------------------------------
    {
        name: 'render.preview',
        group: 'render',
        summary: 'Render a preview PNG with the workbench/EEVEE engine (real render, saved in the workspace).',
        writesFile: true,
        args: [
            { name: 'fileName', type: 'string', description: 'Output PNG name (default preview.png).' },
            { name: 'width', type: 'integer', min: 64, max: 3840, description: 'Width in pixels (default 960).' },
            { name: 'height', type: 'integer', min: 64, max: 2160, description: 'Height in pixels (default 540).' },
            { name: 'engine', type: 'string', enum: ['WORKBENCH', 'BLENDER_EEVEE', 'CYCLES'], description: 'Render engine.' },
            { name: 'samples', type: 'integer', min: 1, max: 4096, description: 'Sample count (Cycles/EEVEE).' },
            { name: 'frame', type: 'integer', min: 1, max: 100000, description: 'Frame to render.' },
        ],
        requires: ['file'],
    },
    // --- project ------------------------------------------------------------
    {
        name: 'project.save',
        group: 'project',
        summary: 'Save the current .blend (optionally to a new name inside the workspace).',
        writesFile: true,
        args: [{ name: 'fileName', type: 'string', description: 'Save-as name (default: overwrite current).' }],
        requires: ['file'],
    },
    {
        name: 'project.open',
        group: 'project',
        summary: 'Open a .blend file from the bridge workspace (destructive: replaces the session scene).',
        destructive: true,
        writesFile: true,
        args: [{ name: 'fileName', type: 'string', required: true, description: '.blend file in the workspace projects/ folder.' }],
        requires: ['file'],
    },
];
/** Command names only — what the AI tool schema and the bridge validate against. */
export const BLENDER_COMMAND_NAMES = BLENDER_COMMANDS.map((c) => c.name);
const byName = new Map(BLENDER_COMMANDS.map((c) => [c.name, c]));
export function blenderCommand(name) {
    return byName.get(name);
}
/**
 * Validates arguments against the table.
 *
 * Returns the cleaned arguments (unknown keys dropped, numbers clamped) or a
 * list of human-readable problems. Dropping unknown keys matters: it stops an
 * agent from smuggling an unexpected field into a command that Blender will then
 * interpret (`bpy` calls get explicit arguments only).
 */
export function validateBlenderArgs(name, raw) {
    const spec = byName.get(name);
    if (!spec)
        return { ok: false, problems: [`Unknown command "${name}".`] };
    const input = raw ?? {};
    const problems = [];
    const clamped = [];
    const out = {};
    for (const arg of spec.args) {
        const value = input[arg.name];
        if (value === undefined || value === null || value === '') {
            if (arg.required)
                problems.push(`"${arg.name}" is required.`);
            continue;
        }
        switch (arg.type) {
            case 'number':
            case 'integer': {
                const num = Number(value);
                if (!Number.isFinite(num)) {
                    problems.push(`"${arg.name}" must be a number.`);
                    break;
                }
                let next = arg.type === 'integer' ? Math.round(num) : num;
                if (arg.min !== undefined && next < arg.min) {
                    clamped.push(`${arg.name}: ${next} → ${arg.min}`);
                    next = arg.min;
                }
                if (arg.max !== undefined && next > arg.max) {
                    clamped.push(`${arg.name}: ${next} → ${arg.max}`);
                    next = arg.max;
                }
                out[arg.name] = next;
                break;
            }
            case 'boolean':
                out[arg.name] = Boolean(value);
                break;
            case 'string': {
                const text = String(value);
                if (arg.enum && !arg.enum.includes(text)) {
                    problems.push(`"${arg.name}" must be one of ${arg.enum.join(', ')}.`);
                    break;
                }
                out[arg.name] = text;
                break;
            }
            case 'array': {
                if (!Array.isArray(value)) {
                    problems.push(`"${arg.name}" must be an array.`);
                    break;
                }
                const items = value.slice(0, arg.maxItems ?? value.length);
                if (items.length !== value.length)
                    clamped.push(`${arg.name}: trimmed to ${items.length}`);
                if (arg.items === 'number' && items.some((v) => !Number.isFinite(Number(v)))) {
                    problems.push(`"${arg.name}" must contain only numbers.`);
                    break;
                }
                if (arg.items === 'string' && items.some((v) => typeof v !== 'string')) {
                    problems.push(`"${arg.name}" must contain only strings.`);
                    break;
                }
                out[arg.name] = arg.items === 'number' ? items.map(Number) : items.map(String);
                break;
            }
            case 'object':
                out[arg.name] = value;
                break;
        }
    }
    return problems.length ? { ok: false, problems } : { ok: true, args: out, clamped };
}
/**
 * File-name guard.
 *
 * Any command that names a file is confined to the bridge workspace: no
 * separators, no `..`, no absolute paths, no NUL. This is the rule that keeps
 * "export a GLB" from becoming "write anywhere on the user's disk". Identical in
 * the bridge and the add-on, so neither side alone can be the weak point.
 */
export function isSafeFileName(name, extensions) {
    if (!name || name.length > 128)
        return false;
    if (/[/\\]/.test(name))
        return false;
    if (name.includes('..') || name.includes('\0'))
        return false;
    if (/^[.\s]/.test(name))
        return false;
    const lower = name.toLowerCase();
    return extensions.some((ext) => lower.endsWith(ext.toLowerCase())) || extensions.length === 0;
}
