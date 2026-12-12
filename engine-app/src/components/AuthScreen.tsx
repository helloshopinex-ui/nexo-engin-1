import { useState } from 'react';
import { useSession } from '../state/session';
import { passwordStrength } from '../security/auth';
import { SUPABASE_SETUP_STEPS } from '../security/supabase';
import { Icon } from './Icons';

const FEATURES = [
  { icon: 'Cube' as const, title: 'Real-time PBR renderer', body: 'WebGPU with a WebGL2 fallback, image-based lighting and physically based materials.' },
  { icon: 'Physics' as const, title: 'Havok physics', body: 'Deterministic rigid bodies, character controllers and trimesh collision, loaded on demand.' },
  { icon: 'Agent' as const, title: 'Agents that can drive it', body: 'Scoped, revocable grants let an AI agent inspect and edit the scene through a typed bridge.' },
];

function GoogleMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.7 2.4 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.3 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-2.8-.4-4.1H24v8.3h12.5c-.3 2.1-1.6 5.2-4.6 7.3l7.6 5.9c4.5-4.2 6.6-10.3 6.6-17.4z" />
      <path fill="#FBBC05" d="M10.5 28.6c-.5-1.5-.8-3-.8-4.6s.3-3.1.8-4.6l-7.9-6.2C1 16.3 0 20 0 24s1 7.7 2.6 10.8l7.9-6.2z" />
      <path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.5-5.6l-7.6-5.9c-2 1.4-4.7 2.4-7.9 2.4-6.3 0-11.6-3.8-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48z" />
    </svg>
  );
}

/**
 * Sign-in gate backed by Supabase Auth.
 *
 * - Google uses the real OAuth 2.0 authorisation-code flow (PKCE, full redirect).
 * - Email/password is verified server-side; no credential is stored locally.
 * - If the project is not configured the screen stays honest: sign-in is
 *   disabled and the exact setup steps are shown.
 */
/**
 * Optional account screen.
 *
 * It is no longer a gate — the app boots into a local guest session and this is
 * only reached if someone chooses it (e.g. to attach a named account). Hence the
 * explicit "continue without an account" escape at the top.
 */
