import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAI, type ChatMessage } from '../state/aiStore';
import { aiClient } from '../ai/client';
import { createRunnerContext } from '../ai/context';
import { useEditor } from '../state/editorStore';
import { Icon } from './Icons';
import './ai-panel.css';

/**
 * AI Orchestrator panel.
 *
 * Three tabs over one pipeline:
 *   Chat      — send a command in Bangla / English / Banglish, watch the plan,
 *               the program, the review and the execution result.
 *   Tasks     — live progress, the current tool call, per-provider status and
 *               the execution log.
 *   Providers — enable/disable, pick models, run real connection tests, see
 *               usage and the last error for each provider.
 */
export function AIPanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<'chat' | 'tasks' | 'providers'>('chat');
  const open = useAI((s) => s.open);
  const refresh = useAI((s) => s.refresh);
  const serverOnline = useAI((s) => s.serverOnline);
  const phase = useAI((s) => s.phase);
  const progress = useAI((s) => s.progress);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  // Development-only handle so the QA suites and the browser console can drive
  // the orchestrator without simulating clicks. Never shipped in production.
  useEffect(() => {
    if (import.meta.env.DEV) {
      const w = window as unknown as { __nexoAI?: typeof useAI };
      w.__nexoAI = useAI;
    }
  }, []);

  if (!open) return null;

  return (
    <aside className="ai-panel" data-nexo-panel="ai" aria-label="AI orchestrator">
      <header className="ai-head">
        <div className="row gap-6" style={{ minWidth: 0 }}>
          <img src="/nexo-mark-white.svg" alt="" width={15} height={15} />
          <span className="ai-title">AI Orchestrator</span>
          <span className={`dot ${serverOnline ? 'ok' : 'danger'}`} title={serverOnline ? 'AI server online' : 'AI server offline'} />
        </div>
        <div className="row gap-4">
          <span className="ai-phase" data-ai-phase={phase}>{phase}</span>
          <button className="icon-btn" title="Close" aria-label="Close AI panel" onClick={onClose}>
            <Icon.Close size={12} />
          </button>
        </div>
      </header>

      <div className="ai-tabs" role="tablist">
        {(['chat', 'tasks', 'providers'] as const).map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`ai-tab ${tab === id ? 'active' : ''}`}
            data-ai-tab={id}
            onClick={() => setTab(id)}
          >
            {id === 'chat' ? 'Chat' : id === 'tasks' ? 'Tasks' : 'Providers'}
            {id === 'tasks' && phase !== 'idle' && phase !== 'done' ? <span className="ai-tab-dot" /> : null}
          </button>
        ))}
        <div className="ai-progress" aria-hidden>
          <span style={{ width: `${progress}%` }} />
        </div>
      </div>

      {tab === 'chat' && <ChatTab />}
      {tab === 'tasks' && <TasksTab />}
      {tab === 'providers' && <ProvidersTab />}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

const EXAMPLES = [
  'Create a realistic Bangladeshi village environment',
  'Make the trees more realistic',
  'Optimize for low-RAM devices',
  'Find and fix all project errors',
  'একটা বাঁশের বেড়া দিয়ে গ্রামটা ঘিরে দাও',
];

