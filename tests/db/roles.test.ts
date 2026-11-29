/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed JSON results in assertions */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectPgError, openTestDb, type TestDb } from "./helpers";

let db: TestDb;
beforeAll(async () => {
  db = await openTestDb();
});
afterAll(async () => {
  await db.close();
});

const roles = async (uid: string) =>
  (await db.sql`select role from public.user_roles where user_id = ${uid} order by role`).map(
    (r) => r.role as string,
  );

describe("A. staff roles (faculty and dean, both approved by a dean)", () => {
  const request = async (uid: string, role: string) =>
    (
      await db.user(
        uid,
        (tx) => tx`select public.request_staff_access(${role}::public.app_role) as r`,
      )
    )[0]!.r as Record<string, any>;

  it("faculty sign-up is only a request: nothing is granted until a dean approves", async () => {
    const unconfirmed = await db.createAuthUser({ confirmed: false });
    expect(await request(unconfirmed, "faculty")).toMatchObject({
      ok: false,
      code: "email_unconfirmed",
    });

    const u = await db.createAuthUser();
    expect(await request(u, "faculty")).toMatchObject({
      ok: true,
      status: "pending",
      role: "faculty",
    });
    expect(await roles(u)).toEqual([]);
    // Asking again returns the same pending request.
    expect(await request(u, "dean")).toMatchObject({ status: "pending", role: "faculty" });
    expect(await db.count("public.role_requests", `user_id = '${u}' and status = 'pending'`)).toBe(
      1,
    );

    const dean = await db.staff("dean");
    const [req] =
      await db.sql`select id from public.role_requests where user_id = ${u} and status = 'pending'`;
    await db.user(dean, (tx) => tx`select public.decide_role_request(${req!.id}, true)`);
    expect(await roles(u)).toEqual(["faculty"]);
    expect(await request(u, "faculty")).toMatchObject({ ok: true, status: "granted" });
  });

  it("programme coordinators: one per programme, approved by the dean, with faculty powers", async () => {
    const coord = async (uid: string, programme: string | null) =>
      (
        await db.user(
          uid,
          (tx) => tx`select public.request_staff_access('coordinator', ${programme}) as r`,
        )
      )[0]!.r as Record<string, any>;
    const dean = await db.staff("dean");
    const a = await db.createAuthUser();
    expect(await coord(a, null)).toMatchObject({ ok: false, code: "invalid_programme" });
    const pending = await coord(a, "AIDS");
    expect(pending).toMatchObject({
      ok: true,
      status: "pending",
      role: "coordinator",
      programme: "M.Tech AIDS",
    });
    // A second claimant is refused while the first request is waiting.
    const b = await db.createAuthUser();
    expect(await coord(b, "AIDS")).toMatchObject({
      ok: false,
      code: "programme_taken",
      message: "Programme coordinator for M.Tech AIDS is already assigned.",
    });
    await db.user(
      dean,
      (tx) => tx`select public.decide_role_request(${pending["request_id"]}, true)`,
    );
    expect(await roles(a)).toEqual(["faculty", "coordinator"]);
    const [assigned] =
      await db.sql`select programme_code from public.coordinator_assignments where user_id = ${a}`;
    expect(assigned!.programme_code).toBe("AIDS");
    expect(await coord(b, "AIDS")).toMatchObject({ ok: false, code: "programme_taken" });
    expect(await coord(a, "AIDS")).toMatchObject({ ok: true, status: "granted" });
    // The database itself refuses a second coordinator for the same programme.
    await expectPgError(
      db.sql`insert into public.coordinator_assignments (programme_code, user_id) values ('AIDS', ${b})`,
      /duplicate key/,
    );
  });

  it("enforces the staff email domain allowlist when configured", async () => {
    await db.sql`update public.app_settings set staff_email_domains = '{nfsu.ac.in}'`;
    const outsider = await db.createAuthUser({ email: "x@gmail.com" });
    expect(await request(outsider, "faculty")).toMatchObject({
      ok: false,
      code: "domain_not_allowed",
    });
    const insider = await db.createAuthUser({ email: "prof@nfsu.ac.in" });
    expect(await request(insider, "faculty")).toMatchObject({ ok: true, status: "pending" });
    await db.sql`update public.app_settings set staff_email_domains = '{}'`;
  });

  it("only a dean decides, never their own request, and never twice", async () => {
    const dean = await db.staff("dean");
    const faculty = await db.staff("faculty");
    const u = await db.createAuthUser();
    const id = (await request(u, "dean"))["request_id"] as string;
    await expectPgError(
      db.user(faculty, (tx) => tx`select public.decide_role_request(${id}, true)`),
      /Only a dean/,
    );
    await expectPgError(
      db.user(u, (tx) => tx`select public.decide_role_request(${id}, true)`),
      /Only a dean/,
    );
    await db.user(dean, (tx) => tx`select public.decide_role_request(${id}, true)`);
    expect(await roles(u)).toEqual(["dean"]);
    await expectPgError(
      db.user(dean, (tx) => tx`select public.decide_role_request(${id}, false)`),
      /already approved/,
    );

    const dean2 = await db.createAuthUser();
    await db.grant(dean2, "dean");
    const [own] =
      await db.sql`insert into public.role_requests (user_id, email, requested_role) values (${dean2}, 'd2@x', 'faculty') returning id`;
    await expectPgError(
      db.user(dean2, (tx) => tx`select public.decide_role_request(${own!.id}, true)`),
      /your own request/,
    );
  });

  it("nobody can write user_roles or role_requests directly", async () => {
    const faculty = await db.staff("faculty");
    const dean = await db.staff("dean");
    for (const uid of [faculty, dean]) {
      await expectPgError(
        db.user(
          uid,
          (tx) => tx`insert into public.user_roles (user_id, role) values (${uid}, 'dean')`,
        ),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`update public.user_roles set role = 'dean' where user_id = ${uid}`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`delete from public.user_roles`),
        /permission denied/,
      );
      await expectPgError(
        db.user(uid, (tx) => tx`update public.role_requests set status = 'approved'`),
        /permission denied/,
      );
    }
    await expectPgError(
      db.anon((tx) => tx`select * from public.user_roles`),
      /permission denied/,
    );
  });

  it("first dean bootstrap is a one-time admin action", async () => {
    const fresh = await openTestDb();
    try {
      const u = await fresh.createAuthUser();
      await expectPgError(
        fresh.user(u, (tx) => tx`select private.bootstrap_first_dean(${u})`),
        /permission denied/,
      );
      await fresh.sql`select private.bootstrap_first_dean(${u})`;
      const u2 = await fresh.createAuthUser();
      await expectPgError(fresh.sql`select private.bootstrap_first_dean(${u2})`, /already exists/);
    } finally {
      await fresh.close();
    }
  });

  it("student and staff roles never mix", async () => {
    const f = await db.staff("faculty");
    await expectPgError(
      db.sql`insert into public.user_roles (user_id, role) values (${f}, 'student')`,
      /staff account cannot also be a student/,
    );
  });

  it("settings are dean-only", async () => {
    const faculty = await db.staff("faculty");
    await expectPgError(
      db.user(
        faculty,
        (tx) => tx`select public.update_settings(true, 150, 'Asia/Kolkata', 60, 10, '{}')`,
      ),
      /Only a dean/,
    );
    const dean = await db.staff("dean");
    await expectPgError(
      db.user(
        dean,
        (tx) => tx`select public.update_settings(true, 150, 'Mars/Base', 60, 10, '{}')`,
      ),
      /Unknown time zone/,
    );
    await expectPgError(
      db.user(
        dean,
        (tx) => tx`select public.update_settings(true, 2, 'Asia/Kolkata', 60, 10, '{}')`,
      ),
      /check constraint/,
    );
  });
});

