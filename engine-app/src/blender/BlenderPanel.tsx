import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as bridge from './bridgeClient';
import { useEditor } from '../state/editorStore';
import { BLENDER_COMMANDS, blenderCommand } from '../shared/blenderProtocol.mjs';
import type { BlenderCommandSpec } from '../shared/blenderProtocol.mjs';
import { Icon } from '../components/Icons';

/**
 * Studio ⇄ Blender.
 *
 * Every control in here is bound to a real bridge call; there is no optimistic
 * state. If the bridge is down the panel says so and the buttons say why they did
 * nothing. Status comes from polling `/status` *and* the live event stream, so a
 * Blender that quits is noticed without the user reloading.
 *
 * The security model is visible in the UI on purpose:
 *   · connecting needs a pairing code that only the user's own Blender can show
 *   · destructive commands raise an approval card the user must click
 *   · the audit trail is right there, not hidden in a log file
 */

type Phase = 'idle' | 'probing' | 'bridge-up' | 'paired' | 'error';

interface LogLine {
  at: number;
  kind: 'info' | 'ok' | 'warn' | 'error';
  text: string;
}

interface RemoteObject {
  name: string;
  type: string;
  location: number[];
  dimensions: number[];
  triangles?: number;
  materials?: { name: string; values?: { roughness?: number | null; preset?: string | null } }[];
}

interface SceneReport {
  scene: string;
  file: string | null;
  objects: RemoteObject[];
  counts: Record<string, number>;
  selected: string[];
  blender: string;
}

const GROUPS: Record<string, string> = {
  system: 'System',
  scene: 'Scene',
  object: 'Objects',
  material: 'Materials',
  modifier: 'Modifiers',
  uv: 'UV',
  asset: 'Assets',
  rig: 'Rigging',
  anim: 'Animation',
  render: 'Render',
  project: 'Project',
};

