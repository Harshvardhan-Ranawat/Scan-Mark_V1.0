/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed JSON results in assertions */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { inject } from "vitest";

export type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;
export type ApiRole = "anon" | "authenticated" | "service_role";

export const sha = (v: string) => createHash("sha256").update(v).digest("hex");
export const newDeviceHash = () => sha(randomBytes(32).toString("hex"));

let counter = 0;

/** A fresh, isolated database cloned from the migrated template. */
export async function openTestDb() {
  const port = inject("pgPort");
  const name = `t_${process.pid}_${Date.now()}_${counter++}`;
  const admin = postgres({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "postgres",
    database: "postgres",
    onnotice: () => {},
  });
  await admin.unsafe(`create database ${name} template scanmark_template`);
  await admin.end();
  const setup = postgres({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "postgres",
    database: name,
    onnotice: () => {},
  });
  // Most fixtures activate students with class codes; the anti-proxy default (off) is covered
  // explicitly in activation.test.ts.
  await setup`update public.app_settings set allow_class_code_activation = true`;
  await setup.end();
  const sql = postgres({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "postgres",
    database: name,
    max: 12,
    onnotice: () => {},
  });
  return new TestDb(sql);
}

export class TestDb {
  constructor(public sql: Sql) {}

  close() {
    return this.sql.end();
  }

  /** Run fn inside a transaction as an API role, with PostgREST-style JWT claims. */
  as<T>(role: ApiRole, userId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.sql.begin(async (tx) => {
      const claims = JSON.stringify(userId ? { sub: userId, role } : { role });
      await tx`select set_config('request.jwt.claims', ${claims}, true)`;
      await tx.unsafe(`set local role ${role}`);
      return fn(tx);
    }) as Promise<T>;
  }

  user<T>(userId: string, fn: (tx: Tx) => Promise<T>) {
    return this.as("authenticated", userId, fn);
  }

  service<T>(fn: (tx: Tx) => Promise<T>) {
    return this.as("service_role", null, fn);
  }

  anon<T>(fn: (tx: Tx) => Promise<T>) {
    return this.as("anon", null, fn);
  }

  async createAuthUser(opts: { email?: string; confirmed?: boolean; fullName?: string } = {}) {
    const email = opts.email ?? `${randomUUID()}@example.test`;
    const [row] = await this.sql`
      insert into auth.users (email, raw_user_meta_data, email_confirmed_at)
      values (${email}, ${this.sql.json({ full_name: opts.fullName ?? "Test User" })}, ${opts.confirmed === false ? null : new Date()})
      returning id`;
    return row!.id as string;
  }

  async grant(userId: string, role: "faculty" | "coordinator" | "dean" | "student") {
    await this
      .sql`insert into public.user_roles (user_id, role) values (${userId}, ${role}) on conflict do nothing`;
  }

  /** A programme coordinator (coordinator + faculty) for DFIS, CS or AIDS. */
  async coordinator(programme: "DFIS" | "CS" | "AIDS") {
    const id = await this.createAuthUser({ fullName: `Coordinator ${programme}` });
    await this.grant(id, "faculty");
    await this.grant(id, "coordinator");
    await this
      .sql`insert into public.coordinator_assignments (programme_code, user_id) values (${programme}, ${id})`;
    return id;
  }

  async staff(role: "faculty" | "dean") {
    const id = await this.createAuthUser({ fullName: `Test ${role}` });
    await this.grant(id, role);
    return id;
  }

  /** Shift the database clock (private.clock) by the given number of seconds from real time. */
  async setClockOffset(seconds: number) {
    await this.sql`
      insert into private.clock_offset (id, offset_interval) values (true, make_interval(secs => ${seconds}))
      on conflict (id) do update set offset_interval = excluded.offset_interval`;
  }

  /** Align the clock so "now" is `into` seconds into a QR window. Returns the offset used. */
  async alignToWindow(into: number, extraWindows = 0) {
    const now = Date.now() / 1000;
    const base = (Math.floor(now / 7) + 2 + extraWindows) * 7 + into;
    const offset = base - now;
    await this.setClockOffset(offset);
    return offset;
  }

