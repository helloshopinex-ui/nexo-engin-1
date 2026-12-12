/**
 * Central AI orchestrator.
 *
 * One user message → plan → parallel work → review → integration → verify.
 *
 *   Gemini   plans and analyses (with the viewport screenshot when available)
 *   Groq     writes the tool-call program (fast codegen)
 *   Cohere   structures/validates the program and translates Bangla/Banglish
 *   OpenRouter reviews for bugs and safer alternatives
 *
 * Nothing is mutated on the server: the orchestrator returns a *program* of tool
 * calls, the browser executes them against the real editor, and the outcome is
 * fed back for the verification step.
 *
 * All model work is cached by content hash so "retry"/"same request" never
 * spends quota twice, and every call records tokens/latency for the dashboard.
 */
import { complete, settings } from './registry.mjs';
import { extractJson, ProviderError } from './providers.mjs';

export const TOOL_SPEC = [
  { name: 'scene.inspect', desc: 'read project + all objects', params: ['includeMaterials?'] },
  { name: 'scene.find', desc: 'find objects by name', params: ['query', 'kind?'] },
  { name: 'scene.select', desc: 'select + focus an object', params: ['id'] },
  { name: 'scene.add', desc: 'create an object', params: ['kind', 'name?', 'position?', 'rotation?', 'scale?'] },
  { name: 'scene.transform', desc: 'set position/rotation/scale', params: ['id', 'position?', 'rotation?', 'scale?'] },
  { name: 'scene.update', desc: 'set name/visible/locked/tags/shadow/segments', params: ['id', 'patch'] },
  { name: 'scene.parent', desc: 're-parent an object', params: ['id', 'parentId|null'] },
  { name: 'scene.duplicate', desc: 'duplicate an object', params: ['id', 'offset?'] },
  { name: 'scene.delete', desc: 'delete objects [DESTRUCTIVE]', params: ['ids'] },
  { name: 'material.set', desc: 'edit material values; patch keys: baseColor ("#rrggbb" or [r,g,b] 0-1), emissive, metallic, roughness, emissiveIntensity, opacity, uvScale', params: ['id', 'patch'] },
  { name: 'material.grade', desc: 'apply named material preset to many objects', params: ['ids', 'preset'] },
  { name: 'world.environment', desc: 'skybox/weather/fog/exposure/post-fx/timeOfDay', params: ['patch'] },
  { name: 'world.renderer', desc: 'quality/resolutionScale/shadows', params: ['patch'] },
  { name: 'lighting.configure', desc: 'light intensity/colour/range/shadows', params: ['id', 'patch'] },
  { name: 'world.light', desc: 'apply a full lighting look (sun angle, kelvin, lux, sky, fog, exposure, shadows)', params: ['preset?', 'sunElevation?', 'sunAzimuth?', 'timeOfDay?', 'kelvin?', 'lux?', 'patch?'] },
  { name: 'water.add', desc: 'add realistic water with buoyancy physics', params: ['preset?', 'position?', 'size?', 'waveHeight?', 'color?', 'buoyancy?'] },
  { name: 'water.tune', desc: 'tune waves/colour/density on a water body', params: ['id', 'patch'] },
  { name: 'physics.settle', desc: 'drop / splash / impulse objects with Havok physics', params: ['ids?', 'action?', 'height?', 'impulse?'] },
  { name: 'camera.frame', desc: 'frame an object or the scene', params: ['id?'] },
  { name: 'blender.build', desc: 'build a real GLB in headless Blender and add it as a model object', params: ['template?', 'name?', 'parts?', 'position?', 'scale?', 'rotationY?'] },
  { name: 'blender.templates', desc: 'list Blender asset templates', params: [] },
  { name: 'script.set', desc: 'attach a TypeScript behaviour script', params: ['id', 'source', 'name?'] },
  { name: 'runtime.play', desc: 'enter play mode', params: [] },
  { name: 'runtime.stop', desc: 'leave play mode', params: [] },
  { name: 'viewport.screenshot', desc: 'capture viewport', params: [] },
  { name: 'project.save', desc: 'save + version snapshot', params: [] },
  { name: 'project.rename', desc: 'rename project', params: ['name'] },
  { name: 'project.undo', desc: 'undo last change', params: [] },
  { name: 'project.versions', desc: 'list saved versions', params: [] },
  { name: 'history.restore', desc: 'restore a saved version', params: ['versionId'] },
  { name: 'project.export', desc: 'build web export [DESTRUCTIVE]', params: [] },
];

