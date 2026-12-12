import { useEffect, useMemo, useState } from 'react';
import { agentBridge, ALL_SCOPES } from '../agents/bridge';
import { useEditor } from '../state/editorStore';
import { useSession } from '../state/session';
import { Modal, Section, SelectField, Toggle, NumberField, Checkbox } from './ui';
import { Icon } from './Icons';
import { relativeTime } from '../engine/math';
import type { AgentGrant, AgentScope } from '../engine/types';

/**
 * Agent access panel.
 *
 * Creates time-boxed, scope-limited grants (≤ 24 h) whose 256-bit token is shown
 * exactly once, lists active grants with a revoke action, and previews the DOM
 * surface an automation agent can use without any token at all.
 */
export function AgentAccessPanel({ workspaceId, onClose }: { workspaceId: string | undefined; onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const log = useEditor((s) => s.log);
  const toast = useEditor((s) => s.setToast);
  const user = useSession((s) => s.user);
  const [label, setLabel] = useState('Claude session');
  const [ttl, setTtl] = useState(60);
  const [scopes, setScopes] = useState<AgentScope[]>(['scene:read', 'scene:write', 'project:read']);
  const [confirmDestructive, setConfirmDestructive] = useState(true);
  const [grant, setGrant] = useState<AgentGrant | null>(null);
  const [grants, setGrants] = useState<AgentGrant[]>([]);
  const [busy, setBusy] = useState(false);

  const loadGrants = async () => {
    const list = await agentBridge.listGrants().catch(() => []);
    setGrants(list);
  };

  useEffect(() => {
    void loadGrants();
  }, []);

  const grouped = useMemo(
    () => ({
      read: ALL_SCOPES.filter((s) => s.risk === 'read'),
      write: ALL_SCOPES.filter((s) => s.risk === 'write'),
      destructive: ALL_SCOPES.filter((s) => s.risk === 'destructive'),
    }),
    [],
  );

  const toggleScope = (scope: AgentScope) => {
    setScopes((current) => (current.includes(scope) ? current.filter((s) => s !== scope) : [...current, scope]));
  };

  const create = async () => {
    setBusy(true);
    try {
      const created = await agentBridge.createGrant({
        label,
        workspaceId: workspaceId ?? 'local',
        projectId: doc.id,
        scopes,
        ttlMinutes: ttl,
        requireConfirmation: confirmDestructive,
      });
      setGrant(created);
      await loadGrants();
      log('info', 'agent', `Issued agent grant “${created.label}” (${created.scopes.length} scopes, ${ttl} min)`);
      toast('Agent grant created — copy the token now', 'success');
    } catch (err) {
      toast(`Could not create grant: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    await agentBridge.revokeGrant(id);
    await loadGrants();
    if (grant?.id === id) setGrant(null);
    log('warn', 'agent', `Revoked grant ${id}`);
  };

  return (
    <Modal
      title="Agent access"
      size="lg"
      onClose={onClose}
      labelledBy="nexo-agent-title"
      footer={<button className="btn sm" onClick={onClose}>Done</button>}
    >
      <p className="muted" style={{ margin: '0 0 10px', lineHeight: 1.7, fontSize: 11.5 }}>
        Agents talk to the editor through <span className="mono">window.Nexo</span>. Every call is checked
        against the grant's scopes, written to an audit log, and destructive actions wait for your
        confirmation in this window. Tokens are stored hashed-equivalent — they cannot be recovered later.
      </p>

      <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Section title="New grant">
            <div className="prop-row">
              <span className="prop-label">Label</span>
              <input className="input" value={label} aria-label="Agent grant label" onChange={(e) => setLabel(e.target.value)} />
            </div>
            <NumberField label="Lifetime (min)" value={ttl} min={5} max={1440} step={5} precision={0} onChange={(v) => setTtl(Math.round(v))} />
            <Toggle label="Require confirmation for destructive actions" checked={confirmDestructive} onChange={setConfirmDestructive} />

            <div className="eyebrow" style={{ marginTop: 4 }}>Scopes</div>
            {(['read', 'write', 'destructive'] as const).map((risk) => (
              <div key={risk} style={{ marginTop: 2 }}>
                <div className="dim" style={{ fontSize: 9.5, textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 2 }}>{risk}</div>
                {grouped[risk].map((scope) => (
                  <Checkbox
                    key={scope.id}
                    label={scope.label}
                    checked={scopes.includes(scope.id)}
                    onChange={() => toggleScope(scope.id)}
                  />
                ))}
              </div>
            ))}

            <button className="btn sm primary" style={{ marginTop: 8 }} onClick={create} disabled={busy || !scopes.length}>
              {busy ? <span className="spinner" /> : <Icon.Key size={11} />} Create grant
            </button>

            {grant && (
              <div className="card" style={{ padding: 10, marginTop: 8, borderColor: 'rgba(61,123,253,.4)' }}>
                <div className="row-between" style={{ marginBottom: 4 }}>
                  <span style={{ fontWeight: 600, fontSize: 11 }}>Token (shown once)</span>
                  <span className="chip warn">expires {relativeTime(grant.expiresAt)}</span>
                </div>
                <div
                  id="grant-label"
                  className="mono"
                  style={{ wordBreak: 'break-all', fontSize: 10.5, background: 'var(--bg-1)', padding: 7, borderRadius: 4, border: '1px solid var(--line)' }}
                >
                  {grant.token}
                </div>
                <div className="row gap-4" style={{ marginTop: 6 }}>
                  <button
                    className="btn xs"
                    onClick={() => {
                      void navigator.clipboard?.writeText(grant.token);
                      toast('Token copied', 'success');
                    }}
                  >
                    <Icon.Copy size={10} /> Copy token
                  </button>
                  <button className="btn xs" onClick={() => setGrant(null)}>Hide</button>
                </div>
                <p className="dim" style={{ margin: '6px 0 0', fontSize: 10, lineHeight: 1.6 }}>
                  Paste it into <span className="mono">window.Nexo.authenticate('&lt;token&gt;')</span>.
                  Revoking the grant invalidates the token immediately.
                </p>
              </div>
            )}
          </Section>
        </div>

        <div style={{ width: 300, flex: 'none' }}>
          <Section title={`Active grants (${grants.length})`}>
            {grants.length === 0 && <p className="dim" style={{ margin: 0, fontSize: 10.5 }}>No grants issued yet.</p>}
            {grants.map((g) => (
              <div key={g.id} className="card" style={{ padding: 7, marginBottom: 5 }}>
                <div className="row-between">
                  <span className="truncate" style={{ fontSize: 11, fontWeight: 600 }}>{g.label}</span>
                  <span className={`chip ${g.revokedAt ? 'danger' : g.expiresAt < Date.now() ? 'warn' : 'ok'}`}>
                    {g.revokedAt ? 'revoked' : g.expiresAt < Date.now() ? 'expired' : 'active'}
                  </span>
                </div>
                <div className="dim mono" style={{ fontSize: 9.5, marginTop: 2 }}>
                  {g.scopes.length} scopes · {relativeTime(g.createdAt)} → {relativeTime(g.expiresAt)}
                </div>
                {!g.revokedAt && (
                  <button className="btn xs danger" style={{ marginTop: 5 }} onClick={() => void revoke(g.id)}>
                    <Icon.Trash size={9} /> Revoke
                  </button>
                )}
              </div>
            ))}
          </Section>

          <Section title="Bridge surface" defaultOpen={false}>
            <pre className="mono dim" style={{ margin: 0, fontSize: 9.5, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
{agentBridge.domHint()}
            </pre>
          </Section>

          <Section title="Current user" defaultOpen={false}>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Signed in as</span>
              <span>{user?.displayName} ({user?.email})</span>
            </div>
            <SelectField
              label="Grant to" value="agent"
              options={[{ value: 'agent', label: 'Agent (scoped)' }]}
              onChange={() => undefined}
            />
          </Section>
        </div>
      </div>
    </Modal>
  );
}
