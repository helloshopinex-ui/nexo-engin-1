import { useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { Icon, PrimitiveIcon } from './Icons';
import { EmptyState } from './ui';
import type { Entity, PrimitiveKind } from '../engine/types';

const ADDABLE: { kind: PrimitiveKind; label: string; group: string }[] = [
  { kind: 'box', label: 'Box', group: 'Shapes' },
  { kind: 'sphere', label: 'Sphere', group: 'Shapes' },
  { kind: 'cylinder', label: 'Cylinder', group: 'Shapes' },
  { kind: 'cone', label: 'Cone', group: 'Shapes' },
  { kind: 'capsule', label: 'Capsule', group: 'Shapes' },
  { kind: 'torus', label: 'Torus', group: 'Shapes' },
  { kind: 'plane', label: 'Plane', group: 'Shapes' },
  { kind: 'disc', label: 'Disc', group: 'Shapes' },
  { kind: 'ground', label: 'Ground', group: 'World' },
  { kind: 'terrain', label: 'Terrain', group: 'World' },
  { kind: 'water', label: 'Water', group: 'World' },
  { kind: 'directionalLight', label: 'Directional light', group: 'Lights' },
  { kind: 'pointLight', label: 'Point light', group: 'Lights' },
  { kind: 'spotLight', label: 'Spot light', group: 'Lights' },
  { kind: 'hemisphericLight', label: 'Ambient light', group: 'Lights' },
  { kind: 'camera', label: 'Camera', group: 'Gameplay' },
  { kind: 'character', label: 'Character', group: 'Gameplay' },
  { kind: 'particleSystem', label: 'Particles', group: 'Gameplay' },
  { kind: 'boxCollider', label: 'Trigger volume', group: 'Gameplay' },
  { kind: 'empty', label: 'Empty', group: 'Utility' },
  // extension pack — compound props read as objects, not blended geometry
  { kind: 'tree', label: 'Tree', group: 'Props' },
  { kind: 'pineTree', label: 'Pine tree', group: 'Props' },
  { kind: 'bush', label: 'Bush', group: 'Props' },
  { kind: 'rock', label: 'Rock', group: 'Props' },
  { kind: 'house', label: 'House', group: 'Props' },
  { kind: 'arch', label: 'Arch', group: 'Props' },
  { kind: 'pillar', label: 'Pillar', group: 'Props' },
  { kind: 'fence', label: 'Fence', group: 'Props' },
  { kind: 'staircase', label: 'Staircase', group: 'Props' },
  { kind: 'wedge', label: 'Wedge', group: 'Shapes' },
  { kind: 'hexagon', label: 'Hexagon', group: 'Shapes' },
  { kind: 'pyramid', label: 'Pyramid', group: 'Shapes' },
  { kind: 'torusKnot', label: 'Torus knot', group: 'Shapes' },
  { kind: 'tube', label: 'Tube', group: 'Shapes' },
];

/**
 * Scene outliner.
 *
 * Implements an accessible tree (role="tree": arrow-key navigation, Home/End,
 * expand/collapse), drag-and-drop reparenting, multi-select, inline rename and
 * per-row visibility / lock toggles. Stable `data-entity-id` attributes make the
 * hierarchy addressable by external browser agents.
 */
export function HierarchyPanel() {
  const doc = useEditor((s) => s.doc);
  const selectedIds = useEditor((s) => s.selectedIds);
  const select = useEditor((s) => s.select);
  const renameEntity = useEditor((s) => s.renameEntity);
  const reparentEntity = useEditor((s) => s.reparentEntity);
  const deleteEntities = useEditor((s) => s.deleteEntities);
  const duplicateEntities = useEditor((s) => s.duplicateEntities);
  const updateEntity = useEditor((s) => s.updateEntity);
  const addEntity = useEditor((s) => s.addEntity);

  const [filter, setFilter] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const roots = useMemo(() => doc.entities.filter((e) => !e.parentId), [doc.entities]);
  const byParent = useMemo(() => {
    const map = new Map<string | null, Entity[]>();
    for (const e of doc.entities) {
      const arr = map.get(e.parentId) ?? [];
      arr.push(e);
      map.set(e.parentId, arr);
    }
    return map;
  }, [doc.entities]);

  const matches = (e: Entity) =>
    !filter.trim() ||
    e.name.toLowerCase().includes(filter.toLowerCase()) ||
    e.mesh.primitive.includes(filter.toLowerCase()) ||
    e.tags.some((t) => t.toLowerCase().includes(filter.toLowerCase()));

  const rows: { entity: Entity; depth: number }[] = [];
  const walk = (list: Entity[], depth: number) => {
    for (const entity of list) {
      const kids = byParent.get(entity.id) ?? [];
      const visible = matches(entity);
      const childMatches = kids.some((k) => matches(k));
      if (visible || childMatches || filter === '') {
        rows.push({ entity, depth });
        const isCollapsed = collapsed[entity.id];
        if (!isCollapsed) walk(kids, depth + 1);
      }
    }
  };
  walk(roots, 0);

  const toggleCollapse = (id: string) => setCollapsed((c) => ({ ...c, [id]: !c[id] }));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const idx = rows.findIndex((r) => r.entity.id === useEditor.getState().primaryId);
    if (e.key === 'ArrowDown' && idx >= 0 && idx < rows.length - 1) {
      e.preventDefault();
      select(rows[idx + 1].entity.id, e.shiftKey);
    }
    if (e.key === 'ArrowUp' && idx > 0) {
      e.preventDefault();
      select(rows[idx - 1].entity.id, e.shiftKey);
    }
    if (e.key === 'ArrowRight' && idx >= 0) {
      const row = rows[idx];
      if (!collapsed[row.entity.id] && (byParent.get(row.entity.id)?.length ?? 0) > 0) {
        e.preventDefault();
        const firstChild = rows[idx + 1];
        if (firstChild) select(firstChild.entity.id);
      } else {
        toggleCollapse(row.entity.id);
      }
    }
    if (e.key === 'ArrowLeft' && idx >= 0) {
      const row = rows[idx];
      if (!collapsed[row.entity.id] && (byParent.get(row.entity.id)?.length ?? 0) > 0) {
        toggleCollapse(row.entity.id);
      } else if (row.entity.parentId) {
        select(row.entity.parentId);
      }
    }
    if (e.key === 'Delete' && selectedIds.length) {
      e.preventDefault();
      deleteEntities(selectedIds);
    }
    if (e.key === 'F2' && idx >= 0) {
      e.preventDefault();
      setRenaming(rows[idx].entity.id);
      setRenameValue(rows[idx].entity.name);
    }
  };

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <div className="row gap-4" style={{ padding: '6px 8px', borderBottom: '1px solid var(--line)' }}>
        <div className="row gap-4 grow" style={{ background: 'var(--bg-1)', border: '1px solid var(--line)', borderRadius: 4, padding: '0 6px', height: 24 }}>
          <Icon.Search size={12} style={{ color: 'var(--text-4)' }} />
          <input
            className="input"
            style={{ border: 'none', background: 'transparent', padding: 0, height: 22 }}
            placeholder="Filter scene…"
            aria-label="Filter scene hierarchy"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <div style={{ position: 'relative' }}>
          <button
            className="btn sm icon"
            onClick={() => setAddOpen((v) => !v)}
            title="Add object"
            aria-label="Add object"
            aria-expanded={addOpen}
            data-nexo-action="add-entity"
          >
            <Icon.Plus size={13} />
          </button>
          {addOpen && (
            <div
              className="card"
              style={{ position: 'absolute', right: 0, top: 26, width: 214, zIndex: 40, maxHeight: 420, overflow: 'auto' }}
              onMouseLeave={() => setAddOpen(false)}
            >
              {Array.from(new Set(ADDABLE.map((a) => a.group))).map((group) => (
                <div key={group}>
                  <div className="eyebrow" style={{ padding: '6px 8px 3px' }}>{group}</div>
                  {ADDABLE.filter((a) => a.group === group).map((a) => (
                    <button
                      key={a.kind}
                      className="btn ghost sm block"
                      style={{ justifyContent: 'flex-start', borderRadius: 0 }}
                      onClick={() => {
                        const parent = useEditor.getState().primaryId;
                        addEntity(a.kind, parent ?? null);
                        setAddOpen(false);
                      }}
                    >
                      <PrimitiveIcon kind={a.kind} size={13} />
                      {a.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div
        className="panel-body"
        id="nexo-hierarchy"
        role="tree"
        aria-label="Scene hierarchy"
        tabIndex={0}
        ref={listRef}
        onKeyDown={onKeyDown}
        style={{ paddingBottom: 12 }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (dragId && dropTarget === null) reparentEntity(dragId, null);
          setDragId(null);
          setDropTarget(null);
        }}
      >
        {rows.length === 0 && (
          <EmptyState
            icon={<Icon.Layers size={22} />}
            title="Scene is empty"
            hint="Add an object from the + menu, or open a starter project from the hub."
          />
        )}
        {rows.map(({ entity, depth }) => {
          const selected = selectedIds.includes(entity.id);
          const hasKids = (byParent.get(entity.id)?.length ?? 0) > 0;
          const isCollapsed = !!collapsed[entity.id];
          return (
            <div
              key={entity.id}
              role="treeitem"
              aria-level={depth + 1}
              aria-selected={selected}
              aria-expanded={hasKids ? !isCollapsed : undefined}
              data-entity-id={entity.id}
              data-entity-name={entity.name}
              data-entity-kind={entity.mesh.primitive}
              className={`tree-row ${selected ? 'selected' : ''} ${!entity.visible ? 'hidden-object' : ''} ${dropTarget === entity.id ? 'drop-target' : ''}`}
              style={{ paddingLeft: 4 + depth * 12 }}
              draggable={renaming !== entity.id}
              onDragStart={() => setDragId(entity.id)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragId && dragId !== entity.id) setDropTarget(entity.id);
              }}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(e) => {
                e.stopPropagation();
                e.preventDefault();
                if (dragId && dragId !== entity.id) reparentEntity(dragId, entity.id);
                setDragId(null);
                setDropTarget(null);
              }}
              onClick={(e) => select(entity.id, e.shiftKey || e.ctrlKey || e.metaKey)}
              onDoubleClick={() => {
                setRenaming(entity.id);
                setRenameValue(entity.name);
              }}
            >
              <span
                className="tree-caret"
                role="button"
                aria-label={isCollapsed ? 'Expand' : 'Collapse'}
                onClick={(e) => {
                  e.stopPropagation();
                  if (hasKids) toggleCollapse(entity.id);
                }}
              >
                {hasKids ? <Icon.ChevronRight size={11} style={{ transform: isCollapsed ? 'none' : 'rotate(90deg)' }} /> : null}
              </span>
              <span className="tree-icon"><PrimitiveIcon kind={entity.mesh.primitive} size={13} /></span>
              {renaming === entity.id ? (
                <input
                  className="tree-input"
                  autoFocus
                  value={renameValue}
                  aria-label="Rename object"
                  onChange={(e) => setRenameValue(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={() => {
                    if (renameValue.trim()) renameEntity(entity.id, renameValue.trim());
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <span className="tree-name" title={`${entity.name} · ${entity.mesh.primitive}`}>{entity.name}</span>
              )}
              <span className="tree-actions">
                <button
                  className="icon-btn"
                  style={{ width: 18, height: 18 }}
                  title={entity.visible ? 'Hide' : 'Show'}
                  aria-label={`${entity.visible ? 'Hide' : 'Show'} ${entity.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateEntity(entity.id, { visible: !entity.visible });
                  }}
                >
                  {entity.visible ? <Icon.Eye size={11} /> : <Icon.EyeOff size={11} />}
                </button>
                <button
                  className="icon-btn"
                  style={{ width: 18, height: 18 }}
                  title={entity.locked ? 'Unlock' : 'Lock'}
                  aria-label={`${entity.locked ? 'Unlock' : 'Lock'} ${entity.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateEntity(entity.id, { locked: !entity.locked });
                  }}
                >
                  {entity.locked ? <Icon.Lock size={11} /> : <Icon.Unlock size={11} />}
                </button>
              </span>
            </div>
          );
        })}
      </div>

      <div className="row-between" style={{ padding: '4px 8px', borderTop: '1px solid var(--line)', background: 'var(--bg-1)' }}>
        <span className="dim" style={{ fontSize: 10 }}>{doc.entities.length} objects · {selectedIds.length} selected</span>
        <div className="row gap-2">
          <button
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            disabled={!selectedIds.length}
            title="Duplicate (Ctrl+D)"
            aria-label="Duplicate selection"
            onClick={() => duplicateEntities(selectedIds)}
          >
            <Icon.Layers size={12} />
          </button>
          <button
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            disabled={!selectedIds.length}
            title="Delete (Del)"
            aria-label="Delete selection"
            onClick={() => deleteEntities(selectedIds)}
          >
            <Icon.Trash size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}
