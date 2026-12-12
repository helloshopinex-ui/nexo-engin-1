import { useEffect, useState } from 'react';
import { useEditor } from '../state/editorStore';
import { useSession } from '../state/session';
import { useEngine } from '../engine/EngineProvider';
import { Modal, Section, SelectField, Toggle, NumberField } from './ui';
import { Icon } from './Icons';
import { formatBytes, relativeTime } from '../engine/math';
import { storageUsage } from '../storage/db';
import { useAI } from '../state/aiStore';

const SHORTCUTS: [string, string][] = [
  ['Q / W / E / R', 'Select · Move · Rotate · Scale'],
  ['F', 'Frame the selection'],
  ['Ctrl + Z / Ctrl + Shift + Z', 'Undo / redo'],
  ['Ctrl + D', 'Duplicate selection'],
  ['Ctrl + A', 'Select all in scene'],
  ['Ctrl + S', 'Save project'],
  ['Ctrl + E', 'Export web build'],
  ['Delete', 'Delete selection'],
  ['F2', 'Rename selected object'],
  ['Space', 'Play / pause'],
  ['Esc', 'Stop play mode'],
];

/**
 * Settings: account, session security, editor preferences, renderer info,
 * keyboard reference and local data usage.
 */
export function SettingsModal({ onClose }: { onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const updateRenderer = useEditor((s) => s.updateRenderer);
  const updateGame = useEditor((s) => s.updateGame);
  const user = useSession((s) => s.user);
  const workspace = useSession((s) => s.workspace);
  const lastSignInAt = useSession((s) => s.user?.lastSignInAt);
  const provider = useSession((s) => s.user?.provider);
  const authMode = useSession((s) => s.authMode);
  const { engine, bootInfo } = useEngine();
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  const [tab, setTab] = useState<'general' | 'account' | 'ai' | 'keys' | 'about'>('general');

  useEffect(() => {
    void storageUsage().then(setUsage).catch(() => setUsage(null));
  }, []);

  return (
    <Modal
      title={
        tab === 'general'
          ? 'Settings'
          : tab === 'account'
            ? 'Account & security'
            : tab === 'ai'
              ? 'AI providers & routing'
              : tab === 'keys'
                ? 'Keyboard shortcuts'
                : 'About Nexo'
      }
      size="lg"
      onClose={onClose}
      labelledBy="nexo-settings-title"
      footer={<button className="btn sm" onClick={onClose}>Done</button>}
    >
      <div className="row gap-2" style={{ marginBottom: 10 }}>
        {(['general', 'account', 'ai', 'keys', 'about'] as const).map((t) => (
          <button key={t} className={`tab ${tab === t ? 'active' : ''}`} data-settings-tab={t} onClick={() => setTab(t)}>
            {t === 'general' ? 'General' : t === 'account' ? 'Account' : t === 'ai' ? 'AI' : t === 'keys' ? 'Shortcuts' : 'About'}
          </button>
        ))}
      </div>

      {tab === 'ai' && <AISettingsSection />}

      {tab === 'general' && (
        <div className="col" style={{ gap: 2 }}>
          <Section title="Editor">
            <Toggle
              label="Show grid in viewport" checked={useEditor.getState().gridVisible}
              onChange={() => { useEditor.getState().toggleGrid(); engine?.setGridVisible(!useEditor.getState().gridVisible); }}
            />
            <Toggle
              label="Snap transforms to 0.5 m" checked={useEditor.getState().snapping}
              onChange={() => useEditor.getState().toggleSnapping()}
            />
            <Toggle label="Pause rendering in background" checked={doc.renderer.backgroundSuspension} onChange={(backgroundSuspension) => updateRenderer({ backgroundSuspension })} />
            <Toggle label="Antialiasing (MSAA)" checked={doc.renderer.antialiasing} onChange={(antialiasing) => updateRenderer({ antialiasing })} />
          </Section>
          <Section title="Renderer">
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Backend</span>
              <span className="mono">{bootInfo?.backend.toUpperCase() ?? '—'}</span>
            </div>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Hardware</span>
              <span className="mono truncate" style={{ maxWidth: 340 }} title={bootInfo?.adapterInfo}>{bootInfo?.adapterInfo ?? '—'}</span>
            </div>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Max texture size</span>
              <span className="mono">{bootInfo?.capabilities.maxTextureSize ?? '—'}</span>
            </div>
            <SelectField
              label="Colour space" value="srgb" options={[{ value: 'srgb', label: 'sRGB (linear workflow)' }]}
              onChange={() => undefined}
            />
            <NumberField
              label="Resolution scale" value={doc.renderer.resolutionScale} min={0.35} max={1.5} step={0.05}
              onChange={(resolutionScale) => { updateRenderer({ resolutionScale }); engine?.setRenderScale(resolutionScale, false); }}
            />
          </Section>
          <Section title="Local data" defaultOpen={false}>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Projects & assets</span>
              <span className="mono">{usage ? `${formatBytes(usage.usage)} of ${formatBytes(usage.quota)}` : '—'}</span>
            </div>
            {usage && usage.quota > 0 && (
              <div style={{ height: 5, borderRadius: 3, background: 'var(--bg-3)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.min(100, (usage.usage / usage.quota) * 100)}%`, height: '100%', background: 'var(--accent)' }} />
              </div>
            )}
            <p className="dim" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.7 }}>
              Projects, versions and assets live in IndexedDB on this device. Nothing is uploaded unless
              the workspace is connected to a cloud backend.
            </p>
          </Section>
        </div>
      )}

      {tab === 'account' && (
        <div className="col" style={{ gap: 2 }}>
          <Section title="You">
            <div className="row-between" style={{ fontSize: 11 }}><span className="dim">Name</span><span>{user?.displayName}</span></div>
            <div className="row-between" style={{ fontSize: 11 }}><span className="dim">Email</span><span className="mono">{user?.email}</span></div>
            <div className="row-between" style={{ fontSize: 11 }}><span className="dim">Role</span><span className="chip accent">{workspace?.ownerId === user?.id ? 'owner' : 'member'}</span></div>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Signed in with</span>
              <span className={`chip ${authMode === 'local' ? '' : 'accent'}`}>
                {authMode === 'local' ? 'Local account (this device)' : provider === 'google' ? 'Google · Supabase' : 'Email · Supabase'}
              </span>
            </div>
            <div className="row-between" style={{ fontSize: 11 }}><span className="dim">Workspace</span><span>{workspace?.name}</span></div>
          </Section>
          <Section title="Session">
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Last sign-in</span><span className="mono">{lastSignInAt ? relativeTime(lastSignInAt) : '—'}</span>
            </div>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Provider</span><span className="mono">{provider ?? 'email'}</span>
            </div>
            <div className="row-between" style={{ fontSize: 11 }}>
              <span className="dim">Token refresh</span><span className="mono">automatic (JWT)</span>
            </div>
            <p className="dim" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.7 }}>
              {authMode === 'local'
                ? 'This is a device-local account: the password is hashed in this browser (PBKDF2-SHA256) and nothing is sent to a server. Projects stay on this device.'
                : 'Sessions are issued by Supabase Auth, refreshed automatically and revoked on sign-out. Passwords are hashed on the auth server (bcrypt) and never reach this app.'}
            </p>
            <button className="btn sm" style={{ marginTop: 6 }} onClick={() => { void useSession.getState().logout(); onClose(); }}>
              <Icon.Logout size={11} /> Sign out of this device
            </button>
          </Section>
          <Section title="Members" defaultOpen={false}>
            {(workspace?.members ?? []).map((m) => (
              <div key={m.userId} className="row-between" style={{ fontSize: 11 }}>
                <span className="row gap-4"><Icon.Users size={11} /> {m.email}</span>
                <span className="chip">{m.role}</span>
              </div>
            ))}
            <p className="dim" style={{ margin: 0, fontSize: 10.5, lineHeight: 1.7 }}>
              Members and agent grants are managed from the Agent access panel.
            </p>
          </Section>
        </div>
      )}

      {tab === 'keys' && (
        <div className="col" style={{ gap: 4 }}>
          {SHORTCUTS.map(([keys, label]) => (
            <div key={keys} className="row-between" style={{ padding: '3px 0', borderBottom: '1px solid var(--line)' }}>
              <span className="mono chip" style={{ height: 20 }}>{keys}</span>
              <span className="muted" style={{ fontSize: 11 }}>{label}</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'about' && (
        <div className="col gap-6">
          <div className="row gap-8">
            <img src="/nexo-mark-white.svg" alt="" style={{ width: 34, height: 34 }} />
            <div>
              <div style={{ fontWeight: 680, letterSpacing: '0.1em' }}>NEXO ENGINE</div>
              <div className="dim" style={{ fontSize: 10.5 }}>Version 1.0.0 · Babylon.js 9 · {bootInfo?.backend.toUpperCase() ?? 'WebGL2'} · local-first</div>
            </div>
          </div>
          <p className="muted" style={{ margin: 0, lineHeight: 1.75, fontSize: 11.5 }}>
            A browser-native 3D engine and editor: PBR rendering on WebGPU with a WebGL2 fallback, Havok
            physics, procedural terrain, an animation timeline, behaviour scripts, a HUD designer, and
            agent access through a typed, permission-checked bridge.
          </p>
          <div className="row gap-4">
            <span className="chip">WebGPU / WebGL2</span>
            <span className="chip">Havok</span>
            <span className="chip">IndexedDB</span>
            <span className="chip">HTML5 export</span>
          </div>
        </div>
      )}
    </Modal>
  );
}


/** AI provider configuration — lives in Settings as well as the AI panel. */
function AISettingsSection() {
  const setAIOpen = useAI((s) => s.setOpen);
  const providers = useAI((s) => s.providers);
  const settings = useAI((s) => s.settings);
  const refresh = useAI((s) => s.refresh);
  const serverOnline = useAI((s) => s.serverOnline);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="col" style={{ gap: 2 }}>
      <Section title="Orchestrator">
        <div className="dim" style={{ fontSize: 11, lineHeight: 1.6 }}>
          {serverOnline ? 'Local AI server online.' : 'Local AI server offline — run `npm run ai:server`.'} Provider keys are
          read from <code>.env</code> by that server; they never enter this page, browser storage or the bundle.
        </div>
        <div className="row gap-6" style={{ marginTop: 6 }}>
          <button className="btn sm primary" data-settings-open-ai onClick={() => { setAIOpen(true); }}>
            Open AI orchestrator
          </button>
          <span className="dim" style={{ fontSize: 10.5 }}>Ctrl+J from the editor</span>
        </div>
      </Section>
      <Section title="Providers">
        {providers.length === 0 && <div className="dim">No provider data (server offline).</div>}
        {providers.map((p) => (
          <div key={p.id} className="row-between" style={{ padding: '3px 0' }} data-settings-provider={p.id}>
            <span className="row gap-6">
              <span className={`dot ${p.status === 'ok' ? 'ok' : p.status === 'error' ? 'danger' : p.status === 'disabled' ? 'warn' : ''}`} />
              <b style={{ fontSize: 11.5 }}>{p.label}</b>
              <span className="dim" style={{ fontSize: 10.5 }}>{p.role}</span>
            </span>
            <span className="dim" style={{ fontSize: 10.5 }}>
              {settings?.enabled[p.id] ? p.model : 'disabled'}
            </span>
          </div>
        ))}
      </Section>
      <Section title="Network">
        <div className="dim" style={{ fontSize: 11, lineHeight: 1.6 }}>
          The browser only calls <code>/api/ai/*</code> on this origin, which the dev server proxies to the local AI server.
          No provider endpoint is contacted directly from the page, and there is no auto-deploy or shell access.
        </div>
      </Section>
    </div>
  );
}
