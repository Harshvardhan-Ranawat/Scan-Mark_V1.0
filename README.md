# ScanMark — Blockchain-Inspired Dynamic QR Attendance System

**ScanMark** is a secure, tamper-evident classroom attendance application built with TanStack Start, React 19, and Supabase PostgreSQL. It prevents proxy attendance through server-timed 7-second rotating QR codes, cryptographic SHA-256 hash-chaining, single-device binding, and a multi-tier governance workflow.

**Live App**: [https://build-your-dreams-139.lovable.app](https://build-your-dreams-139.lovable.app)

---

## 🌟 Key Features

### 🔄 Dynamic 7-Second Rotating QR Code
- Faculty projects a live QR code during class.
- The QR code updates every 7 seconds synchronized with server time using HMAC SHA-256 tokens (`_token_for`).
- Prevents proxy attendance via photo/screenshot sharing.

### ⛓️ Cryptographic SHA-256 Immutable Ledger
- Every check-in record is added to a SHA-256 hash chain (`record_hash`, `prev_hash`, `block_no`, `ledger_index`).
- Includes a dedicated `ledger_blocks` table recording events: `genesis`, `checkin`, `session_finalized`, `session_approved`, `session_ratified`, `roster_enrolled`, `device_rebound`.
- Protected by PostgreSQL database triggers (`_ledger_immutable`) that prevent `UPDATE`, `DELETE`, or `TRUNCATE` operations on ledger blocks.
- Instant record verification via database functions (`verify_record`, `verify_chain`).

### 🏛️ Multi-Tier Governance & Approval Workflow
- **Role Hierarchy**: Student, Faculty, Program Coordinator, Dean.
- **Session Lifecycle**:
  1. **Faculty**: Starts a session (`open`) and ends it (`finalized`).
  2. **Program Coordinator**: Reviews and approves finalized sessions (`approved`).
  3. **Dean**: Ratifies approved sessions (`ratified`).
- DB triggers (`_guard_session_status`) ensure status changes occur exclusively through authorization workflow functions.

### 📱 Single Device Binding & Anti-Fraud Detection
- Student accounts are bound to a single physical device via SHA-256 token hashing (`token_hash`).
- Requesting a device change disables the previous device and requires Coordinator/Dean approval.
- Automated flagging engine detects and records suspicious activity (e.g., multiple student check-ins from the same physical device in a single session).

### 📋 Roster & Student Activation System
- Program Coordinators upload class rosters via CSV (`import_roster`).
- Auto-generates unique 8-character activation codes per student.
- One-time student activation flow (`/activate`) configures user credentials and device bindings securely via TanStack Server Functions.

---

## 🛠️ Technology Stack

- **Frontend**: React 19, TypeScript, TanStack Start (SSR + Server Functions), TanStack Router, TanStack Query, Tailwind CSS v4, Lucide Icons, Shadcn UI, Sonner.
- **Backend & Database**: Supabase (PostgreSQL), Supabase Auth, Row Level Security (RLS) policies, PL/pgSQL database functions using `pgcrypto`.
- **Build System**: Vite, Nitro, Bun / Node.js.

---

## 📁 Repository Structure

```
build-your-dreams-139/
├── src/
│   ├── components/       # UI components & status badges
│   ├── lib/
│   │   ├── activate.functions.ts # Server function for student activation
│   │   ├── device.ts    # Device token generation & storage
│   │   ├── format.ts    # Date, time, and CSV formatting helpers
│   │   └── roles.ts     # User role checking queries
│   └── routes/
│       ├── __root.tsx            # App root, providers, and HTML shell
│       ├── index.tsx             # Public landing page
│       ├── activate.tsx          # Student activation page
│       ├── auth.tsx              # Staff login & role requests
│       ├── checkin.tsx           # Student QR check-in page
│       └── _authenticated/
│           ├── dashboard.tsx     # Faculty / Coordinator / Dean dashboard
│           ├── session.$id.tsx   # Live session projector & QR timer
│           ├── roster.tsx        # Student roster upload & activation codes
│           └── devices.tsx       # Device rebind requests & security flags log
├── supabase/
│   └── migrations/               # PostgreSQL schema, RLS, functions & triggers
├── AGENTS.md                     # Agent constraints & stack rules
└── roadmap.md                    # Project development roadmap & task checklist
```

---

## 🚀 Getting Started Locally

### Prerequisites
- **Node.js**: v18 or higher (or **Bun**)
- **npm** or **bun**

### Installation

1. **Clone the repository**:
   ```bash
   git clone <repository-url>
   cd build-your-dreams-139
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Environment Setup**:
   Ensure `.env` contains your Supabase configuration:
   ```env
   VITE_SUPABASE_URL=your_supabase_url
   VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
   SUPABASE_SERVICE_ROLE_KEY=your_supabase_service_role_key
   ```

4. **Run Development Server**:
   ```bash
   npm run dev
   ```

5. **Build for Production**:
   ```bash
   npm run build
   ```

---

## 🗺️ Project Roadmap Status

- [x] **Phase 1**: Role system, Roster CSV upload, activation codes, dynamic 7s QR code sessions, check-in proofing.
- [x] **Phase 2**: Single-device binding, rebind request workflow, anti-fraud flags log.
- [x] **Phase 3**: Immutable `ledger_blocks` table, block signing, tamper-guard triggers, multi-tier approval workflow.
- [x] **Phase 4**: Notification panels, ledger explorer, instant record verification, CSV export.
- [ ] **Phase 5**: Correction/revocation ledger blocks, enhanced student dashboard analytics, optional GPS feature flag.