describe("J. privilege audit", () => {
  it("anon can execute only checkin_info and holds no table privileges", async () => {
    const fns = await db.sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE') order by 1`;
    expect(fns.map((f) => f.proname)).toEqual(["checkin_info"]);
    const tables = await db.sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'v')
        and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('anon', c.oid, 'INSERT')
          or has_table_privilege('anon', c.oid, 'UPDATE') or has_table_privilege('anon', c.oid, 'DELETE'))`;
    expect(tables).toEqual([]);
  });

  it("authenticated cannot execute server-only workflow functions", async () => {
    for (const fn of [
      "check_in",
      "claim_checkin",
      "activation_precheck",
      "activation_finalize",
      "request_rebind",
      "rate_limit_hit",
      "student_login_user",
      "device_hint",
      "consume_student_reset_code",
      "activation_orphan",
    ]) {
      const [r] = await db.sql`
        select bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) as can
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = ${fn}`;
      expect(r!.can, fn).toBe(false);
    }
  });

  it("authenticated has no write privilege on any public table except subjects", async () => {
    const rows = await db.sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and (has_table_privilege('authenticated', c.oid, 'INSERT') or has_table_privilege('authenticated', c.oid, 'UPDATE')
          or has_table_privilege('authenticated', c.oid, 'DELETE') or has_table_privilege('authenticated', c.oid, 'TRUNCATE')
          or exists (select 1 from information_schema.column_privileges cp where cp.table_schema = 'public'
                     and cp.table_name = c.relname and cp.grantee = 'authenticated' and cp.privilege_type in ('INSERT', 'UPDATE')))
      order by 1`;
    expect(rows.map((r) => r.relname)).toEqual(["subjects"]);
  });

  it("private schema is unusable by API roles", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [r] = await db.sql`select has_schema_privilege(${role}, 'private', 'USAGE') as u`;
      expect(r!.u, role).toBe(false);
    }
  });

  it("every public table has RLS enabled", async () => {
    const rows = await db.sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`;
    expect(rows).toEqual([]);
  });
});

describe("J. service_role is read-only on tables", () => {
  it("has no table write privileges at all", async () => {
    const rows = await db.sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and (has_table_privilege('service_role', c.oid, 'INSERT') or has_table_privilege('service_role', c.oid, 'UPDATE')
          or has_table_privilege('service_role', c.oid, 'DELETE') or has_table_privilege('service_role', c.oid, 'TRUNCATE'))`;
    expect(rows).toEqual([]);
  });
});

