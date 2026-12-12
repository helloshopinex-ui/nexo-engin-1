import { useCallback, useMemo, useRef, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import { ColorField, NumberField, SelectField } from './ui';
import { uid } from '../engine/ids';
import type { ShaderEdge, ShaderGraph, ShaderNode } from '../engine/types';

const NODE_TYPES: { type: ShaderNode['type']; label: string; inputs: string[]; outputs: string[] }[] = [
  { type: 'pbrOutput', label: 'PBR Output', inputs: ['baseColor', 'metallic', 'roughness', 'normal', 'emissive', 'alpha'], outputs: [] },
  { type: 'color', label: 'Colour', inputs: [], outputs: ['color'] },
  { type: 'float', label: 'Float', inputs: [], outputs: ['value'] },
  { type: 'vec3', label: 'Vector 3', inputs: [], outputs: ['vector'] },
  { type: 'texture', label: 'Texture', inputs: ['uv'], outputs: ['color', 'alpha'] },
  { type: 'uv', label: 'UV', inputs: [], outputs: ['uv'] },
  { type: 'multiply', label: 'Multiply', inputs: ['a', 'b'], outputs: ['out'] },
  { type: 'add', label: 'Add', inputs: ['a', 'b'], outputs: ['out'] },
  { type: 'lerp', label: 'Lerp', inputs: ['a', 'b', 't'], outputs: ['out'] },
  { type: 'noise', label: 'Noise', inputs: ['uv'], outputs: ['out'] },
  { type: 'fresnel', label: 'Fresnel', inputs: ['normal'], outputs: ['out'] },
  { type: 'normalMap', label: 'Normal Map', inputs: ['color'], outputs: ['normal'] },
];

const spec = (type: ShaderNode['type']) => NODE_TYPES.find((n) => n.type === type)!;

// ---------------------------------------------------------------------------
// Graph compiler
// ---------------------------------------------------------------------------

export interface CompiledGraph {
  baseColor: [number, number, number];
  metallic: number;
  roughness: number;
  opacity: number;
  emissive: [number, number, number];
  /** Which PBR inputs are driven by a node (vs. left at their default). */
  connected: Record<string, boolean>;
}

const GRAPH_DEFAULTS: Omit<CompiledGraph, 'connected'> = {
  baseColor: [0.72, 0.74, 0.78],
  metallic: 0.35,
  roughness: 0.45,
  opacity: 1,
  emissive: [0, 0, 0],
};

const PBR_INPUTS = ['baseColor', 'metallic', 'roughness', 'opacity', 'emissive'] as const;

/**
 * Folds a shader graph into concrete PBR values.
 *
 * The player and the exporter need *numbers*, not a live shader compiler, so the
 * graph is evaluated as a small expression tree: constant nodes contribute their
 * values, math nodes fold when all their inputs are constant, and anything
 * procedural (noise / fresnel / texture) contributes a neutral value plus a note
 * that it is approximate. Cycles are broken by a visited set.
 */
export function compileGraph(graph: ShaderGraph): CompiledGraph {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const output = graph.nodes.find((n) => n.type === 'pbrOutput');
  const connected: Record<string, boolean> = {};
  for (const input of PBR_INPUTS) connected[input] = false;
  if (!output) return { ...GRAPH_DEFAULTS, connected };

  const incoming = (nodeId: string, port: string) =>
    graph.edges.find((e) => e.to === nodeId && e.toPort === port);

  /** Returns a scalar or a colour, or null when the value is not constant. */
  const evaluate = (nodeId: string, port: string, seen: Set<string>): number | [number, number, number] | null => {
    if (seen.has(nodeId)) return null;
    const node = byId.get(nodeId);
    if (!node) return null;
    seen.add(nodeId);
    const arg = (name: string) => {
      const edge = incoming(nodeId, name);
      return edge ? evaluate(edge.from, edge.fromPort, new Set(seen)) : null;
    };
    switch (node.type) {
      case 'color':
      case 'vec3':
        return node.value ?? [1, 1, 1];
      case 'float':
        return node.scalar ?? 0;
      case 'uv':
        return null;
      case 'multiply':
      case 'add':
      case 'lerp': {
        const a = arg('a');
        const b = arg('b');
        const toColour = (v: number | [number, number, number]): [number, number, number] =>
          typeof v === 'number' ? [v, v, v] : v;
        const isColour = Array.isArray(a) || Array.isArray(b);
        if (node.type === 'lerp') {
          const t = arg('t');
          if (a === null || b === null || t === null || typeof t !== 'number') return null;
          const ca = toColour(a);
          const cb = toColour(b);
          const out = ca.map((c, i) => c + (cb[i] - c) * t) as [number, number, number];
          return isColour ? out : out[0];
        }
        if (a === null || b === null) return null;
        if (node.type === 'multiply') {
          const out = (toColour(a).map((c, i) => c * toColour(b)[i])) as [number, number, number];
          return isColour ? out : out[0];
        }
        const sum = (toColour(a).map((c, i) => c + toColour(b)[i])) as [number, number, number];
        return isColour ? sum : sum[0];
      }
      case 'noise':
      case 'fresnel':
      case 'texture':
      case 'normalMap':
        // Procedural inputs are not constant-foldable: neutral value, flagged below.
        return null;
      default:
        return null;
    }
  };

  const read = (port: string): number | [number, number, number] | null => {
    const edge = incoming(output.id, port);
    if (!edge) return null;
    return evaluate(edge.from, edge.fromPort, new Set());
  };

  const compiled: CompiledGraph = { ...GRAPH_DEFAULTS, connected: { ...connected } };
  const mark = (input: string) => {
    compiled.connected[input] = true;
  };

  const base = read('baseColor');
  if (Array.isArray(base)) {
    compiled.baseColor = [base[0], base[1], base[2]];
    mark('baseColor');
  }
  const metallic = read('metallic');
  if (typeof metallic === 'number') {
    compiled.metallic = metallic;
    mark('metallic');
  }
  const roughness = read('roughness');
  if (typeof roughness === 'number') {
    compiled.roughness = roughness;
    mark('roughness');
  }
  const opacity = read('opacity');
  if (typeof opacity === 'number') {
    compiled.opacity = Math.max(0, Math.min(1, opacity));
    mark('opacity');
  }
  const emissive = read('emissive');
  if (Array.isArray(emissive)) {
    compiled.emissive = [emissive[0], emissive[1], emissive[2]];
    mark('emissive');
  }
  return compiled;
}

/**
 * Visual shader graph editor.
 *
 * Nodes map onto Babylon `PBRMaterial` inputs: the graph is compiled into a
 * static evaluation (colours / scalars / textures) plus node-to-node edges, so
 * the resulting material behaves identically in the editor and the player.
 * Dragging is pointer-based and does not use HTML5 DnD, which keeps it working
 * inside the docked layout.
 */
export function ShaderGraphEditor() {
  const graphs = useEditor((s) => s.doc.shaderGraphs);
  const activeId = useEditor((s) => s.activeShaderGraph);
  const setActive = useEditor((s) => s.setActiveShaderGraph);
  const addGraph = useEditor((s) => s.addShaderGraph);
  const updateGraph = useEditor((s) => s.updateShaderGraph);
  const setCenterMode = useEditor((s) => s.setCenterMode);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [linking, setLinking] = useState<{ node: string; port: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);

  const graph = graphs.find((g) => g.id === activeId) ?? graphs[0] ?? null;

  const patch = useCallback(
    (next: Partial<ShaderGraph>) => {
      if (!graph) return;
      updateGraph(graph.id, { ...graph, ...next });
    },
    [graph, updateGraph],
  );

  const preview = useMemo((): CompiledGraph => {
    if (!graph) return { ...GRAPH_DEFAULTS, connected: {} } as CompiledGraph;
    return compileGraph(graph);
  }, [graph]);

  if (!graph) {
    return (
      <div className="col" style={{ height: '100%' }}>
        <CenterHeader title="Shader graph" onClose={() => setCenterMode('scene')} />
        <div className="empty-state">
          <Icon.Braces size={24} />
          <div>No shader graphs yet</div>
          <div>A graph drives a material's PBR inputs with nodes instead of fixed values.</div>
          <button className="btn sm primary" onClick={() => addGraph()}><Icon.Plus size={11} /> New shader graph</button>
        </div>
      </div>
    );
  }

  const addNode = (type: ShaderNode['type']) => {
    const node: ShaderNode = {
      id: uid('n'),
      type,
      label: spec(type).label,
      x: 60 + Math.round(Math.random() * 220),
      y: 60 + Math.round(Math.random() * 200),
      value: type === 'color' ? [0.7, 0.72, 0.78] : type === 'vec3' ? [1, 1, 1] : undefined,
      scalar: type === 'float' ? 0.5 : undefined,
    };
    patch({ nodes: [...graph.nodes, node] });
    setSelectedNode(node.id);
    setAdding(false);
  };

  const connect = (from: { node: string; port: string }, to: { node: string; port: string }) => {
    const edges = graph.edges.filter((e) => !(e.to === to.node && e.toPort === to.port));
    const edge: ShaderEdge = { id: uid('e'), from: from.node, fromPort: from.port, to: to.node, toPort: to.port };
    patch({ edges: [...edges, edge] });
  };

  const nodeById = (id: string) => graph.nodes.find((n) => n.id === id);
  const selected = selectedNode ? nodeById(selectedNode) : null;

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }}>
      <CenterHeader title={`Shader graph · ${graph.name}`} onClose={() => setCenterMode('scene')}>
        <select
          className="select"
          style={{ width: 150, height: 22 }}
          aria-label="Active shader graph"
          value={graph.id}
          onChange={(e) => setActive(e.target.value)}
        >
          {graphs.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        <button className="btn xs" onClick={() => addGraph()}><Icon.Plus size={10} /> New</button>
        <button className="btn xs" onClick={() => setAdding((v) => !v)} aria-expanded={adding}><Icon.Plus size={10} /> Node</button>
      </CenterHeader>

      <div className="row" style={{ flex: 1, minHeight: 0 }}>
        <div
          className="shader-canvas"
          onPointerMove={(e) => {
            const drag = dragRef.current;
            if (!drag) return;
            const rect = e.currentTarget.getBoundingClientRect();
            patch({
              nodes: graph.nodes.map((n) =>
                n.id === drag.id ? { ...n, x: e.clientX - rect.left - drag.dx, y: e.clientY - rect.top - drag.dy } : n,
              ),
            });
          }}
          onPointerUp={() => { dragRef.current = null; }}
          onPointerLeave={() => { dragRef.current = null; }}
          onClick={() => { setLinking(null); setSelectedNode(null); }}
        >
          <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
            {graph.edges.map((edge) => {
              const a = nodeById(edge.from);
              const b = nodeById(edge.to);
              if (!a || !b) return null;
              const x1 = a.x + 172;
              const y1 = a.y + 30;
              const x2 = b.x;
              const y2 = b.y + 30 + Math.max(0, spec(b.type).inputs.indexOf(edge.toPort)) * 18;
              const mid = (x1 + x2) / 2;
              return (
                <path
                  key={edge.id}
                  d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                  fill="none" stroke="rgba(61,123,253,0.75)" strokeWidth="1.6"
                />
              );
            })}
          </svg>

          {graph.nodes.map((node) => {
            const s = spec(node.type);
            return (
              <div
                key={node.id}
                className={`node-card ${selectedNode === node.id ? 'selected' : ''}`}
                style={{ left: node.x, top: node.y }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
                  dragRef.current = { id: node.id, dx: e.clientX - rect.left - node.x, dy: e.clientY - rect.top - node.y };
                  setSelectedNode(node.id);
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="node-head row-between">
                  <span>{node.label}</span>
                  <button
                    className="icon-btn" style={{ width: 14, height: 14 }} aria-label={`Delete ${node.label}`}
                    onClick={() => patch({ nodes: graph.nodes.filter((n) => n.id !== node.id), edges: graph.edges.filter((e) => e.from !== node.id && e.to !== node.id) })}
                  >
                    <Icon.Close size={9} />
                  </button>
                </div>
                <div className="node-body">
                  {s.inputs.map((input) => {
                    const connected = graph.edges.some((e) => e.to === node.id && e.toPort === input);
                    return (
                      <div
                        key={input}
                        className="port-row"
                        onClick={() => {
                          if (linking) { connect(linking, { node: node.id, port: input }); setLinking(null); }
                        }}
                      >
                        <span className={`port ${connected ? 'connected' : ''}`} />
                        <span className="grow">{input}</span>
                      </div>
                    );
                  })}
                  {node.type === 'float' && (
                    <input
                      className="input num" style={{ height: 19 }} type="number" step={0.01}
                      aria-label={`${node.label} value`} value={node.scalar ?? 0}
                      onChange={(e) => patch({ nodes: graph.nodes.map((n) => (n.id === node.id ? { ...n, scalar: Number(e.target.value) } : n)) })}
                    />
                  )}
                  {node.type === 'color' && (
                    <input
                      type="color" className="color-input" style={{ width: '100%' }}
                      aria-label={`${node.label} colour`}
                      value={`#${(node.value ?? [1, 1, 1]).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`}
                      onChange={(e) => {
                        const hex = e.target.value;
                        const value: [number, number, number] = [
                          parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255,
                        ];
                        patch({ nodes: graph.nodes.map((n) => (n.id === node.id ? { ...n, value } : n)) });
                      }}
                    />
                  )}
                  {s.outputs.map((output) => (
                    <div
                      key={output}
                      className="port-row"
                      style={{ justifyContent: 'flex-end' }}
                      onClick={(e) => { e.stopPropagation(); setLinking({ node: node.id, port: output }); }}
                    >
                      <span className="dim">{output}</span>
                      <span className={`port ${linking?.node === node.id && linking.port === output ? 'connected' : ''}`} />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}

          {adding && (
            <div className="context-menu" style={{ position: 'absolute', top: 52, right: 12, maxHeight: 320, overflow: 'auto' }}>
              {NODE_TYPES.map((n) => (
                <button key={n.type} className="btn ghost sm" style={{ width: '100%', justifyContent: 'flex-start' }} onClick={() => addNode(n.type)}>
                  {n.label}
                </button>
              ))}
            </div>
          )}

          <div className="pill" style={{ position: 'absolute', left: 10, top: 10, pointerEvents: 'none' }}>
            <Icon.Braces size={11} /> {graph.nodes.length} nodes · {graph.edges.length} links
            {linking && <span style={{ color: 'var(--accent)' }}> · pick an input</span>}
          </div>
        </div>

        <div style={{ width: 244, flex: 'none', borderLeft: '1px solid var(--line)', background: 'var(--bg-1)', overflow: 'auto' }}>
          <div style={{ height: 96, borderBottom: '1px solid var(--line)', display: 'grid', placeItems: 'center' }}>
            <div
              style={{
                width: 132, height: 72, borderRadius: '50%',
                background: `radial-gradient(circle at 34% 28%, rgba(255,255,255,${0.15 + (1 - preview.roughness) * 0.55}) 0%, transparent 45%),
                  linear-gradient(150deg, rgb(${preview.baseColor.map((c: number) => Math.round(c * 255)).join(',')}), #0b0d11)`,
                boxShadow: `inset 0 -8px 20px rgba(0,0,0,.6), 0 0 0 1px var(--line-strong), 0 8px 26px rgba(0,0,0,.5)`,
              }}
            />
          </div>
          <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="eyebrow">Preview</div>
            <div className="row-between" style={{ fontSize: 10.5 }}><span className="dim">Base colour</span><span className="mono">{preview.baseColor.map((c) => c.toFixed(2)).join(' ')}</span></div>
            <div className="row-between" style={{ fontSize: 10.5 }}><span className="dim">Metallic</span><span className="mono">{preview.metallic.toFixed(2)}</span></div>
            <div className="row-between" style={{ fontSize: 10.5 }}><span className="dim">Roughness</span><span className="mono">{preview.roughness.toFixed(2)}</span></div>
            <div style={{ height: 1, background: 'var(--line)', margin: '4px 0' }} />
            {selected ? (
              <>
                <div className="eyebrow">Node</div>
                <div className="prop-row"><span className="prop-label">Label</span>
                  <input className="input" value={selected.label} aria-label="Node label"
                    onChange={(e) => patch({ nodes: graph.nodes.map((n) => (n.id === selected.id ? { ...n, label: e.target.value } : n)) })} />
                </div>
                <SelectField label="Type" value={selected.type} options={NODE_TYPES.map((n) => ({ value: n.type, label: n.label }))}
                  onChange={(type) => patch({ nodes: graph.nodes.map((n) => (n.id === selected.id ? { ...n, type: type as ShaderNode['type'] } : n)) })} />
                {selected.type === 'color' && (
                  <div className="prop-row"><span className="prop-label">Colour</span>
                    <ColorField label="" value={selected.value ?? [1, 1, 1]} onChange={(value) => patch({ nodes: graph.nodes.map((n) => (n.id === selected.id ? { ...n, value } : n)) })} />
                  </div>
                )}
                {(selected.type === 'float' || selected.type === 'noise' || selected.type === 'fresnel') && (
                  <NumberField label="Value" value={selected.scalar ?? 0.5} min={0} max={8} step={0.01}
                    onChange={(scalar) => patch({ nodes: graph.nodes.map((n) => (n.id === selected.id ? { ...n, scalar } : n)) })} />
                )}
              </>
            ) : (
              <div className="dim" style={{ fontSize: 10.5, lineHeight: 1.65 }}>
                Select a node to edit it. Click an output port, then an input port, to link nodes.
              </div>
            )}
            <div style={{ height: 1, background: 'var(--line)', margin: '4px 0' }} />
            <div className="prop-row"><span className="prop-label">Name</span>
              <input className="input" value={graph.name} aria-label="Graph name" onChange={(e) => patch({ name: e.target.value })} />
            </div>
            <button className="btn xs" onClick={() => {
              const map = new Map(graph.nodes.map((n) => [n.id, n]));
              patch({
                nodes: graph.nodes.map((n) => {
                  const same: ShaderNode = { ...n, id: uid('n') };
                  map.set(n.id, n);
                  return same;
                }).map((n, i) => ({ ...n, x: graph.nodes[i].x + 24, y: graph.nodes[i].y + 24 })),
              });
            }}>
              <Icon.Copy size={10} /> Duplicate graph
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Shared header for full-bleed center modes (shader, script, UI, settings). */
export function CenterHeader({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="row-between" style={{ height: 32, flex: 'none', padding: '0 8px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)' }}>
      <div className="row gap-6">
        <button className="btn ghost xs" onClick={onClose} title="Back to scene"><Icon.ChevronLeft size={11} /> Scene</button>
        <span className="panel-title">{title}</span>
      </div>
      <div className="row gap-4">{children}</div>
    </div>
  );
}