const BLENDER_TEMPLATES = ['village-house', 'palm-tree', 'bamboo-fence', 'clay-pot', 'water-well', 'shed', 'boat', 'bollard'];
const MATERIAL_PRESETS = ['foliage', 'grass', 'asphalt', 'concrete', 'mud-brick', 'thatch', 'clay-tile', 'water', 'steel', 'wood', 'sand', 'cloth'];
const LIGHTING_PRESETS = ['tropical-noon', 'golden-hour', 'blue-hour', 'overcast-studio', 'moonlit-night', 'storm'];
const WATER_PRESETS = ['lagoon', 'sea', 'river', 'pool'];
const KINDS = ['model', 'box', 'sphere', 'cylinder', 'plane', 'torus', 'cone', 'capsule', 'disc', 'ground', 'empty', 'water', 'terrain', 'particleSystem', 'character', 'directionalLight', 'pointLight', 'spotLight', 'hemisphericLight', 'camera',
  // compound props: one node with built-in parts, already shaded
  'tree', 'pineTree', 'bush', 'rock', 'house', 'arch', 'pillar', 'fence', 'staircase',
  // extra parametric shapes
  'wedge', 'hexagon', 'pyramid', 'torusKnot', 'tube'];
const PROP_KINDS = ['tree', 'pineTree', 'bush', 'rock', 'house', 'arch', 'pillar', 'fence', 'staircase'];

const ROLES = {
  gemini: `You are Gemini, the PLANNER and VISION ANALYST of NEXO Engine, a browser 3D game engine.
You break a user request into a concrete, minimal, ordered plan of engine tool calls.
You think in terms of scene composition: object kinds, positions, scales, materials, lighting, environment, post-processing.
You are shown the current project state (and a viewport screenshot when available) so your plan builds on what exists instead of duplicating it.
You understand Bangla, Banglish and English; the user's intent is what matters.`,
  groq: `You are Groq, the FAST IMPLEMENTER of NEXO Engine.
You receive a plan and the live scene state and emit ONE JSON program of engine tool calls.
You are precise about ids, coordinates and material values. You never invent ids: use ids from the provided scene state or the ids returned by earlier steps in your own program (prefix a reference with "$" + step id, e.g. "$a1").`,
  openrouter: `You are OpenRouter, the INDEPENDENT REVIEWER of NEXO Engine.
You audit a tool-call program produced by another model. You look for: invalid ids, impossible geometry (objects under the ground, overlapping buildings, wrong scale), wrong parameter names, destructive actions that were not requested, wasted steps, and missed parts of the request.
You are concise, concrete and you only flag real problems.`,
  cohere: `You are Cohere, the STRUCTURER of NEXO Engine.
You validate and repair JSON programs, and you normalise multilingual requests (Bangla, Banglish, English) into precise English intent + structured constraints.`,
};

function toolList() {
  return TOOL_SPEC.map((t) => `- ${t.name}(${t.params.join(', ')}): ${t.desc}`).join('\n');
}

const cache = new Map();
function cacheKey(parts) {
  return JSON.stringify(parts).slice(0, 4000);
}
function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > settings.cacheTtlMs) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}
function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
}

/** Compact scene digest for prompts (keeps token cost predictable). */
export function sceneDigest(scene, { maxEntities = 60 } = {}) {
  if (!scene) return 'No scene state was provided.';
  const entities = (scene.entities ?? []).slice(0, maxEntities).map((e) => ({
    id: e.id,
    name: e.name,
    kind: e.kind,
    pos: e.position,
    scale: e.scale,
    mat: e.material ? { c: e.material.baseColor, m: e.material.metallic, r: e.material.roughness } : undefined,
  }));
  return JSON.stringify(
    {
      project: scene.project,
      counts: scene.counts,
      environment: scene.environment,
      renderer: scene.renderer,
      entities,
      truncated: (scene.entities?.length ?? 0) > maxEntities,
    },
    null,
    0,
  );
}