export function BlenderPanel() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [endpoint, setEndpoint] = useState<bridge.BridgeEndpoint | null>(null);
  const [status, setStatus] = useState<bridge.BridgeStatus | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [pairError, setPairError] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [report, setReport] = useState<SceneReport | null>(null);
  const [assets, setAssets] = useState<bridge.BridgeAsset[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ command: string; note?: string | null } | null>(null);
  const [approvals, setApprovals] = useState<{ id: string; command: string; reason?: string | null }[]>([]);
  const [audit, setAudit] = useState<Record<string, unknown>[]>([]);
  const [group, setGroup] = useState<string>('scene');
  const [selected, setSelected] = useState<string[]>([]);

  const mounted = useRef(true);
  // The input is uncontrolled from React's point of view in a "paste then click
  // immediately" sequence: the ref always holds what is in the box right now.
  const codeRef = useRef('');
  const docName = useEditor((s) => s.doc.name);
  const projectId = useEditor((s) => s.doc.id);

  const say = useCallback((kind: LogLine['kind'], text: string) => {
    setLog((prev) => [{ at: Date.now(), kind, text }, ...prev].slice(0, 120));
  }, []);

  // ---------------------------------------------------------------------
  // bridge discovery + live status
  // ---------------------------------------------------------------------

  const refresh = useCallback(
    async (announce = false) => {
      const found = await bridge.probeBridge();
      if (!mounted.current) return;
      if (!found) {
        setPhase('idle');
        setStatus(null);
        if (announce) say('error', 'No bridge answered on /api/bridge or 127.0.0.1:8787. Start it with `npm run bridge`.');
        return;
      }
      setEndpoint(found.endpoint);
      setStatus(found.status);
      // A session is only usable if the bridge recognises it (they expire). Asking
      // the bridge beats trusting localStorage: a stale token would otherwise put
      // the panel in "paired" and fail every command afterwards.
      const paired = Boolean(found.status.sessions > 0 && bridge.readToken(found.endpoint.key));
      setPhase(paired ? 'paired' : 'bridge-up');
      if (announce) {
        say('ok', `Bridge ${found.status.bridge.version} at ${found.endpoint.base} · Blender ${found.status.blender.connected ? (found.status.blender as { version?: string }).version : 'not connected'}`);
      }
    },
    [say],
  );

  useEffect(() => {
    mounted.current = true;
    // Before the first answer arrives, say we are looking — not that the bridge is
    // missing. The chip is a claim; it should only claim what has been observed.
    const probing = window.setTimeout(() => {
      if (mounted.current) setPhase((prev) => (prev === 'idle' ? 'probing' : prev));
    }, 600);
    void refresh(true);
    const poll = window.setInterval(() => void refresh(false), 5000);
    return () => {
      mounted.current = false;
      window.clearTimeout(probing);
      window.clearInterval(poll);
    };
  }, [refresh]);

  // Live events: status flips, progress lines, approval requests.
  useEffect(() => {
    if (!endpoint || phase !== 'paired') return;
    return bridge.subscribe(endpoint, (event) => {
      if (event.type === 'blender-status') {
        void refresh(false);
        say(event.connected ? 'ok' : 'warn', event.connected ? 'Blender connected.' : `Blender disconnected (${String(event.reason ?? 'unknown')}).`);
      } else if (event.type === 'progress') {
        setProgress({ command: String(event.command ?? ''), note: event.note as string | null });
      } else if (event.type === 'approval-requested') {
        setApprovals((prev) => [{ id: String(event.id), command: String(event.command), reason: event.reason as string | null }, ...prev]);
      } else if (event.type === 'paired') {
        void refresh(false);
      }
    });
  }, [endpoint, phase, refresh, say]);

  // ---------------------------------------------------------------------
  // pairing
  // ---------------------------------------------------------------------

  const connect = useCallback(async () => {
    setBusy('pairing');
    setPairError(null);
    try {
      const code = (codeRef.current || pairCode).trim();
      if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(code)) {
        throw new Error('Enter the 8-character pairing code shown in Blender (Add-on ▸ Get Pairing Code).');
      }
      // The code must come from the user's own Blender panel. A Studio URL alone
      // is explicitly not enough — that is the whole point of this step.
      //
      // Resolve the endpoint *now* rather than trusting state: someone can paste a
      // code and hit Pair before the first probe has landed, and silently doing
      // nothing there is the kind of fake button this project forbids.
      const target = endpoint ?? (await bridge.probeBridge())?.endpoint ?? null;
      if (!target) throw new Error('No NEXO Local Bridge is running. Start it with `npm run bridge`, then try again.');
      setEndpoint(target);
      const result = await bridge.pair(target, code.toUpperCase(), projectId ?? null);
      setPhase('paired');
      setPairCode('');
      say('ok', `Paired with Blender · session valid for ${Math.round((result.expiresAt - Date.now()) / 3600000)}h`);
      await refresh(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPairError(message);
      say('error', message);
    } finally {
      setBusy(null);
    }
  }, [endpoint, pairCode, projectId, refresh, say]);

  const askBlenderForCode = useCallback(async () => {
    try {
      // Same rule as Pair: never no-op because a probe hasn't landed yet.
      const target = endpoint ?? (await bridge.probeBridge())?.endpoint ?? null;
      if (!target) throw new Error('No NEXO Local Bridge is running. Start it with `npm run bridge`.');
      setEndpoint(target);
      const issued = await bridge.requestPairingCode(target);
      codeRef.current = issued.code;
      setPairCode(issued.code);
      say('info', `Pairing code ${issued.code} issued (valid 90 s). It is also shown in Blender.`);
    } catch (err) {
      say('error', err instanceof Error ? err.message : String(err));
    }
  }, [endpoint, refresh, say]);

  // ---------------------------------------------------------------------
  // commands
  // ---------------------------------------------------------------------

  const run = useCallback(
    async (command: string, args: Record<string, unknown> = {}, approvalId?: string) => {
      if (!endpoint) return;
      setBusy(command);
      setProgress({ command });
      const started = Date.now();
      try {
        const { status: httpStatus, body } = await bridge.call(endpoint, command, args, { approvalId });
        if (httpStatus === 428) {
          setApprovals((prev) => [
            { id: String(body.approvalId), command, reason: `${command} is destructive — approve it to continue.` },
            ...prev,
          ]);
          say('warn', `${command}: needs your approval before it can run.`);
          return;
        }
        if (!body.ok) {
          say('error', `${command} failed: ${body.error ?? `HTTP ${httpStatus}`}`);
          return;
        }
        const ms = body.durationMs ?? Date.now() - started;
        const summary = body.result ? summarize(command, body.result) : '';
        say('ok', `${command} · ${ms} ms${summary ? ` · ${summary}` : ''}`);
        if (command === 'scene.inspect' && body.result) {
          setReport(body.result as unknown as SceneReport);
          setSelected(((body.result as unknown as SceneReport).selected ?? []).slice());
        }
        if (body.asset && body.asset.kind === 'renders') {
          setPreview(bridge.assetUrl(endpoint, body.asset));
        }
        if (command === 'render.preview' && body.asset) setPreview(bridge.assetUrl(endpoint, body.asset));
        if (command.startsWith('asset.') || command === 'render.preview') {
          setAssets(await bridge.listAssets(endpoint, 30));
        }
      } catch (err) {
        say('error', `${command}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setBusy(null);
        setProgress(null);
      }
    },
    [endpoint, say],
  );

  const decide = useCallback(
    async (id: string, approve: boolean) => {
      if (!endpoint) return;
      const result = await bridge.decideApproval(endpoint, id, approve);
      setApprovals((prev) => prev.filter((a) => a.id !== id));
      if (!result.ok) {
        say('error', result.error ?? 'Approval decision failed.');
        return;
      }
      if (approve) {
        const entry = approvals.find((a) => a.id === id);
        say('info', `Approved ${entry?.command ?? 'action'} — re-running it now.`);
        if (entry) {
          const spec = blenderCommand(entry.command);
          // Re-run with the *same* arguments the bridge approved. The bridge
          // recomputes the args hash, so this only succeeds for the exact request.
          const lastArgs = (approvalArgs.current[id] ?? {}) as Record<string, unknown>;
          void spec;
          await run(entry.command, lastArgs, id);
        }
      } else {
        say('warn', 'Approval denied. Blender was not touched.');
      }
    },
    [approvals, endpoint, run, say],
  );

  // Remember the args a pending approval refers to (the bridge hash-binds them).
  const approvalArgs = useRef<Record<string, Record<string, unknown>>>({});

  const inspectScene = useCallback(() => run('scene.inspect', { includeMaterials: true, includeMeshes: true }), [run]);

  const exportGlb = useCallback(async () => {
    if (!endpoint) {
      say('warn', 'Not connected to the bridge yet.');
      return;
    }
    const fileName = `${(docName || 'nexo').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Date.now().toString(36)}.glb`;
    const args = { fileName, selection: selected.length > 0, applyModifiers: true };
    approvalArgs.current[fileName] = args;
    await run('asset.export', args);
  }, [docName, run, selected.length]);

  const importIntoNexo = useCallback(
    async (asset: bridge.BridgeAsset) => {
      if (!endpoint) {
        say('warn', 'Not connected to the bridge — cannot import.');
        return;
      }
      const store = useEditor.getState();
      const url = bridge.assetUrl(endpoint, asset);
      // Real import: the entity points at the bridge URL and loads through the
      // engine's GLTF path exactly like a dropped file.
      const id = store.insertModelAt({
        modelUrl: url,
        modelName: asset.fileName,
        name: asset.fileName.replace(/\.glb$/i, '').replace(/[-_]+/g, ' '),
        position: [0, 0, 0],
      });
      store.log('info', 'blender', `Imported ${asset.fileName} (${Math.round(asset.size / 1024)} KB) from Blender as ${id}`);
      store.setToast(`${asset.fileName} imported from Blender`, 'success');
      say('ok', `Imported ${asset.fileName} into the scene`);
    },
    [endpoint, say],
  );

  // ---------------------------------------------------------------------
  // derived view state
  // ---------------------------------------------------------------------

  const blenderUp = Boolean(status?.blender && (status.blender as { connected: boolean }).connected);
  const caps = useMemo(
    () => ((status?.blender as { capabilities?: Record<string, unknown> } | undefined)?.capabilities ?? {}) as Record<string, unknown>,
    [status],
  );
  const groupCommands = useMemo(
    () => (BLENDER_COMMANDS as BlenderCommandSpec[]).filter((c) => c.group === group),
    [group],
  );
  const [formValues, setFormValues] = useState<Record<string, string>>({});

  const runFromForm = useCallback(
    async (spec: BlenderCommandSpec) => {
      const args: Record<string, unknown> = {};
      for (const arg of spec.args) {
        const raw = formValues[`${spec.name}.${arg.name}`];
        if (raw === undefined || raw === '') continue;
        if (arg.type === 'array') {
          const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
          args[arg.name] = arg.items === 'number' ? parts.map(Number) : parts;
        } else if (arg.type === 'number' || arg.type === 'integer') args[arg.name] = Number(raw);
        else if (arg.type === 'boolean') args[arg.name] = raw === 'true';
        else args[arg.name] = raw;
      }
      await run(spec.name, args);
    },
    [formValues, run],
  );

  useEffect(() => {
    if (phase === 'paired' && endpoint) {
      // `endpoint` is set by the probe *before* the token is in place during the
      // pairing flow (we setEndpoint, then await pair), so read the token at call
      // time, not from whatever this effect captured.
      const key = endpoint.key;
      void bridge
        .listAssets(endpoint, 30)
        .then(setAssets)
        .catch(() => say('warn', `Could not list assets (${key}).`));
      void bridge
        .history(endpoint, 30)
        .then(setAudit)
        .catch(() => say('warn', 'Could not read the audit trail.'));
    }
  }, [phase, endpoint, say]);

  const phaseText: Record<Phase, string> = {
    idle: 'Bridge not running',
    probing: 'Looking for the bridge…',
    'bridge-up': 'Bridge up · Blender not paired',
    paired: blenderUp ? 'Live · paired with Blender' : 'Paired · waiting for Blender',
    error: 'Connection error',
  };

  return (
    <div className="col" style={{ height: '100%', minHeight: 0 }} data-testid="blender-panel">
      {/* toolbar */}
      <div
        className="row gap-6"
        style={{ height: 32, flex: 'none', padding: '0 8px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)' }}
      >
        <span className={`chip ${blenderUp ? 'ok' : phase === 'idle' ? 'warn' : 'warn'}`} data-testid="blender-status">
          {phaseText[phase]}
        </span>
        {status && (
          <span className="dim mono" style={{ fontSize: 9.5 }} data-testid="blender-version">
            {blenderUp
              ? `Blender ${(status.blender as { version?: string }).version ?? '?'} · add-on ${(status.blender as { addonVersion?: string }).addonVersion ?? '?'}`
              : `bridge ${status.bridge.version} · ${status.dataDir}`}
          </span>
        )}
        <div className="grow" />
        {phase !== 'paired' ? (
          <>
            <input
              className="input mono"
              style={{ width: 130, height: 20, fontSize: 10 }}
              placeholder="ABCD-2345"
              aria-label="Blender pairing code"
              data-testid="blender-pair-code"
              value={pairCode}
              onChange={(e) => {
                codeRef.current = e.target.value;
                setPairCode(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void connect();
              }}
            />
            <button className="btn xs" onClick={() => void askBlenderForCode()} data-testid="blender-ask-code" title="Ask the bridge for a code (same code Blender shows)">
              <Icon.Key size={10} /> Code
            </button>
            <button className="btn xs primary" onClick={() => void connect()} disabled={busy === 'pairing'} data-testid="blender-connect">
              <Icon.Link size={10} /> {busy === 'pairing' ? 'Pairing…' : 'Pair'}
            </button>
          </>
        ) : (
          <button className="btn xs" onClick={inspectScene} disabled={!blenderUp || busy === 'scene.inspect'} data-testid="blender-inspect">
            <Icon.Eye size={10} /> Inspect scene
          </button>
        )}
      </div>

      {pairError && (
        <div className="row gap-6" style={{ padding: '5px 10px', background: 'var(--bg-2)', borderBottom: '1px solid var(--line)' }}>
          <span className="mono" style={{ fontSize: 10, color: 'var(--danger, #ff6b6b)' }} data-testid="blender-pair-error">
            {pairError}
          </span>
        </div>
      )}

      {/* body */}
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) minmax(320px, 1.4fr) minmax(240px, 1fr)', gap: 1, background: 'var(--line)' }}>
        {/* left: live scene */}
        <div className="col" style={{ minHeight: 0, background: 'var(--bg-0)', overflow: 'auto' }}>
          <div className="row-between" style={{ padding: '6px 10px', borderBottom: '1px solid var(--line)' }}>
            <span className="eyebrow" style={{ margin: 0 }}>Blender scene</span>
            {report && <span className="dim mono" style={{ fontSize: 9 }}>{report.blender}</span>}
          </div>
          {!report && (
            <p className="muted" style={{ padding: 12, fontSize: 11, lineHeight: 1.7, margin: 0 }} data-testid="blender-empty">
              {blenderUp
                ? 'Paired. Press “Inspect scene” to read the real Blender scene — object names, dimensions, materials and triangles.'
                : 'Start the bridge (`npm run bridge`), install the add-on in Blender, then press “Get Pairing Code” in Blender and paste it above.'}
            </p>
          )}
          {report && (
            <div style={{ padding: '6px 8px' }}>
              <div className="dim mono" style={{ fontSize: 9.5, marginBottom: 6 }}>
                {report.scene} · {report.counts.objects} objects · {report.counts.triangles} tris · {report.counts.materials} mats
                {report.file ? ` · ${report.file.split('/').pop()}` : ''}
              </div>
              {report.objects.map((obj) => {
                const isSel = selected.includes(obj.name);
                return (
                  // One click target owns the toggle. A <label>-wrapped checkbox
                  // gets its activation re-dispatched (double toggle), which made
                  // selection silently flip back in some engines.
                  <div
                    key={obj.name}
                    role="checkbox"
                    aria-checked={isSel}
                    aria-label={`Select ${obj.name} in Blender`}
                    tabIndex={0}
                    onClick={() => setSelected((prev) => (isSel ? prev.filter((n) => n !== obj.name) : [...prev, obj.name]))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelected((prev) => (isSel ? prev.filter((n) => n !== obj.name) : [...prev, obj.name]));
                      }
                    }}
                    data-testid={`blender-obj-${obj.name}`}
                    style={{
                      display: 'flex', gap: 6, alignItems: 'center', padding: '3px 4px', borderRadius: 4,
                      background: isSel ? 'var(--bg-2)' : 'transparent', cursor: 'pointer', fontSize: 10.5,
                    }}
                  >
                    <span aria-hidden style={{ width: 10, textAlign: 'center', opacity: isSel ? 1 : 0.35 }}>
                      {isSel ? '☑' : '☐'}
                    </span>
                    <span className="mono truncate" style={{ flex: 1 }}>{obj.name}</span>
                    <span className="dim mono" style={{ fontSize: 9 }}>{obj.type === 'MESH' ? `${obj.triangles ?? 0}t` : obj.type.slice(0, 4)}</span>
                  </div>
                );
              })}
              {selected.length > 0 && (
                <div className="row gap-4" style={{ marginTop: 6 }}>
                  <button className="btn xs" onClick={() => void run('object.select', { names: selected, exclusive: true })} disabled={!blenderUp}>
                    Select in Blender
                  </button>
                  <button className="btn xs" onClick={() => void exportGlb()} disabled={!blenderUp} data-testid="blender-export">
                    <Icon.Export size={10} /> Export GLB
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* middle: command console */}
        <div className="col" style={{ minHeight: 0, background: 'var(--bg-0)' }}>
          <div className="row gap-2" style={{ padding: '4px 6px', borderBottom: '1px solid var(--line)', flexWrap: 'wrap' }}>
            {Object.keys(GROUPS).map((key) => (
              <button
                key={key}
                className={`tab ${group === key ? 'active' : ''}`}
                style={{ height: 18, fontSize: 9.5 }}
                onClick={() => setGroup(key)}
                aria-pressed={group === key}
              >
                {GROUPS[key]}
              </button>
            ))}
          </div>
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '6px 8px' }}>
            {groupCommands.map((spec) => (
              <details key={spec.name} style={{ borderBottom: '1px solid var(--line)', paddingBottom: 4, marginBottom: 4 }}>
                <summary style={{ cursor: 'pointer', fontSize: 10.5, padding: '2px 0' }}>
                  <span className="mono">{spec.name}</span>
                  {spec.destructive && <span className="chip warn" style={{ marginLeft: 6, fontSize: 8 }}>destructive</span>}
                </summary>
                <p className="muted" style={{ fontSize: 9.5, margin: '2px 0 4px', lineHeight: 1.5 }}>{spec.summary}</p>
                <div style={{ display: 'grid', gap: 3 }}>
                  {spec.args.map((arg) => (
                    <label key={arg.name} style={{ display: 'grid', gridTemplateColumns: '90px 1fr', gap: 4, alignItems: 'center' }}>
                      <span className="mono" style={{ fontSize: 9, color: 'var(--text-2)' }}>
                        {arg.name}{arg.required ? '*' : ''}
                      </span>
                      <input
                        className="input mono"
                        style={{ height: 18, fontSize: 9.5 }}
                        placeholder={arg.enum ? arg.enum.join('|') : arg.type}
                        aria-label={`${spec.name} ${arg.name}`}
                        data-testid={`arg-${spec.name}-${arg.name}`}
                        value={formValues[`${spec.name}.${arg.name}`] ?? ''}
                        onChange={(e) => setFormValues((prev) => ({ ...prev, [`${spec.name}.${arg.name}`]: e.target.value }))}
                      />
                    </label>
                  ))}
                  <button
                    className="btn xs"
                    style={{ justifySelf: 'start', marginTop: 2 }}
                    disabled={!blenderUp || busy === spec.name}
                    onClick={() => void runFromForm(spec)}
                    data-testid={`run-${spec.name}`}
                    title={blenderUp ? undefined : 'Blender is not connected'}
                  >
                    {busy === spec.name ? 'Running…' : 'Run'}
                  </button>
                </div>
              </details>
            ))}
          </div>
        </div>

        {/* right: output, render, assets, approvals, audit */}
        <div className="col" style={{ minHeight: 0, background: 'var(--bg-0)', overflow: 'auto' }}>
          {progress && (
            <div className="row gap-4" style={{ padding: '4px 8px', borderBottom: '1px solid var(--line)' }}>
              <span className="chip warn" style={{ fontSize: 8 }}>working</span>
              <span className="dim mono truncate" style={{ fontSize: 9.5 }} data-testid="blender-progress">
                {progress.command}{progress.note ? ` · ${progress.note}` : ''}
              </span>
            </div>
          )}

          {approvals.length > 0 && (
            <div style={{ padding: 8, borderBottom: '1px solid var(--line)', background: 'var(--bg-1)' }} data-testid="blender-approvals">
              <div className="eyebrow" style={{ margin: '0 0 4px' }}>Needs your approval</div>
              {approvals.map((a) => (
                <div key={a.id} style={{ marginBottom: 6 }}>
                  <div className="mono" style={{ fontSize: 10 }}>{a.command}</div>
                  <div className="dim" style={{ fontSize: 9, marginBottom: 3 }}>{a.reason}</div>
                  <div className="row gap-4">
                    <button className="btn xs primary" onClick={() => void decide(a.id, true)} data-testid={`approve-${a.id}`}>
                      Approve
                    </button>
                    <button className="btn xs" onClick={() => void decide(a.id, false)} data-testid={`deny-${a.id}`}>
                      Deny
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {preview && (
            <div style={{ padding: 8, borderBottom: '1px solid var(--line)' }}>
              <div className="eyebrow" style={{ margin: '0 0 4px' }}>Blender render</div>
              <img src={preview} alt="Blender render preview" style={{ width: '100%', borderRadius: 4, border: '1px solid var(--line)' }} data-testid="blender-preview" />
            </div>
          )}

          <div style={{ padding: 8, borderBottom: '1px solid var(--line)' }}>
            <div className="row-between" style={{ marginBottom: 4 }}>
              <span className="eyebrow" style={{ margin: 0 }}>Assets from Blender</span>
              <button className="btn xs" onClick={() => endpoint && void bridge.listAssets(endpoint, 30).then(setAssets)} disabled={!endpoint}>
                Refresh
              </button>
            </div>
            {assets.length === 0 && <p className="dim" style={{ fontSize: 9.5, margin: 0 }}>Nothing exported yet.</p>}
            {assets.slice(0, 8).map((asset) => (
              <div key={asset.fileName} className="row-between" style={{ marginBottom: 3 }}>
                <span className="mono truncate" style={{ fontSize: 9.5, maxWidth: 130 }} title={asset.fileName}>
                  {asset.fileName}
                </span>
                <span className="row gap-2">
                  <span className="dim mono" style={{ fontSize: 8.5 }}>{(asset.size / 1024).toFixed(0)}K</span>
                  {asset.fileName.toLowerCase().endsWith('.glb') && (
                    <button className="btn xs" onClick={() => void importIntoNexo(asset)} data-testid={`import-${asset.fileName}`}>
                      Import
                    </button>
                  )}
                  {asset.fileName.toLowerCase().endsWith('.png') && (
                    <button
                      className="btn xs"
                      onClick={() => endpoint && setPreview(bridge.assetUrl(endpoint, asset))}
                      data-testid={`view-${asset.fileName}`}
                    >
                      View
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>

          <div style={{ padding: 8 }}>
            <div className="eyebrow" style={{ margin: '0 0 4px' }}>Activity</div>
            <div className="mono" style={{ fontSize: 9, lineHeight: 1.5, maxHeight: 160, overflow: 'auto' }} data-testid="blender-log">
              {log.length === 0 && <span className="dim">No activity yet.</span>}
              {log.map((line, index) => (
                <div
                  key={`${line.at}-${index}`}
                  style={{
                    color:
                      line.kind === 'error' ? 'var(--danger, #ff6b6b)'
                        : line.kind === 'warn' ? 'var(--warn, #f2c14e)'
                          : line.kind === 'ok' ? 'var(--accent, #7fd7ff)'
                            : 'var(--text-2, #9fb3c8)',
                  }}
                >
                  {new Date(line.at).toLocaleTimeString()} {line.text}
                </div>
              ))}
            </div>
            {audit.length > 0 && (
              <>
                <div className="eyebrow" style={{ margin: '8px 0 4px' }}>Bridge audit (last {audit.length})</div>
                <div className="mono" style={{ fontSize: 8.5, maxHeight: 90, overflow: 'auto', opacity: 0.75 }}>
                  {audit.slice(0, 12).map((entry, index) => (
                    <div key={index}>{String(entry.event)} · {String(entry.at ?? '').slice(11, 19)}</div>
                  ))}
                </div>
              </>
            )}
            {Object.keys(caps).length > 0 && (
              <div className="dim mono" style={{ fontSize: 8.5, marginTop: 8 }}>
                capabilities: {String(caps.engines ?? '')} · draco {String(caps.draco)} · smartProject {String(caps.smartProject)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function summarize(command: string, result: Record<string, unknown>): string {
  if (command === 'scene.inspect') {
    const counts = result.counts as Record<string, number> | undefined;
    return counts ? `${counts.objects} objects · ${counts.triangles} tris` : '';
  }
  if (command === 'asset.export') return `${String(result.fileName)} · ${Math.round(Number(result.bytes ?? 0) / 1024)} KB`;
  if (command === 'render.preview') return `${String(result.fileName)} · ${String(result.engine)}`;
  if (command === 'object.create') return `${String(result.name)} · ${String(result.triangles)} tris`;
  if (command === 'rig.humanoid') return `${String(result.count)} bones`;
  if (command === 'anim.action') return `${String(result.action)} · ${String(result.keyframes)} keys`;
  if (command === 'material.create') return `${String(result.material)} · ${String(result.preset)}`;
  return '';
}
