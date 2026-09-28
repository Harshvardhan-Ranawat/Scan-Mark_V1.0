# Roadmap (blockchain attendance upgrade)

## Phase 1 (sections 1–5)
- [x] Roles (student, faculty, coordinator, dean) + has_role
- [x] Roster CSV upload, activation codes, /activate
- [x] Subjects with course/semester, enrollment via roster
- [x] Sessions: status badges, one open per subject, 60-min auto-expire, 7s server-timed QR
- [x] /checkin: signed-in student, one button, hash-chained proof + Verify, attendance %
- [x] Present + absent lists

## Phase 2 (section 6)
- [x] Device binding, re-bind requests, coordinator approval, flags

## Phase 3 (sections 8–9) — in progress: approval workflow + ledger_blocks table (genesis, signed blocks, no-edit trigger)
## Phase 4 (sections 7, 10, 11): notifications panel, /ledger explorer, My records, verify records/CSV, dean tamper demo
## Phase 5 (sections 12–16)
- [ ] Corrections & revocation blocks
- [ ] Student dashboard (%, <75% warning, history, verify, device status)
- [ ] GPS feature flag + /settings
- [ ] Security: check-in rate limit, zod everywhere
- [ ] Pages: /login, coordinator & dean dashboards, /verify, seed data