const PLAN_SCHEMA = `Return JSON only:
{
  "understanding": "one sentence restating the user's real goal",
  "language": "en|bn|banglish",
  "steps": [
    { "id": "a1", "goal": "what this step achieves", "owner": "groq|gemini", "kind": "create|modify|light|material|environment|script|verify", "notes": "constraints, coordinates ideas" }
  ],
  "risks": ["anything destructive or expensive"],
  "needsApproval": false
}
Rules: 1-8 steps, no duplicate work, prefer modifying existing objects over creating duplicates, always include a final "verify" step.`;

const PROGRAM_SCHEMA = `Return JSON only:
{
  "calls": [
    { "id": "a1", "tool": "scene.add", "args": { "kind": "box", "name": "Wall A", "position": [0,1.5,0] }, "why": "short reason" }
  ],
  "summary": "one sentence describing what this program does"
}
Rules:
- use only the tools listed; use real ids from the scene state, or reference an earlier call id with "$<id>" inside any string value (e.g. {"id":"$a1"}).
- coordinates are metres, +Y up, ground at y=0, buildings sit ON the ground (y = height/2).
- lighting: at most one directional sun (create one if the scene has none).
- keep the program under 40 calls; batch material work with material.grade.
- never delete or export unless the user explicitly asked for it.
- for trees, houses, rocks, arches, pillars, fences or stairs use the matching PROP kind (one call, already shaded); do not assemble them from spheres unless the user asked for a specific custom shape.`;

const REVIEW_SCHEMA = `Return JSON only:
{ "verdict": "approve|changes", "issues": [ { "step": "a1", "severity": "error|warn", "problem": "...", "fix": "..." } ], "notes": "one sentence" }`;

/**
 * Plans are the one place models reliably drift (they answer the *concept*
 * instead of the engine task). This normaliser guarantees the shape the
 * pipeline needs, whatever the model returned.
 */
export function normalisePlan(parsed, message, fallbackProvider = 'groq') {
  if (!parsed || typeof parsed !== 'object') return null;
  let steps = Array.isArray(parsed.steps) ? parsed.steps : [];
  steps = steps
    .filter((s) => s && typeof s === 'object')
    .map((s, i) => ({
      id: typeof s.id === 'string' && s.id ? s.id : `a${i + 1}`,
      goal: String(s.goal ?? s.step ?? s.action ?? s.description ?? '').slice(0, 240),
      owner: ['gemini', 'groq', 'openrouter', 'cohere'].includes(s.owner) ? s.owner : fallbackProvider,
      kind: String(s.kind ?? 'create').slice(0, 24),
      notes: String(s.notes ?? s.detail ?? '').slice(0, 400),
    }))
    .filter((s) => s.goal);
  if (!steps.length) return null;
  return {
    understanding: String(parsed.understanding ?? parsed.summary ?? message).slice(0, 400),
    language: typeof parsed.language === 'string' ? parsed.language : 'en',
    steps: steps.slice(0, 10),
    risks: Array.isArray(parsed.risks) ? parsed.risks.map(String).slice(0, 6) : [],
    needsApproval: Boolean(parsed.needsApproval),
  };
}

