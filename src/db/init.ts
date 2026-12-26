import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { createPool, isPostgresConfigured } from "./index.ts";
import * as schema from "./schema.ts";

const TWIGGY_PG_SCHEMA_LOCK_ID = 74208193;

const EMPTY_PG_SNAPSHOT = {
  version: "7",
  dialect: "postgresql",
  tables: {},
  enums: {},
  schemas: {},
  views: {},
  sequences: {},
  roles: {},
  policies: {},
  _meta: {
    tables: {},
    columns: {},
    schemas: {},
  },
  id: "00000000-0000-0000-0000-000000000000",
  prevId: "00000000-0000-0000-0000-000000000000",
} as const;

let pgSchemaReadyPromise: Promise<void> | null = null;

export function isNonDestructivePgDdl(statement: string): boolean {
  const normalized = statement.trim();
  if (!normalized) return false;
  if (/^\s*(DROP|TRUNCATE|DELETE|UPDATE)\b/i.test(normalized)) {
    return false;
  }
  if (/ALTER\s+TABLE\b[\s\S]*\bDROP\b/i.test(normalized)) {
    return false;
  }
  return true;
}

export function toIdempotentPgDdl(statement: string): string {
  const trimmed = statement.trim().replace(/;+\s*$/, "");
  if (!isNonDestructivePgDdl(trimmed)) {
    throw new Error(
      `Refusing to run potentially destructive PostgreSQL DDL statement: ${trimmed}`,
    );
  }

  if (/^CREATE TABLE\s+"/i.test(trimmed)) {
    return `${trimmed.replace(/^CREATE TABLE\s+"/i, 'CREATE TABLE IF NOT EXISTS "')};`;
  }

  if (/^CREATE UNIQUE INDEX\s+"/i.test(trimmed)) {
    return `${trimmed.replace(/^CREATE UNIQUE INDEX\s+"/i, 'CREATE UNIQUE INDEX IF NOT EXISTS "')};`;
  }

  if (/^CREATE INDEX\s+"/i.test(trimmed)) {
    return `${trimmed.replace(/^CREATE INDEX\s+"/i, 'CREATE INDEX IF NOT EXISTS "')};`;
  }

  if (/^ALTER TABLE\s+.+\s+ADD CONSTRAINT\s+/i.test(trimmed)) {
    return `DO $$ BEGIN\n  ${trimmed};\nEXCEPTION\n  WHEN duplicate_object THEN NULL;\nEND $$;`;
  }

  return `${trimmed};`;
}

export async function buildIdempotentPgSchemaStatements(): Promise<string[]> {
  const currentSnapshot = generateDrizzleJson(schema);
  const rawStatements = await generateMigration(
    EMPTY_PG_SNAPSHOT as unknown as Parameters<typeof generateMigration>[0],
    currentSnapshot as unknown as Parameters<typeof generateMigration>[1],
  );
  return rawStatements.map(toIdempotentPgDdl);
}

function shouldExecuteDdlStatement(
  stmt: string,
  existingTables: Set<string>,
  existingConstraints: Set<string>,
  existingIndexes: Set<string>,
): boolean {
  const createTableMatch = stmt.match(/^CREATE TABLE IF NOT EXISTS "([^"]+)"/i);
  if (createTableMatch) {
    return !existingTables.has(createTableMatch[1]);
  }

  const addConstraintMatch = stmt.match(/ADD CONSTRAINT "([^"]+)"/i);
  if (addConstraintMatch) {
    return !existingConstraints.has(addConstraintMatch[1]);
  }

  const createIndexMatch = stmt.match(
    /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/i,
  );
  if (createIndexMatch) {
    return !existingIndexes.has(createIndexMatch[1]);
  }

  return true;
}

export async function ensurePgSchema(): Promise<void> {
  if (!isPostgresConfigured()) return;

  if (!pgSchemaReadyPromise) {
    pgSchemaReadyPromise = (async () => {
      const statements = await buildIdempotentPgSchemaStatements();
      const pool = createPool();
      const client = await pool.connect();

      try {
        await client.query("SELECT pg_advisory_lock($1)", [
          TWIGGY_PG_SCHEMA_LOCK_ID,
        ]);

        const tablesRes = await client.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
        );
        const constraintsRes = await client.query<{ conname: string }>(
          "SELECT c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public'",
        );
        const indexesRes = await client.query<{ indexname: string }>(
          "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'",
        );

        const existingTables = new Set(
          (tablesRes?.rows ?? []).map((r) => r.table_name),
        );
        const existingConstraints = new Set(
          (constraintsRes?.rows ?? []).map((r) => r.conname),
        );
        const existingIndexes = new Set(
          (indexesRes?.rows ?? []).map((r) => r.indexname),
        );

        for (const stmt of statements) {
          if (
            !shouldExecuteDdlStatement(
              stmt,
              existingTables,
              existingConstraints,
              existingIndexes,
            )
          ) {
            continue;
          }
          await client.query(stmt);
        }
      } finally {
        try {
          await client.query("SELECT pg_advisory_unlock($1)", [
            TWIGGY_PG_SCHEMA_LOCK_ID,
          ]);
        } catch {
          // Ignore unlock errors if the session was already terminated
        }
        client.release();
      }
    })().catch((error) => {
      pgSchemaReadyPromise = null;
      throw error;
    });
  }

  return pgSchemaReadyPromise;
}

export function resetPgSchemaStateForTests(): void {
  pgSchemaReadyPromise = null;
}
