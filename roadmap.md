# Roadmap (blockchain attendance upgrade)

## Current attendance fixes
- [x] Remove account switching from scans; load registered student and device from stored session and database, otherwise open activation.
- [x] Live dashboard/session updates and signed-in owner name/designation.
- [x] Persist attendance before showing success, preserve present status after ending, and show location failures clearly.
- [x] Run regression tests and verify signed-in attendance flow.

## Phase 1 (sections 1–5)
- [x] Roles (student, faculty, coordinator, dean) + has_role
- [x] Roster CSV upload, activation codes, /activate
- [x] Subjects with course/semester, enrollment via roster
- [x] Sessions: status badges, one open per subject, 60-min auto-expire, 7s server-timed QR
- [x] /checkin: signed-in student, one button, hash-chained proof + Verify, attendance %
- [x] Present + absent lists

## Phase 2 (section 6)
- [x] Device binding, re-bind requests, coordinator approval, flags
- [x] Manual Test Scenario: Device Binding Enforcement Across Devices
  - 1. Activate student account on Device A (Browser 1 / Standard window).
  - 2. Attempt check-in as that same student from Device B (Incognito / Different browser with a different device token).
  - 3. Expected Result: Check-in is blocked server-side with "This device is not verified for your account. Request approval from your program coordinator.", and a security flag (`unverified_device`) is recorded in `device_flags` for the Program Coordinator/Dean. Re-bind request workflow is surfaced on UI.
  - 4. Submit rebind request on Device B -> verify check-in status shows "Device change pending approval".
  - 5. Coordinator approves rebind request in `/devices` -> Device B succeeds on check-in, Device A is now rejected.

## Phase 3 (sections 8–9) — done: approval workflow + ledger_blocks table (genesis, signed blocks, no-edit trigger)
## Phase 4 (sections 7, 10, 11): notifications panel, /ledger explorer, My records, verify records/CSV, dean tamper demo
## Phase 5 (sections 12–16)
- [ ] Corrections & revocation blocks
- [ ] Student dashboard (%, <75% warning, history, verify, device status)
- [ ] GPS feature flag + /settings
- [ ] Security: check-in rate limit, zod everywhere
- [ ] Pages: /login, coordinator & dean dashboards, /verify, seed data

- [x] Show signed-in teacher name/profile on dashboard
- [x] CSV export: clear name + enrollment columns, plus GPS
