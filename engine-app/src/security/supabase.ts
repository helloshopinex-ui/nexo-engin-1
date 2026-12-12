/**
 * Supabase configuration.
 *
 * The client is configured from build-time env vars:
 *
 *   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
 *   VITE_SUPABASE_ANON_KEY=<publishable anon key>
 *
 * The anon key is public by design (it ships in every browser bundle); row level
 * security and the auth server enforce access. The *service role* key must never
 * be used here.
 *
 * When either variable is missing the app runs in "unconfigured" mode: the auth
 * screen renders, but sign-in is disabled and explains exactly what is missing
 * instead of silently falling back to device-local accounts.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const supabaseConfig = {
  url: url ?? '',
  anonKey: anonKey ?? '',
  configured: Boolean(url && anonKey),
  /** Where the OAuth provider sends the user back to. */
  redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : '/',
} as const;

let client: SupabaseClient | null = null;

/**
 * Lazily created singleton. Throws a readable error when unconfigured so callers
 * can surface the setup instructions rather than a stack trace.
 */
export function getSupabase(): SupabaseClient {
  if (!supabaseConfig.configured) {
    throw new Error(
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (see .env.example).',
    );
  }
  if (!client) {
    client = createClient(supabaseConfig.url, supabaseConfig.anonKey, {
      auth: {
        // PKCE keeps the code verifier in this browser only, so a leaked URL
        // cannot be replayed from another device.
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true,
        storageKey: 'nexo.auth',
      },
      global: { headers: { 'x-client-info': 'nexo-engine' } },
    });
  }
  return client;
}

/** Human-readable setup checklist used by the auth screen and Settings. */
export const SUPABASE_SETUP_STEPS = [
  'Create a project at supabase.com and copy the Project URL and anon (publishable) key.',
  'Add them to .env: VITE_SUPABASE_URL=… and VITE_SUPABASE_ANON_KEY=…',
  'In Authentication → Providers, enable Email and Google.',
  'In Google Cloud Console create an OAuth 2.0 Web client; paste its client ID and secret into the Google provider.',
  'Add <your-app-origin> and <your-app-origin>/** to Supabase → Authentication → URL Configuration → Redirect URLs.',
] as const;