export async function plan({ message, scene, screenshot, history, provider = 'gemini' }) {
  const key = cacheKey(['plan', message, scene?.project?.id, scene?.counts?.entities, provider]);
  const hit = cacheGet(key);
  if (hit) return { ...hit, cached: true };
  const prompt = `${ROLES[provider] ?? ROLES.gemini}

USER REQUEST:
"""${message}"""

CURRENT SCENE (JSON, ids are real):
${sceneDigest(scene)}

ENGINE TOOLS AVAILABLE:
${toolList()}

PROP KINDS (single call, multi-part, already shaded — preferred for real objects): ${PROP_KINDS.join(', ')}
MATERIAL PRESETS: ${MATERIAL_PRESETS.join(', ')}
OBJECT KINDS: ${KINDS.join(', ')}
BLENDER TEMPLATES (blender.build, real bpy geometry): ${BLENDER_TEMPLATES.join(', ')}
BLENDER TEMPLATES (blender.build, real bpy geometry): ${BLENDER_TEMPLATES.join(', ')}

${history?.length ? `RECENT DECISIONS:\n${history.slice(-4).map((h) => `- ${h.message} → ${h.summary ?? ''}`).join('\n')}\n` : ''}
${PLAN_SCHEMA}`;
  // Vision is a bonus: when the vision quota is spent the planner still runs on
  // the scene digest alone, so a screenshot never blocks a request.
  let res;
  try {
    res = await complete(provider, {
      prompt,
      system: ROLES[provider],
      json: true,
      temperature: 0.35,
      maxTokens: 2048,
      capability: screenshot ? 'vision' : 'text',
      images: screenshot ? [screenshot] : [],
    });
  } catch (err) {
    if (!screenshot) throw err;
    res = await complete(provider, { prompt, system: ROLES[provider], json: true, temperature: 0.35, maxTokens: 2048 });
  }
  let parsed = normalisePlan(extractJson(res.text), message);
  let used = res;
  if (!parsed && provider !== 'groq') {
    // Gemini sometimes answers the real-world concept instead of the engine
    // task (e.g. "get a building permit"). Retry once on the fast model.
    used = await complete('groq', { prompt: `${prompt}\n\nRemember: this is a 3D engine scene. Every step must be an engine edit (objects, materials, lighting, environment, scripts) executed through the tools above.`, json: true, temperature: 0.2, maxTokens: 1600 });
    parsed = normalisePlan(extractJson(used.text), message);
  }
  if (!parsed) {
    throw new ProviderError(`${used.provider} did not return a usable plan`, { provider: used.provider, retryable: true });
  }
  const value = {
    ...parsed,
    provider: used.provider,
    model: used.model,
    fallback: used.fallback,
    latencyMs: used.latencyMs,
    usage: used.usage,
  };
  cacheSet(key, value);
  return value;
}

export async function implement({ message, plan: planResult, scene, provider = 'groq' }) {
  const key = cacheKey(['impl', message, JSON.stringify(planResult.steps), scene?.counts?.entities, provider]);
  const hit = cacheGet(key);
  if (hit) return { ...hit, cached: true };
  const prompt = `${ROLES[provider] ?? ROLES.groq}

USER REQUEST:
"""${message}"""

APPROVED PLAN:
${JSON.stringify(planResult.steps, null, 1)}

CURRENT SCENE (JSON):
${sceneDigest(scene)}

ENGINE TOOLS AVAILABLE:
${toolList()}

PROP KINDS (single call, multi-part, already shaded — preferred for real objects): ${PROP_KINDS.join(', ')}
MATERIAL PRESETS: ${MATERIAL_PRESETS.join(', ')}
OBJECT KINDS: ${KINDS.join(', ')}
BLENDER TEMPLATES (blender.build, real bpy geometry): ${BLENDER_TEMPLATES.join(', ')}
BLENDER TEMPLATES (blender.build, real bpy geometry): ${BLENDER_TEMPLATES.join(', ')}

${PROGRAM_SCHEMA}`;
  const res = await complete(provider, { prompt, system: ROLES[provider], json: true, temperature: 0.2, maxTokens: 4096 });
  const parsed = extractJson(res.text);
  if (!parsed?.calls?.length) {
    throw new ProviderError(`${res.provider} did not return a usable program`, { provider: res.provider, retryable: true });
  }
  const value = {
    calls: parsed.calls.slice(0, 60),
    summary: parsed.summary ?? '',
    provider: res.provider,
    model: res.model,
    fallback: res.fallback,
    latencyMs: res.latencyMs,
    usage: res.usage,
  };
  cacheSet(key, value);
  return value;
}

