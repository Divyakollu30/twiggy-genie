import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { count, sql } from "drizzle-orm";
import { closePgPool, getPgDb, isPostgresConfigured } from "../src/db/index.ts";
import {
  cartItems,
  carts,
  conversationMessages,
  conversations,
  dishes,
  groupOrderItems,
  groupOrderMembers,
  groupOrders,
  oauthTokens,
  orderEvents,
  orderPreviews,
  orders,
  restaurants,
  userPreferenceMemory,
  users,
} from "../src/db/schema.ts";

interface MigrationSummaryRow {
  table: string;
  sqliteCount: number;
  postgresCount: number;
  matched: boolean;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function resolveSourceSqlitePath(): string {
  const argIdx = process.argv.indexOf("--source");
  if (argIdx !== -1 && process.argv[argIdx + 1]) {
    return path.resolve(process.cwd(), process.argv[argIdx + 1]);
  }
  return path.resolve(process.cwd(), "data", "twiggy-genie.sqlite");
}

function normalizeLegacyOrderStatus(status: string): string {
  const lower = status.toLowerCase();
  if (lower === "confirmed") return "PLACED";
  if (lower === "accepted") return "ACCEPTED";
  if (lower === "preparing") return "PREPARING";
  if (lower === "out_for_delivery") return "OUT_FOR_DELIVERY";
  if (lower === "delivered") return "DELIVERED";
  if (lower === "cancelled") return "CANCELLED";
  return status;
}

export async function verifyMigrationParity(sqlitePath: string): Promise<{
  summary: MigrationSummaryRow[];
  orphans: Record<string, number>;
  allMatched: boolean;
}> {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Cloud SQL environment variables (SQL_HOST, SQL_USER, SQL_DB_NAME) must be set.",
    );
  }
  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  const pg = getPgDb();

  const tables = [
    { name: "users", table: users },
    { name: "restaurants", table: restaurants },
    { name: "dishes", table: dishes },
    { name: "carts", table: carts },
    { name: "cart_items", table: cartItems },
    { name: "order_previews", table: orderPreviews },
    { name: "orders", table: orders },
    { name: "order_events", table: orderEvents },
    { name: "conversations", table: conversations },
    { name: "conversation_messages", table: conversationMessages },
    { name: "oauth_tokens", table: oauthTokens },
    { name: "user_preference_memory", table: userPreferenceMemory },
    { name: "group_orders", table: groupOrders },
    { name: "group_order_members", table: groupOrderMembers },
    { name: "group_order_items", table: groupOrderItems },
  ] as const;

  const summary: MigrationSummaryRow[] = [];
  let allMatched = true;

  try {
    for (const entry of tables) {
      const sRow = sqlite
        .prepare(`SELECT COUNT(*) AS c FROM ${entry.name}`)
        .get() as { c: number };
      const pRows = await pg.select({ c: count() }).from(entry.table);
      const sqliteCount = Number(sRow?.c ?? 0);
      const postgresCount = Number(pRows[0]?.c ?? 0);
      const matched = postgresCount >= sqliteCount && postgresCount === sqliteCount;
      if (postgresCount < sqliteCount) {
        allMatched = false;
      }
      summary.push({
        table: entry.name,
        sqliteCount,
        postgresCount,
        matched: postgresCount === sqliteCount,
      });
    }

    const orphanQueries: Array<[string, ReturnType<typeof sql>]> = [
      [
        "dishes_without_restaurant",
        sql`SELECT COUNT(*)::int AS c FROM dishes d LEFT JOIN restaurants r ON d.restaurant_id = r.id WHERE r.id IS NULL`,
      ],
      [
        "cart_items_without_user",
        sql`SELECT COUNT(*)::int AS c FROM cart_items ci LEFT JOIN users u ON ci.user_id = u.id WHERE u.id IS NULL`,
      ],
      [
        "orders_without_user_or_preview",
        sql`SELECT COUNT(*)::int AS c FROM orders o LEFT JOIN users u ON o.user_id = u.id LEFT JOIN order_previews p ON o.preview_id = p.id WHERE u.id IS NULL OR p.id IS NULL`,
      ],
      [
        "order_events_without_order",
        sql`SELECT COUNT(*)::int AS c FROM order_events e LEFT JOIN orders o ON e.order_id = o.id WHERE o.id IS NULL`,
      ],
      [
        "messages_without_conversation",
        sql`SELECT COUNT(*)::int AS c FROM conversation_messages m LEFT JOIN conversations c ON m.conversation_id = c.id WHERE c.id IS NULL`,
      ],
    ];

    const orphans: Record<string, number> = {};
    for (const [key, query] of orphanQueries) {
      const res = await pg.execute(query);
      const firstRow = res.rows[0] as { c?: number } | undefined;
      const val = Number(firstRow?.c ?? 0);
      orphans[key] = val;
      if (val > 0) allMatched = false;
    }

    return { summary, orphans, allMatched };
  } finally {
    sqlite.close();
  }
}