export function AuthScreen({ onContinueAsGuest }: { onContinueAsGuest?: () => void } = {}) {
  const login = useSession((s) => s.login);
  const register = useSession((s) => s.register);
  const loginWithGoogle = useSession((s) => s.loginWithGoogle);
  const loginLocal = useSession((s) => s.loginLocal);
  const registerLocal = useSession((s) => s.registerLocal);
  const configured = useSession((s) => s.configured);
  const redirecting = useSession((s) => s.redirecting);
  const error = useSession((s) => s.error);
  const clearError = useSession((s) => s.clearError);

  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  /** 'cloud' = Supabase email/password, 'local' = on-device account. */
  const [tab, setTab] = useState<'cloud' | 'local'>('cloud');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [localWorkspace, setLocalWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const strength = passwordStrength(password);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();
    if (!configured) {
      setShowSetup(true);
      return;
    }
    if (!email.trim() || !password) {
      setLocalError('Email and password are required.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setLocalError('Use at least 8 characters for the password.');
      return;
    }
    setBusy(true);
    try {
      const ok =
        tab === 'local'
          ? mode === 'signup'
            ? await registerLocal(email.trim(), password, name.trim() || email.split('@')[0], localWorkspace)
            : await loginLocal(email.trim(), password)
          : mode === 'signup'
            ? await register(email.trim(), password, name.trim() || email.split('@')[0])
            : await login(email.trim(), password);
      if (!ok) {
        // Surface the auth server's own reason (wrong password, unconfirmed
        // email, rate limit…) instead of a generic message.
        const reason = useSession.getState().error;
        setLocalError(reason ?? (mode === 'signup' ? 'Could not create the account.' : 'Sign-in failed.'));
      }
    } finally {
      setBusy(false);
    }
  };

  const message = localError ?? error;

  return (
    <div className="auth-screen">
      <div className="auth-hero">
        <div>
          <div className="row gap-10" style={{ marginBottom: 40 }}>
            <img src="/nexo-mark-white.svg" alt="" style={{ width: 34, height: 37 }} />
            <div className="col" style={{ lineHeight: 1.05 }}>
              <span style={{ fontWeight: 800, letterSpacing: '0.12em', fontSize: 17 }}>NEXO</span>
              <span className="eyebrow" style={{ letterSpacing: '0.42em', fontSize: 9.5 }}>ENGINE</span>
            </div>
          </div>
          <h1 style={{ fontSize: 30, lineHeight: 1.25, margin: '0 0 12px', fontWeight: 680, letterSpacing: '-0.02em', maxWidth: 460 }}>
            Build worlds that run<br />in the browser.
          </h1>
          <p className="muted" style={{ maxWidth: 420, lineHeight: 1.75, margin: '0 0 30px', fontSize: 12.5 }}>
            A complete 3D editor — materials, terrain, physics, animation and game logic — with an
            agent-ready API and one-click HTML5 export.
          </p>
          <div className="col gap-8" style={{ maxWidth: 430 }}>
            {FEATURES.map((f) => {
              const Cmp = Icon[f.icon];
              return (
                <div className="hero-feature" key={f.title}>
                  <Cmp size={15} />
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--text-1)', marginBottom: 1 }}>{f.title}</div>
                    <div className="dim" style={{ lineHeight: 1.65 }}>{f.body}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="status-line" style={{ lineHeight: 1.7 }}>
          <span className="dot ok" />
          {configured
            ? 'Cloud accounts: Supabase · Google OAuth 2.0 (PKCE)  ·  Local accounts: hashed on this device only'
            : 'Cloud backend not configured — device-local accounts work now'}
        </div>
      </div>

      <div className="auth-form-wrap">
        <form className="auth-form" onSubmit={submit} aria-label={mode === 'signin' ? 'Sign in' : 'Create account'}>
          <div className="row gap-2" style={{ marginBottom: 6 }}>
            <button
              type="button"
              className={`tab ${mode === 'signin' ? 'active' : ''}`}
              onClick={() => { setMode('signin'); setLocalError(null); clearError(); }}
            >
              Sign in
            </button>
            <button
              type="button"
              className={`tab ${mode === 'signup' ? 'active' : ''}`}
              onClick={() => { setMode('signup'); setLocalError(null); clearError(); }}
            >
              Create account
            </button>
          </div>
          <div className="row gap-2" style={{ marginBottom: 8 }} role="tablist" aria-label="Account type">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'cloud'}
              className={`tab ${tab === 'cloud' ? 'active' : ''}`}
              data-auth-mode="cloud"
              onClick={() => { setTab('cloud'); setLocalError(null); clearError(); }}
            >
              Cloud account
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'local'}
              className={`tab ${tab === 'local' ? 'active' : ''}`}
              data-auth-mode="local"
              onClick={() => { setTab('local'); setLocalError(null); clearError(); }}
            >
              This device
            </button>
          </div>
          {onContinueAsGuest && (
            <div style={{ marginBottom: 12 }}>
              <button
                type="button"
                className="btn"
                style={{ width: '100%' }}
                data-testid="continue-without-account"
                onClick={onContinueAsGuest}
              >
                Continue without an account
              </button>
              <div className="dim" style={{ fontSize: 10.5, marginTop: 5, lineHeight: 1.5 }}>
                The Studio already runs on a local guest session. An account only adds cloud sync.
              </div>
            </div>
          )}
          <h2 className="auth-title">
            {tab === 'local'
              ? mode === 'signin' ? 'Sign in on this device' : 'Create a local account'
              : mode === 'signin' ? 'Welcome back' : 'Create your account'}
          </h2>
          <p className="dim" style={{ margin: '0 0 10px', fontSize: 11.5, lineHeight: 1.6 }}>
            {tab === 'local'
              ? 'Stored only in this browser: no server, no email, no sync. Clearing site data deletes the account.'
              : configured
                ? mode === 'signin'
                  ? 'Sign in with Google or your email address.'
                  : 'Your account works on every device you sign in from.'
                : 'Cloud sign-in needs a Supabase project — see setup, or use a local account.'}
          </p>

          {!configured && tab === 'cloud' && (
            <div className="card" style={{ padding: 10, borderColor: 'rgba(224,168,74,.45)', background: 'rgba(224,168,74,.07)', marginBottom: 10 }}>
              <div className="row gap-6" style={{ fontWeight: 600, fontSize: 11.5, marginBottom: 4 }}>
                <Icon.Warning size={12} /> Google / email sign-in needs configuration
              </div>
              <div className="dim" style={{ fontSize: 11, lineHeight: 1.6 }}>
                Add <span className="mono">VITE_SUPABASE_URL</span> and <span className="mono">VITE_SUPABASE_ANON_KEY</span> to <span className="mono">.env</span>, then restart the dev server.
              </div>
              <button type="button" className="btn xs" style={{ marginTop: 8 }} onClick={() => setShowSetup((v) => !v)}>
                {showSetup ? 'Hide setup steps' : 'Show setup steps'}
              </button>
              {showSetup && (
                <ol style={{ margin: '8px 0 0', paddingLeft: 16, fontSize: 11, lineHeight: 1.7, color: 'var(--text-3)' }}>
                  {SUPABASE_SETUP_STEPS.map((step) => <li key={step}>{step}</li>)}
                </ol>
              )}
            </div>
          )}

          {message && <div className="error-banner" role="alert">{message}</div>}

          {tab === 'cloud' && (
            <>
              <button
                type="button"
                className="btn"
                style={{ height: 34, justifyContent: 'center', gap: 10, fontWeight: 600 }}
                disabled={!configured || redirecting || busy}
                onClick={() => void loginWithGoogle()}
                data-auth="google"
              >
                {redirecting ? <span className="spinner" /> : <GoogleMark />}
                {redirecting ? 'Redirecting to Google…' : 'Continue with Google'}
              </button>

              <div className="row gap-8" style={{ margin: '10px 0 4px', color: 'var(--text-3)', fontSize: 10 }}>
                <span style={{ flex: 1, height: 1, background: 'var(--line)' }} />
                or use email
                <span style={{ flex: 1, height: 1, background: 'var(--line)' }} />
              </div>
            </>
          )}

          {mode === 'signup' && (
            <div className="field">
              <label htmlFor="auth-name">Your name</label>
              <input id="auth-name" className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada Lovelace" />
            </div>
          )}

          {tab === 'local' && mode === 'signup' && (
            <div className="field">
              <label htmlFor="auth-workspace">Workspace name</label>
              <input
                id="auth-workspace" className="input" value={localWorkspace}
                onChange={(e) => setLocalWorkspace(e.target.value)} placeholder="Nexo Studio"
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email" className="input" type="email" autoComplete="username" required
              value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@studio.com"
            />
          </div>
          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password" className="input" type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required
              value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? 'At least 8 characters' : '••••••••'}
            />
            {mode === 'signup' && password.length > 0 && (
              <div className="row gap-4" style={{ marginTop: 6 }} aria-label={`Password strength: ${strength.label}`}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <span
                    key={i}
                    style={{
                      flex: 1, height: 3, borderRadius: 2,
                      background: i < strength.score ? (strength.score >= 4 ? '#3fae7a' : strength.score >= 3 ? '#d0a24a' : '#c4574f') : 'var(--line)',
                    }}
                  />
                ))}
                <span className="dim" style={{ fontSize: 10, minWidth: 54 }}>{strength.label}</span>
              </div>
            )}
          </div>

          <button
            className="btn primary"
            style={{ height: 32, marginTop: 4 }}
            type="submit"
            disabled={busy || (tab === 'cloud' && !configured)}
            data-auth-submit={tab}
          >
            {busy ? <><span className="spinner" /> Working…</> : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>

          <div className="status-line" style={{ marginTop: 6, lineHeight: 1.6 }}>
            <Icon.Shield size={11} />
            <span>
              {tab === 'local'
                ? 'Passwords are hashed with PBKDF2-SHA256 (210 000 iterations) and never stored in plain text. Local accounts do not sync.'
                : 'Passwords are hashed server-side; this app never stores them. Sessions use short-lived JWTs.'}
            </span>
          </div>
        </form>
      </div>
    </div>
  );
}