export async function review({ message, program, scene, provider = 'openrouter' }) {
  const key = cacheKey(['review', message, JSON.stringify(program.calls).slice(0, 3000), provider]);
  const hit = cacheGet(key);
  if (hit) return { ...hit, cached: true };
  const prompt = `${ROLES[provider] ?? ROLES.openrouter}

USER REQUEST:
"""${message}"""

PROGRAM TO REVIEW:
${JSON.stringify(program.calls, null, 1)}

CURRENT SCENE (JSON):
${sceneDigest(scene, { maxEntities: 40 })}

${REVIEW_SCHEMA}`;
  const res = await complete(provider, { prompt, system: ROLES[provider], json: true, temperature: 0.1, maxTokens: 1500 });
  const parsed = extractJson(res.text);
  const value = {
    verdict: parsed?.verdict === 'changes' ? 'changes' : 'approve',
    issues: Array.isArray(parsed?.issues) ? parsed.issues.slice(0, 12) : [],
    notes: parsed?.notes ?? '',
    provider: res.provider,
    model: res.model,
    fallback: res.fallback,
    latencyMs: res.latencyMs,
    usage: res.usage,
  };
  cacheSet(key, value);
  return value;
}

/**
 * Structurer/repair pass. Used when the validator (below) finds structural
 * problems, or when the reviewer asks for changes and there is no second pass.
 */
export async function repair({ message, calls, problems, provider = 'cohere' }) {
  const prompt = `${ROLES.cohere}

USER REQUEST:
"""${message}"""

PROGRAM WITH PROBLEMS:
${JSON.stringify(calls, null, 1)}

PROBLEMS FOUND BY THE VALIDATOR:
${problems.map((p) => `- ${p}`).join('\n')}

Fix the program. Return JSON only: { "calls": [ { "id": "...", "tool": "...", "args": {...}, "why": "..." } ], "summary": "..." }
Keep every call that is already correct; only change what is broken.`;
  const res = await complete(provider, { prompt, system: ROLES.cohere, json: true, temperature: 0.1, maxTokens: 3000 });
  const parsed = extractJson(res.text);
  if (!parsed?.calls?.length) {
    throw new ProviderError(`${res.provider} could not repair the program`, { provider: res.provider, retryable: true });
  }
  return {
    calls: parsed.calls.slice(0, 60),
    summary: parsed.summary ?? '',
    provider: res.provider,
    model: res.model,
    latencyMs: res.latencyMs,
    usage: res.usage,
  };
}

/**
 * Structural validation — catches the mistakes models actually make: unknown
 * tools, missing required args, bad coordinates, unresolved "$id" references,
 * destructive calls the user did not ask for.
 */
