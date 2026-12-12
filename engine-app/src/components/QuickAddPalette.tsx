/**
 * Quick-add palette.
 *
 * The hierarchy "+" menu is where you add a node *into* a parent, which is the
 * right place for structure but a bad place for inspiration: you have to leave
 * the viewport, open a menu and read twenty rows. This palette is the opposite:
 * it lives inside the viewport, grouped by intent (shape / prop / light /
 * utility), and every entry adds the node *and* frames it.
 *
 * Searchable with the keyboard (`Q`, or just start typing while it is open) and
 * driven entirely from the store, so the AI and the palette create identical
 * entities.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import type { PrimitiveKind } from '../engine/types';
import { Icon } from './Icons';

interface Entry {
  kind: PrimitiveKind;
  label: string;
  hint: string;
  group: 'Shapes' | 'Props' | 'Lights' | 'Utility';
  icon: keyof typeof Icon;
  /** Keys that should match this entry in the filter box. */
  aliases?: string;
}

export const QUICK_ADD: Entry[] = [
  // --- parametric shapes (the extension pack) ------------------------------
  { kind: 'box', label: 'Box', hint: '1 m cube', group: 'Shapes', icon: 'Cube' },
  { kind: 'sphere', label: 'Sphere', hint: 'PBR ball', group: 'Shapes', icon: 'Sphere' },
  { kind: 'cylinder', label: 'Cylinder', hint: 'Turned column', group: 'Shapes', icon: 'Cylinder' },
  { kind: 'cone', label: 'Cone', hint: 'Tapered', group: 'Shapes', icon: 'Cone' },
  { kind: 'capsule', label: 'Capsule', hint: 'Capped pill', group: 'Shapes', icon: 'Capsule' },
  { kind: 'torus', label: 'Torus', hint: 'Ring', group: 'Shapes', icon: 'Torus' },
  { kind: 'torusKnot', label: 'Torus knot', hint: 'Self-intersecting ring', group: 'Shapes', icon: 'Torus' },
  { kind: 'wedge', label: 'Wedge', hint: 'Ramp / slope', group: 'Shapes', icon: 'Wedge' },
  { kind: 'hexagon', label: 'Hexagon', hint: 'Six-sided prism', group: 'Shapes', icon: 'Hexagon', aliases: 'prism' },
  { kind: 'pyramid', label: 'Pyramid', hint: 'Four-sided apex', group: 'Shapes', icon: 'Pyramid' },
  { kind: 'tube', label: 'Tube', hint: 'Smooth pipe', group: 'Shapes', icon: 'Cylinder', aliases: 'pipe' },
  { kind: 'plane', label: 'Plane', hint: 'Double-sided quad', group: 'Shapes', icon: 'Plane' },
  { kind: 'disc', label: 'Disc', hint: 'Flat circle', group: 'Shapes', icon: 'Plane' },

  // --- props (compound, materialised) --------------------------------------
  { kind: 'tree', label: 'Tree', hint: 'Trunk + canopy · wood & foliage', group: 'Props', icon: 'Tree', aliases: 'gach plant' },
  { kind: 'pineTree', label: 'Pine tree', hint: 'Three-tier conifer', group: 'Props', icon: 'Tree', aliases: 'fir conifer' },
  { kind: 'bush', label: 'Bush', hint: 'Low shrub cluster', group: 'Props', icon: 'Tree', aliases: 'shrub hedge' },
  { kind: 'rock', label: 'Rock', hint: 'Weathered boulder', group: 'Props', icon: 'Rock', aliases: 'stone boulder' },
  { kind: 'house', label: 'House', hint: 'Walls, roof, door, window', group: 'Props', icon: 'House', aliases: 'building hut' },
  { kind: 'arch', label: 'Arch', hint: 'Gateway lintel', group: 'Props', icon: 'Arch', aliases: 'gate doorway' },
  { kind: 'pillar', label: 'Pillar', hint: 'Classical column', group: 'Props', icon: 'Cylinder', aliases: 'column' },
  { kind: 'fence', label: 'Fence', hint: 'Six posts + two rails', group: 'Props', icon: 'Fence', aliases: 'railing barrier' },
  { kind: 'staircase', label: 'Staircase', hint: 'Six treads', group: 'Props', icon: 'Stairs', aliases: 'steps stairs' },

  // --- world / lights ------------------------------------------------------
  { kind: 'ground', label: 'Ground', hint: 'Large studio floor', group: 'Utility', icon: 'Ground' },
  { kind: 'terrain', label: 'Terrain', hint: 'Heightmap landscape', group: 'Utility', icon: 'Terrain' },
  { kind: 'water', label: 'Water', hint: 'Physical waves + buoyancy', group: 'Utility', icon: 'Water' },
  { kind: 'directionalLight', label: 'Sun light', hint: 'Directional shadow caster', group: 'Lights', icon: 'Sun' },
  { kind: 'pointLight', label: 'Point light', hint: 'Omni falloff', group: 'Lights', icon: 'Light' },
  { kind: 'spotLight', label: 'Spot light', hint: 'Cone + penumbra', group: 'Lights', icon: 'Light' },
  { kind: 'hemisphericLight', label: 'Ambient', hint: 'Sky/ground hemispheric', group: 'Lights', icon: 'Light' },
  { kind: 'particleSystem', label: 'Particles', hint: 'Lightweight emitter', group: 'Utility', icon: 'Particles' },
  { kind: 'character', label: 'Character', hint: 'Third-person controller', group: 'Utility', icon: 'Character' },
  { kind: 'boxCollider', label: 'Trigger', hint: 'Overlap volume', group: 'Utility', icon: 'CubeBox' },
  { kind: 'camera', label: 'Camera', hint: 'Game camera node', group: 'Utility', icon: 'Camera' },
  { kind: 'empty', label: 'Empty', hint: 'Group / pivot', group: 'Utility', icon: 'Folder' },
];

