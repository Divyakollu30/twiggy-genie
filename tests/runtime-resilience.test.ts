import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  attachPgPoolResilience,
  closePgPool,
  createPool,
  isTransientPgConnectionError,
  withTransientPgRecovery,
} from "../src/db/index.ts";
import viteConfigFn from "../vite.config.ts";

describe("Vite dev HMR & proxy resilience", () => {
  const savedDisableHmr = process.env.DISABLE_HMR;
  const savedKService = process.env.K_SERVICE;

  afterEach(() => {
    if (savedDisableHmr === undefined) delete process.env.DISABLE_HMR;
    else process.env.DISABLE_HMR = savedDisableHmr;
    if (savedKService === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = savedKService;
  });

  it("disables WS, HMR & file watching in AI Studio cloud runtime (K_SERVICE) or when DISABLE_HMR=true", async () => {
    delete process.env.DISABLE_HMR;
    process.env.K_SERVICE = "ais-dev-preview";
    const cloudCfg = await viteConfigFn({ command: "serve", mode: "development" });
    expect(cloudCfg.server?.ws).toBe(false);
    expect(cloudCfg.server?.hmr).toBe(false);
    expect(cloudCfg.server?.watch).toBeNull();

    delete process.env.K_SERVICE;
    process.env.DISABLE_HMR = "true";
    const disabledCfg = await viteConfigFn({ command: "serve", mode: "development" });
    expect(disabledCfg.server?.ws).toBe(false);
    expect(disabledCfg.server?.hmr).toBe(false);
    expect(disabledCfg.server?.watch).toBeNull();

    delete process.env.DISABLE_HMR;
    const localCfg = await viteConfigFn({ command: "serve", mode: "development" });
    expect(localCfg.server?.ws).toBeUndefined();
    expect(localCfg.server?.hmr).toBe(true);
  });
});

describe("PostgreSQL pool resilience & idle connection recovery", () => {
  afterEach(async () => {
    await closePgPool();
  });

  it("classifies transient connection drops separately from genuine SQL/auth/schema errors", () => {
    expect(
      isTransientPgConnectionError(new Error("Connection terminated unexpectedly")),
    ).toBe(true);
    expect(
      isTransientPgConnectionError(Object.assign(new Error("reset"), { code: "ECONNRESET" })),
    ).toBe(true);
    expect(
      isTransientPgConnectionError(Object.assign(new Error("admin shutdown"), { code: "57P01" })),
    ).toBe(true);

    expect(
      isTransientPgConnectionError(
        Object.assign(new Error('relation "missing" does not exist'), { code: "42P01" }),
      ),
    ).toBe(false);
    expect(
      isTransientPgConnectionError(
        Object.assign(new Error("duplicate key value"), { code: "23505" }),
      ),
    ).toBe(false);
    expect(
      isTransientPgConnectionError(
        Object.assign(new Error("password authentication failed"), { code: "28P01" }),
      ),
    ).toBe(false);
  });

  it("recovers via a fresh connection on transient termination, never retries SQL errors, and caps retries", async () => {
    let calls = 0;
    const recovered = await withTransientPgRecovery(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("Connection terminated unexpectedly");
        return { ok: true };
      },
      { baseDelayMs: 50 },
    );
    expect(recovered).toEqual({ ok: true });
    expect(calls).toBe(2);

    let schemaCalls = 0;
    await expect(
      withTransientPgRecovery(
        async () => {
          schemaCalls += 1;
          throw Object.assign(new Error('relation "orders" does not exist'), {
            code: "42P01",
          });
        },
        { baseDelayMs: 50 },
      ),
    ).rejects.toThrow(/does not exist/);
    expect(schemaCalls).toBe(1);

    let outageCalls = 0;
    await expect(
      withTransientPgRecovery(
        async () => {
          outageCalls += 1;
          throw new Error("Connection terminated unexpectedly");
        },
        { maxAttempts: 3, baseDelayMs: 50 },
      ),
    ).rejects.toThrow(/Connection terminated unexpectedly/);
    expect(outageCalls).toBe(3);
  });

  it("recovers pool.query after simulated idle client drop and handles idle errors safely", async () => {
    let queryAttempt = 0;
    const emitter = new EventEmitter();
    const fakePool = Object.assign(emitter, {
      ending: false,
      ended: false,
      query: async () => {
        queryAttempt += 1;
        if (queryAttempt === 1) {
          throw new Error("Connection terminated unexpectedly");
        }
        return { rows: [{ ok: 1 }] };
      },
      connect: async () => ({ release: () => {} }),
    }) as unknown as Pool & {
      query: (sql: string) => Promise<{ rows: Array<{ ok: number }> }>;
    };

    attachPgPoolResilience(fakePool, { baseDelayMs: 50 });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Simulate pg-pool purging a terminated idle client
      fakePool.emit("error", new Error("Connection terminated unexpectedly"));
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }

    const result = await fakePool.query("SELECT 1 AS ok");
    expect(result.rows).toEqual([{ ok: 1 }]);
    expect(queryAttempt).toBe(2);
  });

  it("creates Cloud SQL pool with idle/lifetime limits and makes closePgPool idempotent", async () => {
    const pool = createPool();
    expect(pool.options.max).toBe(10);
    expect(pool.options.min).toBe(0);
    expect(pool.options.idleTimeoutMillis).toBe(10_000);
    expect(pool.options.maxLifetimeSeconds).toBe(300);
    expect(pool.options.allowExitOnIdle).toBe(true);

    await Promise.all([closePgPool(), closePgPool()]);
  });
});
