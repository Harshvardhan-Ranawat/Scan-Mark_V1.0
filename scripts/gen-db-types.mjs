// Generates src/integrations/supabase/types.ts from supabase/migrations by applying them to a
// throwaway local PostgreSQL (embedded-postgres) and introspecting the public schema.
// Output follows the `supabase gen types typescript` format, so once your Supabase project is
// linked you can switch to:  npx supabase gen types typescript --project-id <ref> > src/integrations/supabase/types.ts
//
// Usage: npm run db:types
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";

const root = process.cwd();
const OUT = join(root, "src", "integrations", "supabase", "types.ts");

const port = await new Promise((resolve) => {
  const s = createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const dir = mkdtempSync(join(tmpdir(), "scanmark-types-"));
const pg = new EmbeddedPostgres({
  databaseDir: dir,
  user: "postgres",
  password: "postgres",
  port,
  persistent: false,
  onLog: () => {},
  onError: () => {},
});
await pg.initialise();
await pg.start();
const sql = postgres({
  host: "127.0.0.1",
  port,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  onnotice: () => {},
});

try {
  await sql.unsafe(readFileSync(join(root, "tests", "db", "supabase-shim.sql"), "utf8"));
  for (const f of readdirSync(join(root, "supabase", "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    await sql.unsafe(readFileSync(join(root, "supabase", "migrations", f), "utf8"));
  }

  const enums = await sql`
    select t.typname, array_agg(e.enumlabel order by e.enumsortorder) as labels
    from pg_type t join pg_enum e on e.enumtypid = t.oid join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' group by t.typname order by t.typname`;
  const enumNames = new Set(enums.map((e) => e.typname));

  const tsType = (typname) => {
    if (typname.startsWith("_")) return `${tsType(typname.slice(1))}[]`;
    if (enumNames.has(typname)) return `Database["public"]["Enums"]["${typname}"]`;
    if (["int2", "int4", "int8", "float4", "float8", "numeric"].includes(typname)) return "number";
    if (typname === "bool") return "boolean";
    if (typname === "json" || typname === "jsonb") return "Json";
    if (typname === "void") return "undefined";
    return "string";
  };

  const relations = await sql`
    select c.oid, c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'v') order by c.relname`;
  const columnsOf = (oid) => sql`
    select a.attname, t.typname, a.attnotnull, (a.atthasdef or a.attidentity <> '' or a.attgenerated <> '') as has_default
    from pg_attribute a join pg_type t on t.oid = a.atttypid
    where a.attrelid = ${oid} and a.attnum > 0 and not a.attisdropped order by a.attname`;
  const fksOf = (oid) => sql`
    select con.conname,
      (select array_agg(a.attname order by k.ord) from unnest(con.conkey) with ordinality k(n, ord) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n) as cols,
      (select array_agg(a.attname order by k.ord) from unnest(con.confkey) with ordinality k(n, ord) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n) as refcols,
      rc.relname as refrel,
      exists (select 1 from pg_index i where i.indrelid = con.conrelid and i.indisunique and i.indpred is null
              and (select array_agg(x order by x) from unnest(i.indkey::int2[]) x) = (select array_agg(x order by x) from unnest(con.conkey) x)) as one_to_one
    from pg_constraint con join pg_class rc on rc.oid = con.confrelid join pg_namespace rn on rn.oid = rc.relnamespace
    where con.conrelid = ${oid} and con.contype = 'f' and rn.nspname = 'public' order by con.conname`;

  const ind = (n) => "  ".repeat(n);
  let tables = "";
  let views = "";
  for (const rel of relations) {
    const cols = await columnsOf(rel.oid);
    const isView = rel.relkind === "v";
    const row = cols
      .map(
        (c) =>
          `${ind(5)}${c.attname}: ${tsType(c.typname)}${!c.attnotnull || isView ? " | null" : ""}`,
      )
      .join("\n");
    if (isView) {
      views += `${ind(3)}${rel.relname}: {\n${ind(4)}Row: {\n${row}\n${ind(4)}}\n${ind(4)}Relationships: []\n${ind(3)}}\n`;
      continue;
    }
    const insert = cols
      .map(
        (c) =>
          `${ind(5)}${c.attname}${!c.attnotnull || c.has_default ? "?" : ""}: ${tsType(c.typname)}${!c.attnotnull ? " | null" : ""}`,
      )
      .join("\n");
    const update = cols
      .map((c) => `${ind(5)}${c.attname}?: ${tsType(c.typname)}${!c.attnotnull ? " | null" : ""}`)
      .join("\n");
    const fks = await fksOf(rel.oid);
    const relsTs =
      fks.length === 0
        ? "[]"
        : `[\n${fks.map((f) => `${ind(5)}{\n${ind(6)}foreignKeyName: "${f.conname}"\n${ind(6)}columns: [${f.cols.map((x) => `"${x}"`).join(", ")}]\n${ind(6)}isOneToOne: ${f.one_to_one}\n${ind(6)}referencedRelation: "${f.refrel}"\n${ind(6)}referencedColumns: [${f.refcols.map((x) => `"${x}"`).join(", ")}]\n${ind(5)}},`).join("\n")}\n${ind(4)}]`;
    tables += `${ind(3)}${rel.relname}: {\n${ind(4)}Row: {\n${row}\n${ind(4)}}\n${ind(4)}Insert: {\n${insert}\n${ind(4)}}\n${ind(4)}Update: {\n${update}\n${ind(4)}}\n${ind(4)}Relationships: ${relsTs}\n${ind(3)}}\n`;
  }

  // Only functions callable through the API (authenticated, anon or service_role).
  const fns = await sql`
    select p.proname, p.pronargs, p.pronargdefaults, p.proretset, rt.typname as rettype, rt.typtype as rettyptype,
           coalesce(p.proargnames, '{}') as argnames, coalesce(p.proargmodes::text[], '{}') as argmodes,
           (select array_agg(t.typname order by k.ord) from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) with ordinality k(oid, ord) join pg_type t on t.oid = k.oid) as argtypes,
           rt.typrelid
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_type rt on rt.oid = p.prorettype
    where n.nspname = 'public' and p.prokind = 'f'
      and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('service_role', p.oid, 'EXECUTE'))
      and rt.typname <> 'trigger'
    order by p.proname`;
  let functions = "";
  for (const f of fns) {
    const modes = f.argmodes.length ? f.argmodes : (f.argtypes?.map(() => "i") ?? []);
    const args = [];
    const outs = [];
    (f.argtypes ?? []).forEach((t, i) => {
      const m = modes[i] ?? "i";
      if (m === "i") args.push({ name: f.argnames[i], type: tsType(t) });
      if (m === "t" || m === "o") outs.push({ name: f.argnames[i], type: tsType(t) });
    });
    const firstOptional = args.length - f.pronargdefaults;
    const argTs =
      args.length === 0
        ? "never"
        : `{ ${args.map((a, i) => `${a.name}${i >= firstOptional ? "?" : ""}: ${a.type}`).join("; ")} }`;
    let ret;
    if (outs.length) {
      ret = `{\n${outs.map((o) => `${ind(6)}${o.name}: ${o.type}`).join("\n")}\n${ind(5)}}[]`;
    } else if (f.rettyptype === "c" && f.typrelid) {
      const cols = await sql`
        select a.attname, t.typname from pg_attribute a join pg_type t on t.oid = a.atttypid
        where a.attrelid = ${f.typrelid} and a.attnum > 0 and not a.attisdropped order by a.attname`;
      ret = `{\n${cols.map((c) => `${ind(6)}${c.attname}: ${tsType(c.typname)} | null`).join("\n")}\n${ind(5)}}${f.proretset ? "[]" : ""}`;
    } else {
      ret = `${tsType(f.rettype)}${f.proretset ? "[]" : ""}`;
    }
    functions += `${ind(3)}${f.proname}: {\n${ind(4)}Args: ${argTs}\n${ind(4)}Returns: ${ret}\n${ind(3)}}\n`;
  }

  const enumTs = enums
    .map((e) => `${ind(3)}${e.typname}: ${e.labels.map((l) => `"${l}"`).join(" | ")}`)
    .join("\n");
  const helpers = readFileSync(OUT, "utf8").replace(/\r/g, "");
  const tail = helpers.slice(
    helpers.indexOf("type DatabaseWithoutInternals"),
    helpers.indexOf("export const Constants"),
  );
  const constants = `export const Constants = {\n  public: {\n    Enums: {\n${enums.map((e) => `      ${e.typname}: [${e.labels.map((l) => `"${l}"`).join(", ")}],`).join("\n")}\n    },\n  },\n} as const\n`;

  const out = `// Generated by scripts/gen-db-types.mjs from supabase/migrations. Do not edit by hand.
export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "12"
  }
  public: {
    Tables: {
${tables}    }
    Views: {
${views}    }
    Functions: {
${functions}    }
    Enums: {
${enumTs}
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

${tail}${constants}`;
  writeFileSync(OUT, out);
  console.log(`Wrote ${OUT}`);
} finally {
  await sql.end();
  await pg.stop();
  rmSync(dir, { recursive: true, force: true });
}
