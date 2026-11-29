import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    pgPort: number;
  }
}

const MIGRATIONS = join(process.cwd(), "supabase", "migrations");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      srv.close(() =>
        typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port")),
      );
    });
  });
}

export default async function setup(project: TestProject) {
  const dir = mkdtempSync(join(tmpdir(), "scanmark-pg-"));
  const port = await freePort();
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

  const admin = postgres({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "postgres",
    database: "postgres",
    onnotice: () => {},
  });
  await admin.unsafe("create database scanmark_template");
  await admin.end();

  const tpl = postgres({
    host: "127.0.0.1",
    port,
    user: "postgres",
    password: "postgres",
    database: "scanmark_template",
    onnotice: () => {},
  });
  await tpl.unsafe(readFileSync(join(process.cwd(), "tests", "db", "supabase-shim.sql"), "utf8"));
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    try {
      await tpl.unsafe(readFileSync(join(MIGRATIONS, file), "utf8"));
    } catch (e) {
      const err = e as { message?: string; position?: string; where?: string };
      throw new Error(
        `Migration ${file} failed: ${err.message} (position ${err.position ?? "?"}) ${err.where ?? ""}`,
      );
    }
  }
  await tpl.end();

  project.provide("pgPort", port);

  return async () => {
    await pg.stop();
    rmSync(dir, { recursive: true, force: true });
  };
}