  async subject(
    teacherId: string,
    overrides: Partial<{ name: string; code: string; course: string; semester: string }> = {},
  ) {
    const code = overrides.code ?? `CS${Math.floor(Math.random() * 1e6)}`;
    const [row] = await this.user(
      teacherId,
      (tx) => tx`
      insert into public.subjects (teacher_id, name, code, course, semester)
      values (${teacherId}, ${overrides.name ?? "Data Structures"}, ${code}, ${overrides.course ?? "B.Tech CSE"}, ${overrides.semester ?? "3"})
      returning id, code`,
    );
    return row as { id: string; code: string };
  }

  async subjectCode(teacherId: string, subjectId: string, hours = 168) {
    const [row] = await this.user(
      teacherId,
      (tx) => tx`select public.create_subject_activation_code(${subjectId}, ${hours}) as r`,
    );
    return row!.r as { id: string; code: string; expires_at: string };
  }

  /** Full activation through the server-side DB workflow using a teacher code. */
  async activatedStudent(opts: {
    teacherId: string;
    subjectId: string;
    enrollment?: string;
    name?: string;
    deviceHash?: string;
  }) {
    const { code } = await this.subjectCode(opts.teacherId, opts.subjectId);
    const enrollment = opts.enrollment ?? `ENR${Math.floor(Math.random() * 1e9)}`;
    const userId = await this.createAuthUser({
      email: `${randomUUID()}@students.scanmark.invalid`,
    });
    const deviceHash = opts.deviceHash ?? newDeviceHash();
    const [row] = await this.service(
      (tx) => tx`
      select public.activation_finalize(${userId}, ${enrollment}, ${code}, ${opts.name ?? "Asha Verma"}, 'B.Tech CSE', '3', ${deviceHash}, ${sha("ua")}) as r`,
    );
    const r = row!.r as { ok: boolean; student_id: string; code?: string };
    if (!r.ok) throw new Error(`activation failed: ${JSON.stringify(r)}`);
    return { userId, studentId: r.student_id, enrollment: enrollment.toUpperCase(), deviceHash };
  }

  async startSession(
    teacherId: string,
    subjectId: string,
    minutes: number | null = 60,
    lat: number | null = null,
    lng: number | null = null,
    accuracy: number | null = lat === null ? null : 10,
  ) {
    const [row] = await this.user(
      teacherId,
      (tx) =>
        tx`select public.start_session(${subjectId}, ${minutes}, ${lat}, ${lng}, ${accuracy}) as id`,
    );
    return row!.id as string;
  }

  /** The QR token for the current (or offset) window, computed as the server does. */
  async qrToken(sessionId: string, windowDelta = 0) {
    const [row] = await this.sql`
      select private.qr_token(s.session_id, s.secret, private.qr_window(private.clock()) + ${windowDelta}) as t
      from private.session_secrets s where s.session_id = ${sessionId}`;
    return row!.t as string;
  }

  async claim(sessionId: string, token?: string) {
    const t = token ?? (await this.qrToken(sessionId));
    const [row] = await this.service(
      (tx) => tx`select public.claim_checkin(${sessionId}, ${t}) as r`,
    );
    return row!.r as { ok: boolean; claim?: string; code?: string };
  }

  async checkIn(
    userId: string,
    sessionId: string,
    claim: string,
    deviceHash: string,
    lat: number | null = null,
    lng: number | null = null,
  ) {
    const [row] = await this.service(
      (tx) => tx`
      select public.check_in(${userId}, ${sessionId}, ${claim}, ${deviceHash}, ${lat}, ${lng}, ${null}) as r`,
    );
    return row!.r as Record<string, any>;
  }

  async count(table: string, where = "true") {
    const [row] = await this.sql.unsafe(`select count(*)::int as n from ${table} where ${where}`);
    return row!.n as number;
  }
}

export async function expectPgError(p: Promise<unknown>, pattern: RegExp) {
  try {
    await p;
  } catch (e) {
    const msg = (e as Error).message;
    if (!pattern.test(msg)) throw new Error(`Expected error matching ${pattern}, got: ${msg}`);
    return msg;
  }
  throw new Error(`Expected error matching ${pattern}, but the call succeeded`);
}