const GROUPS = ['Props', 'Shapes', 'Lights', 'Utility'] as const;

export function QuickAddPalette({ onClose }: { onClose: () => void }) {
  const addEntity = useEditor((s) => s.addEntity);
  const primaryId = useEditor((s) => s.primaryId);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<(typeof GROUPS)[number] | 'All'>('Props');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return QUICK_ADD.filter((e) => {
      if (group !== 'All' && e.group !== group) return false;
      if (!q) return true;
      return `${e.label} ${e.hint} ${e.aliases ?? ''} ${e.kind}`.toLowerCase().includes(q);
    });
  }, [query, group]);

  const add = (kind: PrimitiveKind, intoSelection: boolean) => {
    // Root by default: a palette click should never silently inherit a selected
    // node's transform (which is how a house ends up inside a tree). Alt-click,
    // or the hierarchy "+" menu, parents into the selection on purpose.
    addEntity(kind, intoSelection ? primaryId ?? null : null);
    // The store already frames the new node; keep the palette open for staging
    // several objects in a row, which is how scenes actually get built.
    inputRef.current?.focus();
  };

  return (
    <div className="quick-add" role="dialog" aria-label="Add node">
      <header className="quick-add-head">
        <Icon.Plus size={12} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && items[0]) add(items[0].kind, e.altKey);
          }}
          placeholder="Add a node — tree, house, torus knot…"
          aria-label="Filter node types"
        />
        <span className="quick-add-hint mono">{items.length}</span>
        <button className="icon-btn" aria-label="Close add menu" onClick={onClose}>
          <Icon.Close size={12} />
        </button>
      </header>
      <div className="quick-add-tabs" role="tablist">
        {(['All', ...GROUPS] as const).map((g) => (
          <button
            key={g}
            role="tab"
            aria-selected={group === g}
            className={`quick-add-tab ${group === g ? 'active' : ''}`}
            onClick={() => setGroup(g)}
          >
            {g}
          </button>
        ))}
      </div>
      <div className="quick-add-grid">
        {items.map((entry) => {
          const Cmp = Icon[entry.icon];
          return (
            <button
              key={entry.kind}
              className="quick-add-item"
              onClick={(e) => add(entry.kind, e.altKey)}
              title={`${entry.hint}${primaryId ? ' · Alt-click to add inside the selection' : ''}`}
            >
              <Cmp size={14} />
              <span className="quick-add-label">{entry.label}</span>
              <span className="quick-add-desc">{entry.hint}</span>
            </button>
          );
        })}
        {!items.length && <p className="dim quick-add-empty">Nothing matches “{query}”.</p>}
      </div>
      <footer className="quick-add-foot dim">
        Enter adds the first match · Esc closes{primaryId ? ' · Alt-click to nest inside the selection' : ''}
      </footer>
    </div>
  );
}