function ChatTab() {
  const [text, setText] = useState('');
  const messages = useAI((s) => s.messages);
  const busy = useAI((s) => s.busy);
  const send = useAI((s) => s.send);
  const cancel = useAI((s) => s.cancel);
  const clear = useAI((s) => s.clear);
  const serverOnline = useAI((s) => s.serverOnline);
  const serverError = useAI((s) => s.serverError);
  const pending = useAI((s) => s.pending);
  const approvePlan = useAI((s) => s.approvePlan);
  const discardPlan = useAI((s) => s.discardPlan);
  const draft = useAI((s) => s.draft);
  const approveDraft = useAI((s) => s.approveDraft);
  const rejectDraft = useAI((s) => s.rejectDraft);
  const listRef = useRef<HTMLDivElement | null>(null);
  const ctx = useMemo(() => createRunnerContext(), []);
  // Dev handle for QA: the orchestrator needs a runner context, which only the
  // panel builds. Mirrors __nexoAI.
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __nexoCtx?: typeof ctx }).__nexoCtx = ctx;
  }, [ctx]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, busy]);

  const submit = useCallback(() => {
    const value = text.trim();
    if (!value || busy) return;
    setText('');
    void send(value, ctx);
  }, [text, busy, send, ctx]);

  return (
    <>
      <div className="ai-messages" ref={listRef} data-ai-messages>
        {!messages.length && (
          <div className="ai-empty">
            <p className="dim">Describe what you want in the scene — Bangla, English or Banglish.</p>
            <div className="ai-examples">
              {EXAMPLES.map((ex) => (
                <button key={ex} className="ai-example" onClick={() => setText(ex)} type="button">
                  {ex}
                </button>
              ))}
            </div>
            {!serverOnline && (
              <div className="ai-warn">
                <Icon.Warning size={12} /> {serverError ?? 'AI server offline — run `npm run ai:server`.'}
              </div>
            )}
          </div>
        )}
        {draft && (
          <div className="ai-approval" data-ai-draft style={{ borderColor: 'var(--accent)' }}>
            <div className="ai-approval-head"><Icon.Info size={12} /> AI backup ready · main scene is unchanged</div>
            <div className="dim" style={{ fontSize: 10.5, margin: '5px 0 8px' }}>{draft.summary} · {new Date(draft.createdAt).toLocaleString()}</div>
            <div className="row gap-6">
              <button className="btn sm primary" onClick={approveDraft} data-ai-approve-draft><Icon.Check size={11} /> Approve as main scene</button>
              <button className="btn sm" onClick={() => {
                const blob = new Blob([JSON.stringify(draft.after, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a'); a.href = url; a.download = `nexo-backup-${draft.after.name.replace(/[^a-z0-9-_]/gi, '-')}.json`; a.click();
                URL.revokeObjectURL(url);
              }}>Download backup</button>
              <button className="btn sm danger" onClick={rejectDraft} data-ai-reject-draft>Reject</button>
            </div>
          </div>
        )}
        {messages.map((m) => (
          <Message key={m.id} msg={m} />
        ))}
        {pending && (
          <div className="ai-approval" data-ai-approval>
            <div className="ai-approval-head">
              <Icon.Warning size={12} /> This run includes destructive steps
            </div>
            <ul>
              {pending.calls
                .filter((c) => /delete|export/.test(c.tool))
                .map((c, i) => (
                  <li key={`${c.tool}-${i}`}>
                    <code>{c.tool}</code> {String((c.args as { ids?: unknown }).ids ?? (c.args as { name?: unknown }).name ?? '')}
                  </li>
                ))}
            </ul>
            <div className="row gap-6">
              <button className="btn sm primary" onClick={() => void approvePlan(ctx)} data-ai-approve>
                <Icon.Check size={11} /> Approve and run
              </button>
              <button className="btn sm" onClick={discardPlan} data-ai-discard>
                Discard
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="ai-compose">
        <textarea
          className="ai-input"
          data-ai-input
          placeholder="e.g. গ্রামে বাঁশের বেড়া দাও, গাছ আরও বাস্তবসম্মত করো…"
          value={text}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="row gap-4" style={{ justifyContent: 'space-between' }}>
          <div className="row gap-4">
            <button className="btn sm" onClick={() => void clear()} title="Clear the conversation">
              Clear
            </button>
            <span className="ai-hint">Enter to send · Shift+Enter for a new line</span>
          </div>
          {busy ? (
            <button className="btn sm danger" onClick={cancel} data-ai-cancel>
              <Icon.Close size={11} /> Stop
            </button>
          ) : (
            <button className="btn sm primary" onClick={submit} disabled={!text.trim()} data-ai-send>
              <Icon.Sparkle size={11} /> Run
            </button>
          )}
        </div>
      </footer>
    </>
  );
}

function Message({ msg }: { msg: ChatMessage }) {
  if (msg.role === 'user') {
    return (
      <div className="ai-msg user" data-ai-msg="user">
        <div className="ai-bubble">{msg.text}</div>
      </div>
    );
  }
  const { plan, program, review, run, verify, visual, error, translated } = msg;
  return (
    <div className="ai-msg assistant" data-ai-msg="assistant">
      {translated && (
        <div className="ai-translated">
          <span className="chip">Bengali → English</span> {translated.english}
        </div>
      )}
      {error ? (
        <div className="ai-error">
          <Icon.Warning size={12} /> {error}
        </div>
      ) : (
        <div className="ai-understanding">{msg.text}</div>
      )}

      {plan && plan.steps.length > 0 && (
        <details className="ai-details" open={plan.steps.length <= 6}>
          <summary>
            Plan <span className="dim">· {plan.provider}</span>
          </summary>
          <ol className="ai-steps">
            {plan.steps.map((s, i) => (
              <li key={`${s.id}-${i}`}>
                <span className="ai-step-id">{s.id}</span>
                <span>{s.goal}</span>
                {s.owner && <span className="chip tight">{s.owner}</span>}
              </li>
            ))}
          </ol>
          {plan.risks.length > 0 && (
            <div className="ai-risks">
              {plan.risks.map((r, i) => (
                <div key={`${i}-${r.slice(0, 12)}`}>⚠ {r}</div>
              ))}
            </div>
          )}
        </details>
      )}

      {program && (
        <details className="ai-details">
          <summary>
            Program <span className="dim">· {program.provider} · {program.calls.length} steps{program.repaired ? ' · repaired' : ''}</span>
          </summary>
          <div className="ai-calls">
            {program.calls.map((c, i) => {
              const result = run?.results[i];
              const state = result?.skipped ? 'skipped' : result ? (result.ok ? 'ok' : 'fail') : '';
              return (
                <div key={`${c.tool}-${i}`} className={`ai-call ${state}`} title={result?.error ?? c.why ?? ''}>
                  <span className="ai-call-tool">{c.tool}</span>
                  <span className="ai-call-args">{summarise(c.args)}</span>
                  {state && <span className={`ai-call-state ${state}`}>{state === 'ok' ? '✓' : state === 'fail' ? '✕' : '—'}</span>}
                </div>
              );
            })}
          </div>
        </details>
      )}

      {review && (
        <div className={`ai-review ${review.verdict}`}>
          <div className="ai-review-head">
            Review <span className="dim">· {review.provider}</span>
            <span className={`chip ${review.verdict === 'approve' ? 'ok' : review.verdict === 'changes' ? 'warn' : ''} tight`}>{review.verdict}</span>
          </div>
          {review.issues.slice(0, 6).map((it, i) => (
            <div key={i} className={`ai-issue ${it.severity ?? 'warn'}`}>
              {it.problem}
              {it.fix ? <span className="dim"> → {it.fix}</span> : null}
            </div>
          ))}
          {review.notes && <div className="dim" style={{ marginTop: 4 }}>{review.notes}</div>}
        </div>
      )}

      {run && (
        <div className="ai-run">
          <div className="row gap-6">
            <span className={`chip ${run.failed.length ? 'warn' : 'ok'} tight`}>
              {run.results.filter((r) => r.ok).length}/{run.results.length} steps applied
            </span>
            <span className="dim">{run.durationMs} ms</span>
          </div>
          {run.failed.length > 0 && (
            <div className="ai-failures">
              {run.failed.slice(0, 5).map((f) => (
                <div key={f.id}>
                  <code>{f.tool}</code> {f.error}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {verify && (
        <div className={`ai-verify ${verify.satisfied ? 'ok' : 'warn'}`}>
          <Icon.Check size={11} />
          {verify.satisfied ? 'Request satisfied' : 'Not fully satisfied'}
          {verify.score !== null && <span className="dim"> · {verify.score}/100</span>}
          {verify.checks && verify.checks.length > 0 && (
            <div className="ai-checks">
              {verify.checks.map((check) => (
                <div key={check.label} className={check.ok ? 'ok' : 'bad'}>
                  {check.ok ? '✓' : '✗'} {check.label} <span className="dim">— {check.detail}</span>
                </div>
              ))}
            </div>
          )}
          {verify.missing.length > 0 && <div className="dim">Missing: {verify.missing.join(', ')}</div>}
        </div>
      )}

      {visual && (
        <div className="ai-visual">
          Visual review{visual.score !== null ? ` · ${visual.score}/100` : ''}
          {visual.issues.slice(0, 3).map((issue, i) => (
            <div key={`${i}-${issue.slice(0, 12)}`} className="dim">• {issue}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function summarise(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v === undefined || v === null) continue;
    const value = typeof v === 'string' ? v : JSON.stringify(v);
    parts.push(`${k}=${value.length > 42 ? `${value.slice(0, 40)}…` : value}`);
  }
  return parts.join(' ').slice(0, 160);
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

function TasksTab() {
  const phase = useAI((s) => s.phase);
  const progress = useAI((s) => s.progress);
  const statusText = useAI((s) => s.statusText);
  const callResults = useAI((s) => s.callResults);
  const currentCall = useAI((s) => s.currentCall);
  const log = useAI((s) => s.log);
  const providers = useAI((s) => s.providers);
  const lastRun = useAI((s) => s.lastRun);
  const doc = useEditor((s) => s.doc);

  return (
    <div className="ai-tasks">
      <section className="ai-card">
        <div className="ai-card-head">Current project</div>
        <div className="ai-kv">
          <span>Name</span>
          <b>{doc.name}</b>
          <span>Objects</span>
          <b>{doc.entities.length}</b>
          <span>Status</span>
          <b data-ai-status>{statusText || 'Idle'}</b>
        </div>
        <div className="ai-bar"><span style={{ width: `${progress}%` }} /></div>
        <div className="dim" style={{ marginTop: 4 }}>
          {phase} · {progress}%
        </div>
      </section>

      <section className="ai-card">
        <div className="ai-card-head">Providers</div>
        {providers.length === 0 && <div className="dim">AI server offline.</div>}
        {providers.map((p) => (
          <div key={p.id} className="ai-provider-row" data-ai-provider-row={p.id}>
            <span className={`dot ${p.status === 'ok' ? 'ok' : p.status === 'error' ? 'danger' : p.status === 'disabled' ? 'warn' : ''}`} />
            <span className="ai-provider-name">{p.label}</span>
            <span className="dim ellipsis">{p.model}</span>
            <span className="dim">{p.stats.calls} calls</span>
          </div>
        ))}
      </section>

      <section className="ai-card">
        <div className="ai-card-head">Tool activity</div>
        {currentCall && <div className="ai-current">{currentCall}</div>}
        {callResults.length === 0 && <div className="dim">No calls yet in this run.</div>}
        <div className="ai-results">
          {callResults.map((r, i) => (
            <div key={`${r.id}-${i}`} className={`ai-result ${r.ok ? 'ok' : r.skipped ? 'skip' : 'fail'}`}>
              <span className="ai-result-tool">{r.tool}</span>
              <span className="dim">{r.durationMs} ms</span>
              <span className="ai-result-state">{r.ok ? 'ok' : r.skipped ? 'needs approval' : r.error}</span>
            </div>
          ))}
        </div>
        {lastRun && (
          <div className="dim" style={{ marginTop: 6 }}>
            Last run: {lastRun.results.filter((r) => r.ok).length} applied, {lastRun.failed.length} failed, {lastRun.durationMs} ms
          </div>
        )}
      </section>

      <section className="ai-card">
        <div className="ai-card-head">Log</div>
        <div className="ai-log">
          {log.length === 0 && <div className="dim">Nothing logged yet.</div>}
          {log.slice(0, 60).map((l, i) => (
            <div key={`${l.at}-${i}`} className={`ai-log-row ${l.level}`}>
              <span className="dim">{new Date(l.at).toLocaleTimeString()}</span>
              <span>{l.text}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** Blender bridge card: real headless bpy, used by the `blender.build` tool. */
function BlenderCard() {
  const [state, setState] = useState<{ loading: boolean; ok?: boolean; blender?: string; templates?: string[]; error?: string; hint?: string }>({
    loading: true,
  });
  useEffect(() => {
    let alive = true;
    void aiClient
      .blenderStatus()
      .then((res) => alive && setState({ loading: false, ok: res.ok, blender: res.blender, templates: res.templates, error: res.error, hint: res.hint }))
      .catch((err: Error) => alive && setState({ loading: false, ok: false, error: err.message }));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <section className="ai-card" data-ai-blender={state.ok ? 'ok' : state.loading ? 'loading' : 'off'}>
      <div className="row-between">
        <div className="row gap-6">
          <span className={`dot ${state.loading ? 'warn' : state.ok ? 'ok' : 'danger'}`} />
          <b>Blender bridge</b>
          <span className="chip tight">bpy</span>
        </div>
        <span className="dim">{state.loading ? 'probing…' : state.ok ? `Blender ${state.blender}` : 'offline'}</span>
      </div>
      {state.ok ? (
        <div className="dim" style={{ fontSize: 10.5 }}>
          Headless Blender on this machine. The AI can build {state.templates?.length ?? 0} starter templates
          ({state.templates?.slice(0, 4).join(', ')}…) or an explicit parts list, and the GLB is imported into the scene as a model object.
        </div>
      ) : (
        <div className="ai-note">
          {state.error ?? 'Blender bridge not reachable.'}
          {state.hint ? <div style={{ marginTop: 4 }}><code>{state.hint}</code></div> : null}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

function ProvidersTab() {
  const providers = useAI((s) => s.providers);
  const settings = useAI((s) => s.settings);
  const saveSettings = useAI((s) => s.saveSettings);
  const testProvider = useAI((s) => s.testProvider);
  const refresh = useAI((s) => s.refresh);
  const serverOnline = useAI((s) => s.serverOnline);
  const autoVisual = useAI((s) => s.autoVisualReview);
  const setAutoVisual = useAI((s) => s.setAutoVisualReview);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});

  if (!serverOnline) {
    return (
      <div className="ai-tasks">
        <section className="ai-card">
          <div className="ai-card-head">AI server offline</div>
          <p className="dim">Start the local AI server, then reopen this tab.</p>
          <code className="ai-code">npm run ai:server</code>
          <button className="btn sm" onClick={() => void refresh()} style={{ marginTop: 8 }}>Retry</button>
        </section>
      </div>
    );
  }

  return (
    <div className="ai-tasks">
      {providers.map((p) => (
        <section key={p.id} className="ai-card" data-ai-provider={p.id}>
          <div className="row-between">
            <div className="row gap-6">
              <span className={`dot ${p.status === 'ok' ? 'ok' : p.status === 'error' ? 'danger' : p.status === 'disabled' ? 'warn' : ''}`} />
              <b>{p.label}</b>
              <span className="chip tight">{p.role}</span>
            </div>
            <label className="checkbox ai-toggle">
              <input
                type="checkbox"
                checked={Boolean(settings?.enabled[p.id])}
                disabled={!p.configured}
                onChange={(e) => void saveSettings({ enabled: { ...(settings?.enabled ?? {}), [p.id]: e.target.checked } })}
                data-ai-enable={p.id}
              />
              <span>{settings?.enabled[p.id] ? 'Enabled' : 'Off'}</span>
            </label>
          </div>

          <div className="ai-kv">
            <span>Model</span>
            <select
              className="ai-select"
              value={settings?.models[p.id] ?? p.model}
              onChange={(e) => void saveSettings({ models: { ...(settings?.models ?? {}), [p.id]: e.target.value }, allowPaid: true })}
              data-ai-model={p.id}
            >
              {p.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}{m.free ? ' · free' : ' · paid'}
                </option>
              ))}
            </select>
            <span>Host</span>
            <b className="dim">{p.docs}</b>
            <span>Usage</span>
            <b>
              {p.stats.calls} calls
              {p.stats.tokens ? ` · ${p.stats.tokens.toLocaleString()} tokens` : ''}
              {p.stats.lastLatencyMs ? ` · ${p.stats.lastLatencyMs} ms` : ''}
            </b>
            {p.stats.lastError && (
              <>
                <span>Last error</span>
                <b className="ai-err-text" title={p.stats.lastError.message}>{p.stats.lastError.message.slice(0, 90)}</b>
              </>
            )}
          </div>

          {p.freePrompt && <div className="ai-note">{p.freePrompt}</div>}

          <div className="row gap-6" style={{ marginTop: 6 }}>
            <button
              className="btn sm"
              disabled={testing === p.id || !p.configured}
              onClick={async () => {
                setTesting(p.id);
                const res = await testProvider(p.id);
                setResults((r) => ({
                  ...r,
                  [p.id]: { ok: res.ok, text: res.ok ? `ok · ${res.latencyMs} ms${res.note ? ' · model rotated' : ''}` : res.error ?? 'failed' },
                }));
                setTesting(null);
              }}
              data-ai-test={p.id}
            >
              {testing === p.id ? <span className="spinner" /> : <Icon.Refresh size={11} />} Test connection
            </button>
            {results[p.id] && (
              <span className={`chip tight ${results[p.id].ok ? 'ok' : 'danger'}`} title={results[p.id].text}>
                {results[p.id].text.length > 46 ? `${results[p.id].text.slice(0, 44)}…` : results[p.id].text}
              </span>
            )}
          </div>
        </section>
      ))}

      <BlenderCard />

      <section className="ai-card">
        <div className="ai-card-head">Routing &amp; safety</div>
        <label className="checkbox ai-toggle">
          <input type="checkbox" checked={Boolean(settings?.allowFallback)} onChange={(e) => void saveSettings({ allowFallback: e.target.checked })} data-ai-fallback />
          <span>Allow fallback when a provider fails (free models only)</span>
        </label>
        <label className="checkbox ai-toggle">
          <input type="checkbox" checked={Boolean(settings?.requireApprovalForDestructive)} onChange={(e) => void saveSettings({ requireApprovalForDestructive: e.target.checked })} data-ai-approval-toggle />
          <span>Ask me before destructive steps (delete, export)</span>
        </label>
        <label className="checkbox ai-toggle">
          <input type="checkbox" checked={autoVisual} onChange={(e) => setAutoVisual(e.target.checked)} />
          <span>Visual review of the viewport after each run</span>
        </label>
        {settings?.openrouterConsent === false && (
          <div className="ai-note">
            OpenRouter's free endpoints are blocked by your account's zero-data-retention policy. Enable the reviewer to use a
            paid model (<code>openai/gpt-4o-mini</code>, ~$0.000003 per call) as the independent reviewer.
          </div>
        )}
        <div className="ai-note">
          Keys are read from <code>.env</code> by the local AI server and never reach the browser bundle.
        </div>
      </section>
    </div>
  );
}
