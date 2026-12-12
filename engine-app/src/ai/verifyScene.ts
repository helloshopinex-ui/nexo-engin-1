/**
 * Deterministic post-run checks.
 *
 * The LLM reviewer answers "does this satisfy the request?" from a scene digest,
 * and it can be fooled: in a real run it accepted a duplicated *empty* parent
 * node (`ent_xx`, kind `empty`, no geometry) as "a tree", scored it 50/100, and
 * the user — correctly — saw no tree. A model's opinion is not evidence, so any
 * request shape we can check in code is checked in code first, and an LLM cannot
 * upgrade a failed mechanical check to "satisfied".
 *
 * The rules here are deliberately conservative: they only fire when the user's
 * request names something concrete (a tree, water, night lighting, …) so a
 * vague prompt is still judged by the reviewer.
 */
import type { ProjectDocument } from '../engine/types';
import type { VerifyResult } from './client';

const NON_GEOMETRY = new Set([
  'empty',
  'boxCollider',
  'directionalLight',
  'pointLight',
  'spotLight',
  'hemisphericLight',
  'camera',
]);

/** The only check that runs for every request; never counted as a requirement. */
const ALWAYS_ON_LABEL = 'scene still has visible geometry';

export interface MechanicalCheck {
  label: string;
  ok: boolean;
  detail: string;
}

/** Entities that actually draw something, optionally including descendants. */
function renderable(doc: ProjectDocument) {
  const parents = new Set(doc.entities.map((e) => e.parentId).filter(Boolean) as string[]);
  return doc.entities.filter((e) => {
    if (!e.visible || !e.mesh.enabled) return false;
    const draws = !NON_GEOMETRY.has(e.mesh.primitive);
    // An empty parent only counts if it has children that draw something.
    return draws || parents.has(e.id);
  });
}

/** True when an entity has geometry of its own or a descendant that does. */
function hasVisibleGeometry(doc: ProjectDocument, id: string): boolean {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const stack = [id];
  const seen = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const entity = byId.get(current);
    if (!entity) continue;
    if (entity.visible && entity.mesh.enabled && !NON_GEOMETRY.has(entity.mesh.primitive)) return true;
    for (const child of doc.entities) if (child.parentId === current) stack.push(child.id);
  }
  return false;
}

/**
 * Runs every mechanical check that the request implies.
 * `before` is the digest of the document prior to the run.
 */
