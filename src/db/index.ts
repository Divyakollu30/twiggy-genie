import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.ts";

declare global {
  var _postgresPool: Pool | undefined;
  var _postgresDb: NodePgDatabase<typeof schema> | undefined;
  var _postgresPoolClosing: Promise<void> | undefined;
}

const TRANSIENT_PG_CODES = new Set([
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
]);

export function isTransientPgConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as {
    code?: unknown;
    errno?: unknown;
    message?: unknown;
    cause?: unknown;
  };
  if (typeof err.code === "string" && TRANSIENT_PG_CODES.has(err.code)) {
    return true;
  }
  const msg = typeof err.message === "string" ? err.message.toLowerCase() : "";
  if (
    msg.includes("connection terminated") ||
    msg.includes("client has encountered a connection error") ||
    msg.includes("write epipe") ||
    msg.includes("econnreset") ||
    msg.includes("socket hang up")
  ) {
    return true;
  }
  if (err.cause && err.cause !== error) {
    return isTransientPgConnectionError(err.cause);
  }
  return false;
}

export async function withTransientPgRecovery<T>(
  operation: () => Promise<T>,
  opts?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    shouldAbort?: () => boolean;
  },
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(opts?.maxAttempts ?? 3, 3));
  const baseDelayMs = Math.max(50, opts?.baseDelayMs ?? 500);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (opts?.shouldAbort?.()) {
      throw new Error("PostgreSQL pool is shutting down.");
    }
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (
        attempt >= maxAttempts ||
        opts?.shouldAbort?.() ||
        !isTransientPgConnectionError(error)
      ) {
        throw error;
      }
      const jitterMs = Math.floor(Math.random() * 150);
      const waitMs = baseDelayMs * attempt + jitterMs;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw lastError;
}

export function isPostgresConfigured(): boolean {
  if (process.env["DATABASE_PATH"]?.trim() === ":memory:") {
    return false;
  }
  return Boolean(
    process.env["SQL_HOST"]?.trim() &&
      process.env["SQL_USER"]?.trim() &&
      process.env["SQL_DB_NAME"]?.trim(),
  );
}

export function attachPgPoolResilience(
  pool: Pool,
  recoveryOpts?: { baseDelayMs?: number },
): Pool {
  const poolAny = pool as unknown as {
    _twiggyWrapped?: boolean;
    query: (...args: unknown[]) => unknown;
    connect: (...args: unknown[]) => unknown;
  };
  if (poolAny._twiggyWrapped) return pool;
  poolAny._twiggyWrapped = true;

  const origQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  const origConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const shouldAbort = () => Boolean(pool.ending || pool.ended);

  poolAny.query = (...args: unknown[]) => {
    const hasCallback = typeof args[args.length - 1] === "function";
    const firstArg = args[0] as { submit?: unknown } | undefined;
    const isSubmittable = Boolean(
      firstArg && typeof firstArg === "object" && typeof firstArg.submit === "function",
    );
    if (hasCallback || isSubmittable) {
      return origQuery(...args);
    }
    return withTransientPgRecovery(
      () => origQuery(...args) as Promise<unknown>,
      {
        maxAttempts: 3,
        baseDelayMs: recoveryOpts?.baseDelayMs ?? 500,
        shouldAbort,
      },
    );
  };

  poolAny.connect = (...args: unknown[]) => {
    const hasCallback = typeof args[0] === "function";
    if (hasCallback) {
      return origConnect(...args);
    }
    return withTransientPgRecovery(
      () => origConnect(...args) as Promise<unknown>,
      {
        maxAttempts: 3,
        baseDelayMs: recoveryOpts?.baseDelayMs ?? 500,
        shouldAbort,
      },
    );
  };

  pool.on("error", (err) => {
    const message = err instanceof Error ? err.message : String(err);
    if (isTransientPgConnectionError(err)) {
      console.warn(
        `[pg-pool] Idle PostgreSQL connection terminated (${message}); discarded cleanly and will reconnect on demand.`,
      );
      return;
    }
    console.error("[pg-pool] Non-transient error on idle SQL pool client:", message);
  });

  return pool;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    const sqlHost = process.env["SQL_HOST"]?.trim();
    const sqlPortRaw = process.env["SQL_PORT"]?.trim();
    const parsedPort = sqlPortRaw ? Number(sqlPortRaw) : undefined;
    const sqlSsl = process.env["SQL_SSL"]?.trim().toLowerCase();
    const pgSslMode = process.env["PGSSLMODE"]?.trim().toLowerCase();
    const useSsl =
      sqlSsl !== "false" &&
      pgSslMode !== "disable" &&
      (sqlSsl === "true" ||
        pgSslMode === "require" ||
        Boolean(sqlHost && sqlHost.endsWith(".render.com")));

    const pool = new Pool({
      host: sqlHost,
      port:
        parsedPort && Number.isFinite(parsedPort) && parsedPort > 0
          ? parsedPort
          : undefined,
      user: process.env["SQL_USER"],
      password: process.env["SQL_PASSWORD"],
      database: process.env["SQL_DB_NAME"],
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      max: 10,
      min: 0,
      idleTimeoutMillis: 10_000,
      maxLifetimeSeconds: 300,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 15_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    global._postgresPool = attachPgPoolResilience(pool);
  }
  return global._postgresPool;
};

export function getPgDb(): NodePgDatabase<typeof schema> {
  if (!global._postgresDb) {
    const pool = createPool();
    global._postgresDb = drizzle(pool, { schema });
  }
  return global._postgresDb;
}

export async function closePgPool(): Promise<void> {
  if (global._postgresPoolClosing) {
    return global._postgresPoolClosing;
  }
  const p = global._postgresPool;
  if (!p) return;

  global._postgresPool = undefined;
  global._postgresDb = undefined;

  if (p.ending || p.ended) return;

  global._postgresPoolClosing = p
    .end()
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[pg-pool] Error while closing PostgreSQL pool:", msg);
    })
    .finally(() => {
      global._postgresPoolClosing = undefined;
    });

  return global._postgresPoolClosing;
}

export const db = new Proxy({} as NodePgDatabase<typeof schema>, {
  get(_target, prop, receiver) {
    const instance = getPgDb();
    const val = Reflect.get(instance, prop, receiver);
    return typeof val === "function" ? val.bind(instance) : val;
  },
});