export function validateProgram(calls, { userAsked = '' } = {}) {
  const problems = [];
  const required = {
    'scene.find': ['query'],
    'scene.select': ['id'],
    'scene.add': ['kind'],
    'scene.transform': ['id'],
    'scene.update': ['id', 'patch'],
    'material.set': ['id', 'patch'],
    'material.grade': ['ids', 'preset'],
    'world.environment': ['patch'],
    'world.renderer': ['patch'],
    'lighting.configure': ['id', 'patch'],
    'water.tune': ['id', 'patch'],
    'script.set': ['id', 'source'],
    'project.rename': ['name'],
    'history.restore': ['versionId'],
  };
  const askedDelete = /delete|remove|erase|মুছ|মুছে|delet/i.test(userAsked);
  const askedExport = /export|build|zip|ডাউনলোড|download/i.test(userAsked);
  const ids = new Set(calls.map((c) => c.id).filter(Boolean));
  calls.forEach((call, i) => {
    const label = call.id || `#${i + 1}`;
    if (!call.tool) problems.push(`${label}: missing "tool"`);
    else if (!TOOL_SPEC.some((t) => t.name === call.tool)) problems.push(`${label}: unknown tool "${call.tool}"`);
    for (const field of required[call.tool] ?? []) {
      if (call.args?.[field] === undefined || call.args?.[field] === null || call.args?.[field] === '') {
        problems.push(`${label} (${call.tool}): missing required argument "${field}"`);
      }
    }
    if (call.tool === 'blender.build' && !call.args?.template && !Array.isArray(call.args?.parts)) {
      problems.push(`${label} (blender.build): needs a "template" (${BLENDER_TEMPLATES.join(', ')}) or a "parts" list`);
    }
    if (call.tool === 'blender.build' && call.args?.template && !BLENDER_TEMPLATES.includes(String(call.args.template))) {
      problems.push(`${label} (blender.build): unknown template "${call.args.template}" — use one of ${BLENDER_TEMPLATES.join(', ')}`);
    }
    if (call.tool === 'world.light' && call.args?.preset && !LIGHTING_PRESETS.includes(String(call.args.preset))) {
      problems.push(`${label} (world.light): unknown preset "${call.args.preset}" — use one of ${LIGHTING_PRESETS.join(', ')}`);
    }
    if (call.tool === 'water.add' && call.args?.preset && !WATER_PRESETS.includes(String(call.args.preset))) {
      problems.push(`${label} (water.add): unknown preset "${call.args.preset}" — use one of ${WATER_PRESETS.join(', ')}`);
    }
    if (call.tool === 'water.tune' && call.args?.patch && typeof call.args.patch === 'object') {
      const known = ['waveHeight', 'waveLength', 'waveSpeed', 'windForce', 'transparency', 'depth', 'density', 'drag', 'segments', 'buoyancy', 'ripples', 'enabled', 'color', 'color2', 'underwaterColor'];
      const keys = Object.keys(call.args.patch).filter((k) => !known.includes(k));
      if (keys.length) problems.push(`${label} (water.tune): unsupported keys [${keys.join(', ')}]`);
    }
    if (call.tool === 'material.set') {
      const patch = call.args?.patch && typeof call.args.patch === 'object' ? call.args.patch : call.args;
      const known = ['baseColor', 'albedoColor', 'diffuseColor', 'color', 'albedo', 'emissive', 'emissiveColor', 'metallic', 'roughness', 'emissiveIntensity', 'opacity', 'uvScale'];
      const keys = Object.keys(patch ?? {}).filter((k) => !['id', 'patch'].includes(k));
      const unknown = keys.filter((k) => !known.includes(k));
      if (!keys.length || unknown.length === keys.length) {
        problems.push(`${label} (material.set): unsupported patch keys [${unknown.join(', ') || 'none'}] — use baseColor "#rrggbb", metallic, roughness, emissive, opacity`);
      }
    }
    if (call.tool === 'scene.delete' && !askedDelete) problems.push(`${label}: deletes objects but the user did not ask to delete anything`);
    if (call.tool === 'project.export' && !askedExport) problems.push(`${label}: exports a build but the user did not ask for an export`);
    if (call.tool === 'scene.add' && call.args?.kind && !KINDS.includes(call.args.kind)) {
      problems.push(`${label}: unknown kind "${call.args.kind}" (allowed: ${KINDS.join(', ')})`);
    }
    for (const field of ['position', 'rotation', 'scale']) {
      const v = call.args?.[field];
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
        problems.push(`${label}: ${field} must be [x,y,z] numbers`);
      }
    }
    const refs = JSON.stringify(call.args ?? {}).match(/"\$([A-Za-z0-9_-]+)"/g) ?? [];
    for (const ref of refs) {
      const target = ref.slice(2, -1);
      if (!ids.has(target)) problems.push(`${label}: references $${target} which is not an earlier step id`);
    }
  });
  if (!calls.length) problems.push('program is empty');
  if (calls.length > 60) problems.push('program has more than 60 calls');
  return problems;
}

/** Final verification prompt — did the executed program actually satisfy the request? */
export async function verify({ message, scene, execution, plan: planResult, provider = 'gemini' }) {
  const prompt = `You are verifying that an executed program satisfied the user's request.

USER REQUEST:
"""${message}"""

PLANNED STEPS:
${JSON.stringify(planResult?.steps ?? [], null, 1)}

WHAT ACTUALLY HAPPENED:
${JSON.stringify(execution?.results ?? [], null, 1).slice(0, 6000)}
Failed steps: ${JSON.stringify(execution?.failed ?? []).slice(0, 1200)}

SCENE AFTER EXECUTION:
${sceneDigest(scene, { maxEntities: 50 })}

Return JSON only:
{ "satisfied": true|false, "score": 0-100, "missing": ["..."], "next": ["short follow-up actions the user could ask for"] }
Be strict: if the request asked for something and the scene does not contain it, satisfied=false.
satisfied and score must agree: an empty missing list with satisfied=false means the scene is
correct and only optional polish is left, which is satisfied=true with a lower score.`;
  const res = await complete(provider, { prompt, json: true, temperature: 0.2, maxTokens: 1200 });
  const parsed = extractJson(res.text) ?? {};
  return {
    satisfied: parsed.satisfied === true,
    score: typeof parsed.score === 'number' ? Math.max(0, Math.min(100, parsed.score)) : null,
    missing: Array.isArray(parsed.missing) ? parsed.missing.slice(0, 8) : [],
    next: Array.isArray(parsed.next) ? parsed.next.slice(0, 6) : [],
    provider: res.provider,
    model: res.model,
    latencyMs: res.latencyMs,
  };
}