export function mechanicalChecks(
  request: string,
  doc: ProjectDocument,
  before: ProjectDocument | null,
): MechanicalCheck[] {
  const text = request.toLowerCase();
  const checks: MechanicalCheck[] = [];
  const count = (kind: string) => doc.entities.filter((e) => e.mesh.primitive === kind).length;

  // --- trees / foliage -----------------------------------------------------
  if (/\b(tree|trees|gach|গাছ)\b/i.test(text)) {
    // Include non-drawing nodes on purpose: an empty parent called "Tree 1" is
    // exactly the failure we are guarding against, so it must be reported as a
    // tree node that draws nothing rather than ignored.
    const foliage = doc.entities.filter((e) => /tree|foliage|leaf|leaves|canopy|trunk/i.test(e.name) && e.visible);
    const withGeometry = foliage.filter((e) => hasVisibleGeometry(doc, e.id));
    checks.push({
      label: 'tree has visible geometry',
      ok: withGeometry.length > 0,
      detail: withGeometry.length
        ? `${withGeometry.length} tree part(s) with geometry (${withGeometry
            .slice(0, 3)
            .map((e) => `${e.name}:${e.mesh.primitive}`)
            .join(', ')})`
        : foliage.length
          ? `${foliage.length} node(s) named like a tree but none of them draws anything (empty parents only)`
          : 'no tree node in the scene',
    });
    if (before && foliage.length === 0) {
      checks.push({ label: 'tree was actually added', ok: false, detail: 'the run added no tree' });
    }
  }

  // --- water ---------------------------------------------------------------
  if (/\b(water|river|sea|ocean|lake|pond|pani|পানি|নদী|সমুদ্র)\b/i.test(text)) {
    const water = count('water');
    checks.push({
      label: 'water surface exists',
      ok: water > 0,
      detail: water > 0 ? `${water} water body(ies)` : 'no water entity in the scene',
    });
  }

  // --- lighting ------------------------------------------------------------
  if (/\b(night|dark|moon|রাত|moonlit)\b/i.test(text)) {
    const env = doc.environment;
    const elevation = env.sunAnchor ? env.sunElevation : 12 - Math.cos((env.timeOfDay / 24) * Math.PI * 2) * 12;
    checks.push({
      label: 'scene is actually night',
      ok: elevation < 8,
      detail: `sun elevation ${Number(elevation).toFixed(1)}°`,
    });
  }
  if (/\b(sunset|golden hour|dusk|সূর্যাস্ত)\b/i.test(text)) {
    const elevation = doc.environment.sunAnchor ? doc.environment.sunElevation : 99;
    checks.push({
      label: 'sun is low for sunset',
      ok: elevation < 25,
      detail: `sun elevation ${Number(elevation).toFixed(1)}°`,
    });
  }

  // --- generic "add N things" ---------------------------------------------
  const addMatch = /\badd\s+(?:a\s+|one\s+)?(\d+)\s+(.+)/i.exec(request);
  if (addMatch) {
    const wanted = Number(addMatch[1]);
    const added = before ? Math.max(0, doc.entities.length - before.entities.length) : doc.entities.length;
    checks.push({
      label: `added ${wanted} object(s)`,
      ok: added >= wanted,
      detail: `${added} object(s) added`,
    });
  }

  // --- nothing visible at all ---------------------------------------------
  checks.push({
    label: ALWAYS_ON_LABEL,
    ok: renderable(doc).length > 0,
    detail: `${renderable(doc).length} visible entit(ies)`,
  });

  return checks;
}

/**
 * Merges the mechanical verdict with the reviewer's JSON. Mechanics win: the
 * reviewer can only ever make the result *more* pessimistic, never override a
 * failed check.
 */
export function mergeVerification(
  reviewer: VerifyResult,
  checks: MechanicalCheck[],
): VerifyResult {
  const failed = checks.filter((c) => !c.ok);
  // "Is anything on screen at all?" is a guard, not a request requirement: an
  // empty label (the AI scoped a mesh inside a parent it had just created) must
  // not score 0/100.
  const required = checks.filter((c) => c.label !== ALWAYS_ON_LABEL);
  // A reviewer that lists nothing missing while refusing the result is not
  // saying "broken", it is saying "could be nicer". Trust the shorter signal:
  // every check passed and nothing is missing means the request is met.
  const reviewerSaysEmptyButRefused =
    !reviewer.satisfied && reviewer.missing.length === 0 && failed.length === 0;
  const requiredFailed = required.filter((c) => !c.ok);
  const passRatio = required.length ? (required.length - requiredFailed.length) / required.length : 1;
  const mechanicalScore = Math.round(passRatio * 100);
  const score = reviewer.score === null ? mechanicalScore : Math.min(reviewer.score, mechanicalScore);
  const missing = [
    ...failed.map((c) => `${c.label} — ${c.detail}`),
    ...reviewer.missing.filter((m) => !failed.some((c) => m.toLowerCase().includes(c.label.split(' ')[0]))),
  ];
  return {
    ...reviewer,
    satisfied: (reviewer.satisfied || reviewerSaysEmptyButRefused) && failed.length === 0,
    score,
    missing: missing.slice(0, 8),
    next: failed.length
      ? [
          ...failed.slice(0, 3).map((c) => `Fix: ${c.label} (${c.detail}).`),
          ...reviewer.next,
        ].slice(0, 6)
      : reviewer.next,
    checks: checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail })),
  };
}