export async function runSqliteToPostgresMigration(options?: {
  sqlitePath?: string;
  verifyOnly?: boolean;
}) {
  const sqlitePath = options?.sqlitePath ?? resolveSourceSqlitePath();
  if (!fs.existsSync(sqlitePath)) {
    throw new Error(`Source SQLite database not found at ${sqlitePath}`);
  }
  if (!isPostgresConfigured()) {
    throw new Error(
      "Cloud SQL environment variables (SQL_HOST, SQL_USER, SQL_DB_NAME) must be set.",
    );
  }

  if (options?.verifyOnly) {
    return verifyMigrationParity(sqlitePath);
  }

  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  const pg = getPgDb();

  try {
    const userRows = sqlite
      .prepare("SELECT * FROM users")
      .all() as Array<typeof users.$inferInsert>;
    const restaurantRows = sqlite
      .prepare("SELECT * FROM restaurants")
      .all() as Array<typeof restaurants.$inferInsert>;
    const dishRows = sqlite
      .prepare("SELECT * FROM dishes")
      .all() as Array<typeof dishes.$inferInsert>;
    const cartRows = sqlite
      .prepare("SELECT * FROM carts")
      .all() as Array<typeof carts.$inferInsert>;
    const cartItemRows = sqlite
      .prepare("SELECT * FROM cart_items")
      .all() as Array<typeof cartItems.$inferInsert>;
    const previewRows = sqlite
      .prepare("SELECT * FROM order_previews")
      .all() as Array<typeof orderPreviews.$inferInsert>;
    const orderRows = (
      sqlite
        .prepare("SELECT * FROM orders")
        .all() as Array<typeof orders.$inferInsert>
    ).map((row) => ({
      ...row,
      status: normalizeLegacyOrderStatus(row.status),
    }));
    const orderEventRows = sqlite
      .prepare("SELECT * FROM order_events")
      .all() as Array<typeof orderEvents.$inferInsert>;
    const conversationRows = sqlite
      .prepare("SELECT * FROM conversations")
      .all() as Array<typeof conversations.$inferInsert>;
    const messageRows = sqlite
      .prepare("SELECT * FROM conversation_messages")
      .all() as Array<typeof conversationMessages.$inferInsert>;
    const oauthTokenRows = sqlite
      .prepare("SELECT * FROM oauth_tokens")
      .all() as Array<typeof oauthTokens.$inferInsert>;
    const memoryRows = sqlite
      .prepare("SELECT * FROM user_preference_memory")
      .all() as Array<typeof userPreferenceMemory.$inferInsert>;
    const groupOrderRows = sqlite
      .prepare("SELECT * FROM group_orders")
      .all() as Array<typeof groupOrders.$inferInsert>;
    const groupMemberRows = sqlite
      .prepare("SELECT * FROM group_order_members")
      .all() as Array<typeof groupOrderMembers.$inferInsert>;
    const groupItemRows = sqlite
      .prepare("SELECT * FROM group_order_items")
      .all() as Array<typeof groupOrderItems.$inferInsert>;

    await pg.transaction(async (tx) => {
      if (userRows.length > 0) {
        await tx.insert(users).values(userRows).onConflictDoNothing();
      }
      for (const batch of chunkArray(restaurantRows, 100)) {
        await tx.insert(restaurants).values(batch).onConflictDoNothing();
      }
      for (const batch of chunkArray(dishRows, 300)) {
        await tx.insert(dishes).values(batch).onConflictDoNothing();
      }
      if (cartRows.length > 0) {
        await tx.insert(carts).values(cartRows).onConflictDoNothing();
      }
      if (cartItemRows.length > 0) {
        await tx.insert(cartItems).values(cartItemRows).onConflictDoNothing();
      }
      for (const batch of chunkArray(previewRows, 100)) {
        await tx.insert(orderPreviews).values(batch).onConflictDoNothing();
      }
      for (const batch of chunkArray(orderRows, 100)) {
        await tx.insert(orders).values(batch).onConflictDoNothing();
      }
      for (const batch of chunkArray(orderEventRows, 200)) {
        await tx.insert(orderEvents).values(batch).onConflictDoNothing();
      }
      if (conversationRows.length > 0) {
        await tx
          .insert(conversations)
          .values(conversationRows)
          .onConflictDoNothing();
      }
      for (const batch of chunkArray(messageRows, 200)) {
        await tx
          .insert(conversationMessages)
          .values(batch)
          .onConflictDoNothing();
      }
      if (oauthTokenRows.length > 0) {
        await tx
          .insert(oauthTokens)
          .values(oauthTokenRows)
          .onConflictDoNothing();
      }
      if (memoryRows.length > 0) {
        await tx
          .insert(userPreferenceMemory)
          .values(memoryRows)
          .onConflictDoNothing();
      }
      if (groupOrderRows.length > 0) {
        await tx
          .insert(groupOrders)
          .values(groupOrderRows)
          .onConflictDoNothing();
      }
      if (groupMemberRows.length > 0) {
        await tx
          .insert(groupOrderMembers)
          .values(groupMemberRows)
          .onConflictDoNothing();
      }
      if (groupItemRows.length > 0) {
        await tx
          .insert(groupOrderItems)
          .values(groupItemRows)
          .onConflictDoNothing();
      }
    });
  } finally {
    sqlite.close();
  }

  return verifyMigrationParity(sqlitePath);
}

const isCliEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith("migrate-sqlite-to-cloudsql.ts");

if (isCliEntry) {
  const verifyOnly = process.argv.includes("--verify-only");
  const sqlitePath = resolveSourceSqlitePath();
  runSqliteToPostgresMigration({ sqlitePath, verifyOnly })
    .then(async (report) => {
      console.log(`Source SQLite (read-only): ${sqlitePath}`);
      console.table(report.summary);
      console.log("Orphan relationship checks:", report.orphans);
      if (!report.allMatched) {
        console.error("Migration verification detected mismatches or orphans.");
        await closePgPool();
        process.exit(1);
      }
      console.log("Migration verification passed cleanly.");
      await closePgPool();
    })
    .catch(async (err) => {
      console.error("SQLite -> Cloud SQL migration failed:", err);
      await closePgPool();
      process.exit(1);
    });
}
