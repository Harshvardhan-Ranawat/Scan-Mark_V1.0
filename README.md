# ScanMark — secure QR attendance

Rotating-QR classroom attendance on **your own Supabase project** (PostgreSQL, Auth, Realtime)
with TanStack Start + React + TypeScript + Zod.

- Faculty start a time-limited session; the QR code rotates every 7 s (HMAC of the session id
  and time window, keyed by a secret that never leaves the database).
- A student's scan is exchanged immediately for a ~2-minute claim. Check-in then verifies
  identity (bearer token), the approved browser device, enrolment, session state/expiry, the
  claim, duplicates, rate limits and — when enabled — distance from the classroom.
- Attendance row, record hash and ledger block are written in **one transaction** or not at all.
- Every check-in and decision appends a SHA-256-linked ledger block. Verification recomputes the
  chain. This is a **tamper-evident** audit chain inside PostgreSQL, not an independently
  operated blockchain: a database administrator could still rewrite data, but recomputation
  would expose it.

**Setup:** see [SETUP.md](SETUP.md). **Tests:** see [TESTING.md](TESTING.md).

## Layout

```
supabase/migrations/          6 ordered migrations = complete bootstrap from an empty schema
supabase/scanmark_bootstrap.sql  same, bundled for the SQL Editor (npm run db:bundle)
supabase/legacy-lovable-migrations/  previous app's migrations, kept for reference only (not applied)
src/lib/student.functions.ts  server functions: activation, student sign-in, claim, check-in, device change, reset
src/lib/staff.functions.ts    server functions: onboarding, sessions, approvals, roster, codes, exports, settings
src/lib/server/               server-only helpers (service client, rate limit, activation workflow)
src/lib/ledger-verify.ts      browser re-implementation of the ledger hashing (kept byte-identical; tested)
src/lib/export*.ts            CSV/XLSX export and CSV verification
src/routes/                   pages (see below)
tests/db, tests/unit          automated tests (real local PostgreSQL + unit tests)
```

## Pages

`/login` (`/auth` alias), `/activate`, `/checkin`, `/reset-password`, `/student`,
`/dashboard` (faculty), `/session/:id` (live QR), `/coordinator`, `/dean`, `/ledger`, `/verify`,
`/settings`, `/onboarding`. Every page re-checks access in the database; UI guards are only
convenience.

## Status

| Area | State |
| --- | --- |
| Database schema, RLS, grants, workflows, ledger | Implemented; covered by 79 database tests on real PostgreSQL 18 (incl. parallel-connection races) |
| Server functions & pages | Implemented; typecheck and production build pass; pages render without runtime errors in headless Chrome |
| Against your live Supabase project | **Not yet verified** — needs the SQL run, Auth URLs/SMTP configured and the service key set (SETUP.md) |
| Realtime live updates, email delivery, phone GPS prompts | Implemented; **not verified end-to-end** (need the live project, real email, HTTPS phones) |
| Student home, ledger explorer, verify page (record + CSV), dean tamper simulation | Implemented (optional extensions) |
| Notifications table/badge | Not implemented |
| Attendance corrections/revocations | Not implemented (`effective_attendance` view is the single place to add them) |

Optional legacy import of old `subject_code` enrolments: load rows into
`private.legacy_student_subjects` and run `select * from private.import_legacy_enrollments();`
(only unambiguous code+course+semester matches are imported; the rest are reported).