/** Vision review of the rendered result (screenshot → Gemini). */
export async function visualReview({ message, screenshot, provider = 'gemini' }) {
  const prompt = `This is the NEXO Engine viewport after applying: """${message}""".
Judge the rendered result like a technical art director: composition, scale, lighting, materials, emptiness, obvious artifacts.
Return JSON only:
{ "score": 0-100, "issues": ["..."], "suggestions": ["..."] }`;
  const res = await complete(provider, { prompt, images: [screenshot], json: true, temperature: 0.3, maxTokens: 900, capability: 'vision' });
  const parsed = extractJson(res.text) ?? {};
  return {
    score: typeof parsed.score === 'number' ? parsed.score : null,
    issues: Array.isArray(parsed.issues) ? parsed.issues.slice(0, 8) : [],
    suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 8) : [],
    provider: res.provider,
    model: res.model,
    latencyMs: res.latencyMs,
  };
}


/**
 * Reference photo → scene plan.
 *
 * The user's complaint was specific: the AI "builds" things that look nothing
 * like the picture. So this pass does not draw anything — it *reads* the photo
 * and returns concrete ground truth (horizon, subject, palette, materials, sun
 * direction, fog, grades) which the browser then turns into a real scene. Every
 * field is captured from the image, and the prompt forbids inventing detail that
 * is not visible.
 */
