# Testing

```
npm test            # everything
npm run test:db     # database tests only
npm run test:unit   # unit tests only
npm run typecheck
```

The database tests start a throw-away **real PostgreSQL 18** (`embedded-postgres`, downloaded by
npm), load a small stand-in for Supabase's `auth` schema and API roles
(`tests/db/supabase-shim.sql`, including Supabase's default grants), apply every migration, and
give each test file its own database cloned from that template. Tests switch between
`anon`/`authenticated`/`service_role` with PostgREST-style JWT claims, and use
`private.clock_offset` to move server time.

Acceptance coverage (spec section 14):

| | Where |
| --- | --- |
| A roles & staff requests, no self-promotion | `tests/db/roles.test.ts` |
| B activation, codes (reuse/expiry/revocation/owned enrollment) | `tests/db/activation.test.ts`, `tests/unit/activation.test.ts` (Auth partial-failure compensation) |
| C automatic student details / no Switch Account | manual (browser) — see SETUP.md §7 |
| D QR current/previous/older windows, claim and session expiry | `tests/db/checkin.test.ts` |
| E read-back, simulated persistence failure → no success, no orphan block | `tests/db/checkin.test.ts` |
| F parallel duplicate check-ins; parallel End vs check-ins; parallel starts | `tests/db/lifecycle.test.ts` |
| G live update in another browser | manual; DB part (present after finalize→approve→ratify, CSV) in `lifecycle.test.ts` |
| H device binding, rebind, flags survive rejection | `tests/db/checkin.test.ts` |
| I GPS off/on, radius boundary, 4-decimal storage, CSV coordinates | `tests/db/checkin.test.ts`, `tests/unit/export.test.ts`; browser prompts manual |
| J RLS for every role + privilege audit | `tests/db/ledger-rls.test.ts`, `tests/db/roles.test.ts` |
| K immutability, chain/record verification, tamper on isolated copy | `tests/db/ledger-rls.test.ts`, `tests/db/js-parity.test.ts` |
| L full workflow with real accounts | manual — SETUP.md §7 |
| M password recovery email | manual — requires SMTP |
| N boundaries: duration 4/5/480/481, windows, rate limit 10/11, radius, rebind count, 74% vs 75% | `checkin`, `lifecycle`, `rate-limit` tests |
