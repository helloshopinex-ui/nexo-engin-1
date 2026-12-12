# Authentication setup (Google + email/password)

NEXO Engine signs users in with **Supabase Auth**. Google sign-in is a real
OAuth 2.0 authorisation-code flow with PKCE; email/password is verified and
hashed on the server. The browser only ever holds the public anon key.

The sign-in screen offers two clearly separated paths:

| Path | What it is | Needs |
| --- | --- | --- |
| **Cloud account** | Supabase Auth — Google OAuth 2.0 (PKCE) or email/password verified server-side. Syncs across devices. | `.env` + schema (§1–5) |
| **This device** | A local account: PBKDF2-SHA256 (210 000 iterations) hash + salt in IndexedDB. No network, no email, no sync. | nothing |

Cloud sign-in is disabled with an inline setup checklist when `.env` is missing;
device-local accounts always work, so the app is never unusable offline or
before the backend is provisioned. There is no seeded demo user either way.

---

## 0. Current project state (verified against the live instance)

Project ref **`bymijbcvgwbvyglewlip`** — configured in `.env`, which is git-ignored.

| Item | State | Action needed |
| --- | --- | --- |
| Anon key wired into the app | ✅ | — |
| Email/password auth | ✅ live (session JWT issued, wrong password rejected) | — |
| Google provider | ✅ enabled in Supabase | — |
| **Google redirect URI in Google Cloud** | ❌ **`redirect_uri_mismatch`** | **§4 — add `https://bymijbcvgwbvyglewlip.supabase.co/auth/v1/callback` to the OAuth client's Authorised redirect URIs** |
| **Database schema** | ❌ **not deployed** (`public.workspaces` missing) | **§2 — `npm run db:push` (CLI login) or paste `supabase/schema.sql` into the SQL editor** |
| Sign-up email | ⚠️ rate-limited (built-in SMTP cap reached) | confirm users in the dashboard, or add custom SMTP (§3) |
| Redirect allow-list | ⚠️ verify | add `http://localhost:5173/**` and your production origin (§5) |

Everything else in this document is the full runbook, unchanged.

### Deploying the schema from this workspace

```bash
npx supabase login          # browser/one-time access token
npm run db:link             # links bymijbcvgwbvyglewlip
npm run db:push             # applies supabase/migrations/20261204000000_init.sql
```

`supabase/migrations/20261204000000_init.sql` is byte-identical to
`supabase/schema.sql`. The secret (service) key is **not** needed for this and is
never placed in the app or the repo — the migration runs as the project owner
through the CLI session.

---

## 1. Supabase project

1. Create a project at <https://supabase.com/dashboard>.
2. **Project Settings → API**: copy the *Project URL* and the *anon /
   publishable* key.
3. Put them in `.env` at the repository root:

   ```dotenv
   VITE_SUPABASE_URL=https://your-ref.supabase.co
   VITE_SUPABASE_ANON_KEY=eyJhbGciOi...
   ```

4. Restart `npm run dev` (Vite only reads env at boot).

## 2. Database

Open **SQL Editor** and run [`supabase/schema.sql`](../supabase/schema.sql). It
creates `workspaces`, `workspace_members` and `projects` with row level
security, plus the `create_personal_workspace`, `invite_member` and
`remove_member` RPCs the editor calls.

## 3. Email / password

**Authentication → Providers → Email**: keep it enabled.

- Turn *Confirm email* **on** for production. With it on, sign-up returns no
  session and the UI tells the user to confirm from their inbox.
- Turn it **off** for a private studio deployment if you do not want the extra
  step.

Nothing else is needed — passwords are bcrypt-hashed by Supabase and never sent
to this app.

## 4. Google sign-in

1. <https://console.cloud.google.com/> → **APIs & Services → OAuth consent
   screen**: External, add your app name, support email and the
   `.../auth/userinfo.email` + `.../auth/userinfo.profile` scopes (these are the
   only scopes NEXO requests).
2. **Credentials → Create credentials → OAuth client ID → Web application**.
3. *Authorised JavaScript origins*:

   ```
   http://localhost:5173
   https://your-production-domain
   ```

4. *Authorised redirect URI* — this is Supabase, **not** your app. For this
   project the exact string is:

   ```
   https://bymijbcvgwbvyglewlip.supabase.co/auth/v1/callback
   ```

   (live check: Google currently answers `redirect_uri_mismatch`, so this entry
   is still missing in the Google client).

5. Copy the **Client ID** and **Client secret** into
   **Supabase → Authentication → Providers → Google** and enable it.

## 5. Redirect URLs

**Authentication → URL Configuration**:

| Setting | Value |
| --- | --- |
| Site URL | `http://localhost:5173` (or your production origin) |
| Additional redirect URLs | `http://localhost:5173/**`, `https://your-domain/**` |

Google returns to Supabase, Supabase returns to `window.location.origin`, and
the client exchanges the code for a session (`detectSessionInUrl` + PKCE).

## 6. What happens on success

```
Google → Supabase /auth/v1/callback → your origin?code=…
      → supabase-js exchanges code (PKCE verifier in this browser)
      → session JWT stored under `nexo.auth`
      → restoreSession() loads the profile + workspace
      → first sign-in creates a personal workspace (owner role)
      → Project hub
```

## 7. Security notes

| Concern | Handling |
| --- | --- |
| Password storage | Server-side bcrypt (Supabase GoTrue). The app never receives it after submit. |
| Secrets in bundle | Only the anon key ships; it is public by design and governed by RLS. |
| Session theft via URL | PKCE: the verifier never leaves the browser, so a leaked callback URL is useless. |
| Cross-tenant data | Every table has RLS scoped through `workspace_members`. |
| Token lifetime | 1 h JWT, refreshed automatically; revocable from Settings → Sign out. |
| Offline | The last synced workspace/profile is mirrored in IndexedDB; auth itself always requires the network. |

## 8. Troubleshooting

| Symptom | Fix |
| --- | --- |
| “Auth backend not configured” | `.env` missing values, or the dev server was not restarted. |
| Google button → `provider is not enabled` | Enable Google in Supabase → Providers. |
| Redirect lands on `localhost` in production | Add the production origin to Site URL *and* the redirect allow-list. |
| `redirect_uri_mismatch` from Google | The Google console redirect URI must be the Supabase callback URL, not your app. |
| “Confirm your email address first” | Click the link in the Supabase confirmation email, or turn confirmation off. |
| Workspace never created | `schema.sql` not applied, or the RPC grant is missing. |