export async function sceneFromImage({ image, request, provider = 'gemini' }) {
  const prompt = `You are a technical art director. Read this photograph and describe it well enough that a renderer can reproduce the SAME look.

USER REQUEST: """${request ?? 'make the scene look like this photo'}"""

Return JSON only:
{
  "summary": "one sentence: what this place is",
  "timeOfDay": 0-24,
  "weather": "clear|cloudy|overcast|rain|fog|snow",
  "sun": { "elevation": -8..90, "azimuth": 0..360, "kelvin": 1800..10000, "intensity": 0..1, "shadowsSoftness": 0..1 },
  "sky": { "zenith": "#rrggbb", "horizon": "#rrggbb", "haze": "#rrggbb", "cloudCover": 0..1 },
  "fog": { "density": 0..1, "color": "#rrggbb" },
  "ground": { "albedo": "#rrggbb", "roughness": 0..1, "material": "grass|sand|rock|soil|concrete|asphalt|snow|water|wood" },
  "palette": ["#rrggbb", "..."],
  "grading": { "exposure": 0.4..2, "contrast": 0.7..1.4, "saturation": 0.6..1.4, "temperature": -1..1, "tint": -1..1, "bloom": 0..1, "vignette": 0..1, "grain": 0..1 },
  "horizonY": 0..1,
  "lens": "wide|normal|tele",
  "props": [ { "kind": "tree|pineTree|bush|rock|house|arch|pillar|fence|water|terrain", "count": 1..60, "size": 0.3..4, "seedZone": "left|center|right|all", "why": "what you saw" } ],
  "confidence": 0..1
}
Rules: only describe what is actually visible in the photo. Colours are sampled from the image, not invented. If the photo is a studio/indoor shot, say so in summary and keep props empty.`;
  const res = await complete(provider, { prompt, images: [image], json: true, temperature: 0.15, maxTokens: 1600, capability: 'vision' });
  const parsed = extractJson(res.text) ?? {};
  const clamp = (v, lo, hi, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback);
  const hex = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : fallback);
  const props = Array.isArray(parsed.props) ? parsed.props : [];
  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 300) : 'scene from photo',
    timeOfDay: clamp(parsed.timeOfDay, 0, 24, 12),
    weather: ['clear', 'cloudy', 'overcast', 'rain', 'fog', 'snow'].includes(parsed.weather) ? parsed.weather : 'clear',
    sun: {
      elevation: clamp(parsed.sun?.elevation, -8, 90, 45),
      azimuth: clamp(parsed.sun?.azimuth, 0, 360, 60),
      kelvin: clamp(parsed.sun?.kelvin, 1800, 10000, 5500),
      intensity: clamp(parsed.sun?.intensity, 0, 1, 0.7),
      shadowsSoftness: clamp(parsed.sun?.shadowsSoftness, 0, 1, 0.4),
    },
    sky: {
      zenith: hex(parsed.sky?.zenith, '#3f6ea8'),
      horizon: hex(parsed.sky?.horizon, '#cdd7de'),
      haze: hex(parsed.sky?.haze, '#c8d2da'),
      cloudCover: clamp(parsed.sky?.cloudCover, 0, 1, 0.2),
    },
    fog: { density: clamp(parsed.fog?.density, 0, 1, 0.15), color: hex(parsed.fog?.color, '#c8d2da') },
    ground: {
      albedo: hex(parsed.ground?.albedo, '#6c6f5f'),
      roughness: clamp(parsed.ground?.roughness, 0, 1, 0.8),
      material: typeof parsed.ground?.material === 'string' ? parsed.ground.material : 'soil',
    },
    palette: (Array.isArray(parsed.palette) ? parsed.palette : []).map((c) => hex(c, '')).filter(Boolean).slice(0, 6),
    grading: {
      exposure: clamp(parsed.grading?.exposure, 0.4, 2, 1.05),
      contrast: clamp(parsed.grading?.contrast, 0.7, 1.4, 1.05),
      saturation: clamp(parsed.grading?.saturation, 0.6, 1.4, 1.02),
      temperature: clamp(parsed.grading?.temperature, -1, 1, 0),
      tint: clamp(parsed.grading?.tint, -1, 1, 0),
      bloom: clamp(parsed.grading?.bloom, 0, 1, 0.25),
      vignette: clamp(parsed.grading?.vignette, 0, 1, 0.25),
      grain: clamp(parsed.grading?.grain, 0, 1, 0.08),
    },
    horizonY: clamp(parsed.horizonY, 0, 1, 0.45),
    lens: ['wide', 'normal', 'tele'].includes(parsed.lens) ? parsed.lens : 'normal',
    props: props
      .filter((p) => p && typeof p.kind === 'string')
      .slice(0, 12)
      .map((p) => ({
        kind: String(p.kind),
        count: clamp(p.count, 1, 60, 3),
        size: clamp(p.size, 0.3, 4, 1),
        seedZone: ['left', 'center', 'right', 'all'].includes(p.seedZone) ? p.seedZone : 'all',
        why: typeof p.why === 'string' ? p.why.slice(0, 120) : '',
      })),
    confidence: clamp(parsed.confidence, 0, 1, 0.5),
    provider: res.provider,
    model: res.model,
    latencyMs: res.latencyMs,
  };
}

export const TRANSLATE_SCHEMA = `Return JSON only: { "english": "...", "language": "en|bn|banglish", "intent": "short label" }`;

/** Bangla / Banglish → precise English instruction (Cohere, cheap + multilingual). */
export async function normaliseIntent({ message, provider = 'cohere' }) {
  if (!/[\u0980-\u09FF]/.test(message) && !/\b(koro|kore|koren|dao|deb|banao|banai|rakho|choto|boro|vallage|valo|ekta|ekti|amar|ami|kivabe)\b/i.test(message)) {
    return { english: message, language: 'en', intent: 'direct', provider: 'none' };
  }
  const res = await complete(provider, {
    prompt: `Normalise this NEXO Engine request into precise English. Keep every concrete detail (counts, names, colours, materials).
REQUEST: """${message}"""
${TRANSLATE_SCHEMA}`,
    json: true,
    temperature: 0.1,
    maxTokens: 500,
  });
  const parsed = extractJson(res.text) ?? {};
  return {
    english: typeof parsed.english === 'string' && parsed.english.trim() ? parsed.english.trim() : message,
    language: parsed.language ?? 'bn',
    intent: parsed.intent ?? 'translated',
    provider: res.provider,
  };
}