describe("dean setup code (server-only grant)", () => {
  it("grants dean to a confirmed staff login, resolves its pending dean request, and is server-only", async () => {
    const u = await db.createAuthUser();
    await db.user(u, (tx) => tx`select public.request_staff_access('dean')`);
    await expectPgError(
      db.user(u, (tx) => tx`select public.grant_dean_via_setup_code(${u})`),
      /permission denied/,
    );
    const [r] = await db.service((tx) => tx`select public.grant_dean_via_setup_code(${u}) as r`);
    expect(r!.r).toEqual({ ok: true, role: "dean" });
    expect(await roles(u)).toEqual(["dean"]);
    expect(await db.count("public.role_requests", `user_id = '${u}' and status = 'pending'`)).toBe(
      0,
    );
  });

  it("refuses unconfirmed and student accounts", async () => {
    const unconfirmed = await db.createAuthUser({ confirmed: false });
    const [a] = await db.service(
      (tx) => tx`select public.grant_dean_via_setup_code(${unconfirmed}) as r`,
    );
    expect(a!.r).toMatchObject({ ok: false, code: "email_unconfirmed" });
    const f = await db.staff("faculty");
    const sub = await db.subject(f);
    const st = await db.activatedStudent({ teacherId: f, subjectId: sub.id });
    const [b] = await db.service(
      (tx) => tx`select public.grant_dean_via_setup_code(${st.userId}) as r`,
    );
    expect(b!.r).toMatchObject({ ok: false, code: "student_account" });
  });
});
