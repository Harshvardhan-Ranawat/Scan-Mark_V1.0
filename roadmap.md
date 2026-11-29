# Roadmap

Done (rebuild on own Supabase project): roles & staff onboarding, activation (roster + teacher
codes), rotating QR + claims, atomic check-in, device binding & rebind, GPS feature flag,
session lifecycle with signed ledger blocks, effective attendance, exports (CSV/XLSX), ledger
explorer, record & CSV verification, dean tamper simulation, student home.

Next:
- [ ] Run SETUP.md against the live project and complete the manual test plan (§7)
- [ ] Notifications (table, server-generated events, unread badge, Realtime)
- [ ] Attendance corrections/revocations (append-only table + ledger blocks, folded into `effective_attendance`)
