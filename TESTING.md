# Testing & Verification Guide

## Device Binding Enforcement & Security Test Scenarios

### Test Scenario: Multi-Device Check-in Verification & Rebind Workflow

**Objective**: Verify that device binding is strictly enforced on the server side at check-in time, preventing unauthorized check-ins from unverified devices while providing a clear rebind request workflow for legitimate device changes.

#### Pre-requisites:
1. Program Coordinator / Dean account created.
2. Active class session created and open.
3. Target student enrollment number (e.g., `2026-CS-001`).

---

#### Step 1: Account Activation on Device A (Primary Device)
- **Action**: Open standard browser window (Device A).
- **Navigate**: `/activate`.
- **Inputs**: Name, Stream, Semester, Enrollment Number (`2026-CS-001`), Class Activation Code, and Password.
- **Expected Result**: Account activated successfully. SHA-256 hash of Device A's unique token is generated and bound in `student_devices` with `active = true`.

#### Step 2: Sign In & Check-in Attempt on Device A
- **Action**: Access check-in link `/checkin?s=<session_id>&t=<token>` on Device A.
- **Click**: "Mark Present".
- **Expected Result**: Check-in succeeds. Attendance record created and SHA-256 block added to the immutable ledger.

---

#### Step 3: Sign In on Device B (Unverified Device / Incognito Window)
- **Action**: Open Incognito / Private window or a second browser (Device B, simulating a different phone or device).
- **Navigate**: `/checkin?s=<session_id>&t=<token>`.
- **Sign In**: Credentials for `2026-CS-001`.
- **Expected Result**: Device B has a distinct device token in `localStorage`. The server detects that Device B's token hash does not match Device A's active bound hash.

#### Step 4: Check-in Block & Flag Logging
- **Action**: Attempt to check in from Device B.
- **Expected Server Result**:
  - `check_in` RPC rejects attendance creation **before** any ledger block is created.
  - Exception thrown: `"This device is not verified for your account. Request approval from your program coordinator."`
  - A security flag (`kind = 'unverified_device'`) is automatically written to `device_flags` table containing `student_id`, `session_id`, attempted device fingerprint hash, and timestamp.
- **Expected UI Result**:
  - UI displays: `"This device is not verified for your account. Request approval from your program coordinator."`
  - Rebind request form is surfaced with a reason textarea field.

---

#### Step 5: Submit Rebind Request from Device B
- **Action**: On Device B, enter reason: `"Lost my primary phone, using temporary replacement."` and click **"Request Device Change Approval"**.
- **Expected Result**:
  - `request_rebind` RPC executes and inserts record in `rebind_requests` with `status = 'pending'`.
  - UI updates immediately to display status badge: `"Device change pending approval"` with explanation that check-in remains blocked until coordinator approves.

#### Step 6: Verify Pending Block State on Check-in Attempt
- **Action**: On Device B while request is pending, attempt check-in again.
- **Expected Result**: Server rejects with `"Device change pending approval"`. Flag logged in `device_flags`.

---

#### Step 7: Coordinator Approval in `/devices` Dashboard
- **Action**: Sign in as Program Coordinator / Dean in a separate window and navigate to `/devices`.
- **Expected Result**:
  - Under **Phone change requests**, student `2026-CS-001`'s request is visible with reason `"Lost my primary phone..."`.
  - Under **Flags**, the unverified check-in attempts from Device B are logged with timestamp and subject details.
- **Action**: Click **"Approve"** on the rebind request.
- **Expected Result**: `decide_rebind` RPC deactivates Device A (`active = false`, `revoked_at = now()`) and activates Device B (`active = true`).

---

#### Step 8: Retry Check-in on Device B Post-Approval
- **Action**: On Device B, refresh or click **"Mark Present"**.
- **Expected Result**: Check-in succeeds! Block created on ledger for `2026-CS-001`.

#### Step 9: Verify Device A (Old Device) is Now Blocked
- **Action**: Attempt check-in from Device A (old device).
- **Expected Result**: Check-in is blocked on Device A as its binding was revoked upon approval of Device B.
