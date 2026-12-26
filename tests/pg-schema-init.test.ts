import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { closePgPool, createPool } from "../src/db/index.ts";
import {
  buildIdempotentPgSchemaStatements,
  ensurePgSchema,
  isNonDestructivePgDdl,
  resetPgSchemaStateForTests,
  toIdempotentPgDdl,
} from "../src/db/init.ts";

describe("Render PostgreSQL schema initialization", () => {
  const savedEnv = {
    DATABASE_PATH: process.env.DATABASE_PATH,
    SQL_HOST: process.env.SQL_HOST,
    SQL_PORT: process.env.SQL_PORT,
    SQL_USER: process.env.SQL_USER,
    SQL_PASSWORD: process.env.SQL_PASSWORD,
    SQL_DB_NAME: process.env.SQL_DB_NAME,
    SQL_SSL: process.env.SQL_SSL,
    PGSSLMODE: process.env.PGSSLMODE,
  };

  beforeEach(() => {
    resetPgSchemaStateForTests();
  });

  afterEach(async () => {
    resetPgSchemaStateForTests();
    vi.restoreAllMocks();
    await closePgPool();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("generates all 15 Drizzle schema tables idempotently without legacy Supabase auth.users/public.profiles dependencies", async () => {
    const statements = await buildIdempotentPgSchemaStatements();
    const combined = statements.join("\n");

    const expectedTables = [
      "users",
      "restaurants",
      "dishes",
      "carts",
      "cart_items",
      "order_previews",
      "orders",
      "conversations",
      "conversation_messages",
      "oauth_tokens",
      "order_events",
      "user_preference_memory",
      "group_orders",
      "group_order_members",
      "group_order_items",
    ];

    for (const table of expectedTables) {
      expect(combined).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }

    // Must not depend on legacy Supabase schema or RLS policies
    expect(combined).not.toContain("auth.users");
    expect(combined).not.toContain("public.profiles");
    expect(combined).not.toContain("ENABLE ROW LEVEL SECURITY");

    // Must never contain destructive DDL
    for (const stmt of statements) {
      expect(isNonDestructivePgDdl(stmt)).toBe(true);
      expect(stmt).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE|UPDATE)\b/i);
    }

    // Foreign keys and indexes must be idempotent
    expect(combined).toContain("WHEN duplicate_object THEN NULL");
    expect(combined).toContain('CREATE INDEX IF NOT EXISTS "idx_dishes_restaurant"');
    expect(combined).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "idx_orders_unique_group"');
  });

  it("refuses destructive DDL in toIdempotentPgDdl", () => {
    expect(() => toIdempotentPgDdl('DROP TABLE "users";')).toThrow(/destructive/i);
    expect(() => toIdempotentPgDdl('TRUNCATE TABLE "orders";')).toThrow(/destructive/i);
    expect(() => toIdempotentPgDdl('ALTER TABLE "users" DROP COLUMN "email";')).toThrow(
      /destructive/i,
    );
  });

  it("runs DDL under a PostgreSQL advisory lock, caches readiness across restarts/calls, and releases lock cleanly", async () => {
    delete process.env.DATABASE_PATH;
    process.env.SQL_HOST = "dpg-example-a";
    process.env.SQL_USER = "twiggy_user";
    process.env.SQL_PASSWORD = "dummy_password_for_unit_test";
    process.env.SQL_DB_NAME = "twiggy_db";

    const executedQueries: string[] = [];
    const releaseMock = vi.fn();
    const fakeClient = {
      query: vi.fn(async (sqlText: string) => {
        executedQueries.push(sqlText);
        return { rows: [] };
      }),
      release: releaseMock,
    };

    const fakePool = {
      ending: false,
      ended: false,
      options: {},
      connect: vi.fn(async () => fakeClient),
      end: vi.fn(async () => {}),
      on: vi.fn(),
    } as unknown as Pool;

    global._postgresPool = fakePool;

    await ensurePgSchema();
    // Second call should reuse cached schema readiness without re-running DDL
    await ensurePgSchema();

    expect(fakePool.connect).toHaveBeenCalledTimes(1);
    expect(executedQueries[0]).toBe("SELECT pg_advisory_lock($1)");
    expect(executedQueries[executedQueries.length - 1]).toBe(
      "SELECT pg_advisory_unlock($1)",
    );
    const createTableIndices = executedQueries
      .map((q, idx) => (q.startsWith("CREATE TABLE IF NOT EXISTS") ? idx : -1))
      .filter((idx) => idx >= 0);
    const addFkIndices = executedQueries
      .map((q, idx) => (q.includes("ADD CONSTRAINT") ? idx : -1))
      .filter((idx) => idx >= 0);
    const createIndexIndices = executedQueries
      .map((q, idx) => (q.startsWith("CREATE ") && q.includes("INDEX IF NOT EXISTS") ? idx : -1))
      .filter((idx) => idx >= 0);

    expect(createTableIndices).toHaveLength(15);
    expect(addFkIndices).toHaveLength(21);
    expect(createIndexIndices).toHaveLength(19);
    expect(Math.max(...createTableIndices)).toBeLessThan(Math.min(...addFkIndices));
    expect(Math.max(...addFkIndices)).toBeLessThan(Math.min(...createIndexIndices));
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("resets cached readiness promise if schema creation fails so recovery is possible", async () => {
    delete process.env.DATABASE_PATH;
    process.env.SQL_HOST = "dpg-example-a";
    process.env.SQL_USER = "twiggy_user";
    process.env.SQL_PASSWORD = "dummy_password_for_unit_test";
    process.env.SQL_DB_NAME = "twiggy_db";

    const releaseMock = vi.fn();
    let failOnce = true;
    const fakeClient = {
      query: vi.fn(async (sqlText: string) => {
        if (failOnce && sqlText.includes("CREATE TABLE IF NOT EXISTS")) {
          failOnce = false;
          throw new Error("simulated boot error");
        }
        return { rows: [] };
      }),
      release: releaseMock,
    };

    global._postgresPool = {
      ending: false,
      ended: false,
      options: {},
      connect: vi.fn(async () => fakeClient),
      end: vi.fn(async () => {}),
      on: vi.fn(),
    } as unknown as Pool;

    await expect(ensurePgSchema()).rejects.toThrow("simulated boot error");
    // Must release advisory lock and client even when DDL throws
    expect(releaseMock).toHaveBeenCalledTimes(1);

    // Retry should succeed instead of remaining stuck on rejected promise
    await expect(ensurePgSchema()).resolves.toBeUndefined();
    expect(releaseMock).toHaveBeenCalledTimes(2);
  });

  it("skips DDL execution when all Drizzle schema tables, constraints, and indexes already exist", async () => {
    delete process.env.DATABASE_PATH;
    process.env.SQL_HOST = "/app/cloudsql/example";
    process.env.SQL_USER = "restricted_app_user";
    process.env.SQL_PASSWORD = "dummy_password_for_unit_test";
    process.env.SQL_DB_NAME = "twiggy_db";

    const statements = await buildIdempotentPgSchemaStatements();
    const tableNames: Array<{ table_name: string }> = [];
    const constraintNames: Array<{ conname: string }> = [];
    const indexNames: Array<{ indexname: string }> = [];

    for (const stmt of statements) {
      const t = stmt.match(/^CREATE TABLE IF NOT EXISTS "([^"]+)"/i);
      if (t) tableNames.push({ table_name: t[1] });
      const c = stmt.match(/ADD CONSTRAINT "([^"]+)"/i);
      if (c) constraintNames.push({ conname: c[1] });
      const idx = stmt.match(/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/i);
      if (idx) indexNames.push({ indexname: idx[1] });
    }

    const executedDdl: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sqlText: string) => {
        if (sqlText.includes("information_schema.tables")) {
          return { rows: tableNames };
        }
        if (sqlText.includes("pg_constraint")) {
          return { rows: constraintNames };
        }
        if (sqlText.includes("pg_indexes")) {
          return { rows: indexNames };
        }
        if (/^(CREATE|ALTER|DO)/i.test(sqlText.trim())) {
          executedDdl.push(sqlText);
          throw new Error("permission denied for schema public");
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    global._postgresPool = {
      ending: false,
      ended: false,
      options: {},
      connect: vi.fn(async () => fakeClient),
      end: vi.fn(async () => {}),
      on: vi.fn(),
    } as unknown as Pool;

    await expect(ensurePgSchema()).resolves.toBeUndefined();
    expect(executedDdl).toEqual([]);
  });

  it("supports Render internal plain TCP and automatic TLS for external .render.com hosts", async () => {
    delete process.env.DATABASE_PATH;
    delete process.env.SQL_SSL;
    delete process.env.PGSSLMODE;
    process.env.SQL_USER = "twiggy_user";
    process.env.SQL_PASSWORD = "dummy_password_for_unit_test";
    process.env.SQL_DB_NAME = "twiggy_db";

    process.env.SQL_HOST = "dpg-internal-a";
    const internalPool = createPool();
    expect(internalPool.options.host).toBe("dpg-internal-a");
    expect(internalPool.options.ssl).toBeUndefined();
    await closePgPool();

    process.env.SQL_HOST = "dpg-external-a.oregon-postgres.render.com";
    const externalPool = createPool();
    expect(externalPool.options.host).toBe("dpg-external-a.oregon-postgres.render.com");
    expect(externalPool.options.ssl).toEqual({ rejectUnauthorized: false });
  });

  it("verifies server startup awaits initializeDatabase before accepting requests and catalog seeding waits for schema", () => {
    const serverTs = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf-8");
    const serverDbTs = fs.readFileSync(
      path.resolve(process.cwd(), "server", "db.ts"),
      "utf-8",
    );

    const initIdx = serverTs.indexOf("await initializeDatabase()");
    const createAppIdx = serverTs.indexOf("createApiApp()");
    const listenIdx = serverTs.indexOf(".listen(");
    expect(initIdx).toBeGreaterThan(-1);
    expect(createAppIdx).toBeGreaterThan(initIdx);
    expect(listenIdx).toBeGreaterThan(createAppIdx);

    const schemaIdx = serverDbTs.indexOf("await ensurePgSchema()", serverDbTs.indexOf("initializeDatabase"));
    const seedIdx = serverDbTs.indexOf("await ensurePgCatalogSeeded()", serverDbTs.indexOf("initializeDatabase"));
    expect(schemaIdx).toBeGreaterThan(-1);
    expect(seedIdx).toBeGreaterThan(schemaIdx);
  });

  it("executes schema DDL before catalog count/seed queries at runtime via initializeDatabase()", async () => {
    delete process.env.DATABASE_PATH;
    process.env.SQL_HOST = "dpg-example-a";
    process.env.SQL_USER = "twiggy_user";
    process.env.SQL_PASSWORD = "dummy_password_for_unit_test";
    process.env.SQL_DB_NAME = "twiggy_db";

    const queryLog: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sqlText: string) => {
        queryLog.push(sqlText);
        if (sqlText.toLowerCase().includes("select count")) {
          return { rows: [{ c: 120 }], fields: [{ name: "c" }] };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    const fakePool = {
      ending: false,
      ended: false,
      options: {},
      connect: vi.fn(async () => fakeClient),
      query: vi.fn(async (sqlOrConfig: string | { text?: string }) => {
        const text =
          typeof sqlOrConfig === "string" ? sqlOrConfig : String(sqlOrConfig?.text ?? "");
        queryLog.push(text);
        if (text.toLowerCase().includes("count(")) {
          return {
            rows: [[3000]],
            fields: [{ name: "c" }],
          };
        }
        return { rows: [], fields: [] };
      }),
      end: vi.fn(async () => {}),
      on: vi.fn(),
    } as unknown as Pool;

    global._postgresPool = fakePool;

    const { initializeDatabase, resetDbForTests } = await import("../server/db.ts");
    // Reset any cached seed promise without opening an SQLite DB
    await initializeDatabase();

    const firstCreateIdx = queryLog.findIndex((q) =>
      q.includes('CREATE TABLE IF NOT EXISTS "restaurants"'),
    );
    const unlockIdx = queryLog.findIndex((q) => q === "SELECT pg_advisory_unlock($1)");
    const firstCatalogCountIdx = queryLog.findIndex((q) =>
      q.toLowerCase().includes('from "restaurants"'),
    );

    expect(firstCreateIdx).toBeGreaterThan(-1);
    expect(unlockIdx).toBeGreaterThan(firstCreateIdx);
    expect(firstCatalogCountIdx).toBeGreaterThan(unlockIdx);
    void resetDbForTests;
  });
});
