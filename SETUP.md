# ScanMark setup guide

This connects ScanMark to **your own** Supabase project (`fhgmkinltiflsmvuypox`). Nothing from
the old Lovable Cloud database (accounts, passwords, attendance) is copied.

## 1. Create the database (once)

1. Open the Supabase dashboard → your project → **SQL Editor** → **New query**.
2. Paste the whole of `supabase/scanmark_bootstrap.sql` and press **Run**.
   It creates every table, policy, function and trigger, plus the single genesis ledger block.
   Run it only on a new, empty project. (It is generated from `supabase/migrations/`; if you
   use the Supabase CLI instead, `supabase db push` applies the same six migrations.)
3. Check: **Database → Tables** shows `attendance`, `ledger_blocks`, `sessions`, … and
   **Database → Publications → supabase_realtime** includes `attendance`, `sessions`,
   `rebind_requests` and `role_requests`.

## 2. Configure Auth (dashboard → Authentication)

| Setting | Value |
| --- | --- |
| Sign In / Providers → Email | Enabled, **Confirm email ON**. Anonymous sign-ins OFF (already so). |
| Sign In / Providers → Email → Minimum password length | 8 |
| URL Configuration → Site URL | Your public HTTPS address, e.g. `https://scanmark.example.edu` |
| URL Configuration → Redirect URLs | `https://scanmark.example.edu/reset-password` and `https://scanmark.example.edu/login?as=staff`; for local testing also `http://localhost:8080/**` (use your dev port) |
| Emails → SMTP Settings | **Set up a custom SMTP provider before real use.** Supabase's built-in mailer only delivers to your own team's addresses and is heavily rate-limited, so staff confirmation and password-reset emails will not reach other people without it. |

Students do not use email: they sign in with enrollment number + password. Their Auth login
is an internal address under the reserved `.invalid` domain that can never receive mail, so
it is created already confirmed. A forgotten student password is reset with a one-time code
issued by a coordinator (Coordinator → Roster → key icon).

## 3. Environment variables

`.env` (already filled in, safe to commit — publishable values only):

```
SUPABASE_URL / VITE_SUPABASE_URL                     = https://fhgmkinltiflsmvuypox.supabase.co
SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_PUBLISHABLE_KEY = sb_publishable_…
```

Server secrets — **never** in `.env`, never prefixed `VITE_`, never pasted in chat:

| Variable | Where to get it | Needed for |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) | Project Settings → API Keys → secret key | activation, student sign-in, check-in, device requests |
| `VITE_PUBLIC_APP_ORIGIN` (optional) | your HTTPS address, no trailing slash | QR links and email redirects (defaults to the current origin) |
| `CRON_SECRET` (optional) | any long random string | `POST /api/cron/finalize-expired` |

For local development put secrets in `.env.local` (git-ignored). In production add them to
your host's secret storage (Cloudflare: Workers → Settings → Variables and Secrets, type
"Secret").

## 4. First dean (one-time administrator action)

1. Open the app → **Sign in → Staff → Create one**, choose *Dean*, confirm the email.
2. Supabase → **Authentication → Users** → copy that user's UID.
3. SQL Editor: `select private.bootstrap_first_dean('<that-uid>');`
   It refuses to run once any dean exists. All later coordinators/deans request access at
   sign-up and are approved in **Dean → Role requests**. Faculty get access automatically after
   confirming their email (restrict to your domain in **Settings → Allowed staff email domains**).

## 5. Expiring sessions

Open sessions past their end time are finalised (signed by `system`) whenever the faculty
dashboard or QR page loads, and check-ins after expiry are always rejected. To finalise them
promptly even when nobody is looking, either:

- enable the **pg_cron** extension and run once:
  `select cron.schedule('scanmark-finalize', '* * * * *', $$select public.finalize_expired_sessions()$$);`
- or call `POST /api/cron/finalize-expired` with `Authorization: Bearer $CRON_SECRET` every minute.

## 6. Run locally

```
npm install
npm run dev          # http://localhost:8080 (or the port shown)
npm test             # unit + database tests (downloads a local PostgreSQL the first time)
npm run build        # production build (Cloudflare Workers target)
```

Phones need HTTPS for location: test GPS on the deployed HTTPS site (localhost is the only
exception). QR links use `VITE_PUBLIC_APP_ORIGIN` or the address you opened the app with —
never an editor/preview URL.

## 7. Before real classes — manual test plan

Use separate accounts (and ideally separate phones/browsers) for faculty, coordinator, dean
and two students:

1. Dean bootstrapped; coordinator signs up → dean approves; faculty signs up → confirms → gets Faculty.
2. Faculty: add a subject, **New class code**; coordinator: upload a roster CSV, keep the downloaded codes.
3. Faculty: **Start** a session; student phone scans the QR → not signed in → **Activate** → returns to the class → **Mark Present**.
4. Faculty screen shows the student under Present without refreshing (Realtime).
5. Faculty **End** → coordinator **Approve** → dean **Ratify**; the student stays present; export CSV/XLSX.
6. **Verify** page: verify the student's proof; upload the CSV and confirm "0 altered · 0 missing · 0 extra".
7. Second browser for the same student → blocked → request device change → coordinator approves → works.
8. Dean → Settings → GPS on → start a new session (faculty location prompt) → student inside/outside radius.
9. Staff "Forgot password?" → email arrives → link → new password works. (Report delivery as
   unverified until you have actually received the email.)

## Optional: regenerate types

After changing migrations: `npm run db:types` (local) or
`npx supabase gen types typescript --project-id fhgmkinltiflsmvuypox > src/integrations/supabase/types.ts`.
Then `npm run db:bundle` to refresh `supabase/scanmark_bootstrap.sql`.
