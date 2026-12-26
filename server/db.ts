import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { count, sql } from "drizzle-orm";
import { getPgDb, isPostgresConfigured } from "../src/db/index.ts";
import { ensurePgSchema, resetPgSchemaStateForTests } from "../src/db/init.ts";
import { dishes, restaurants } from "../src/db/schema.ts";
import { getDatabasePath, getDatasetDir } from "./env.ts";
import { sanitizeUntrustedDescription } from "../src/shared/ordering.ts";

let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;
let pgCatalogSeededPromise: Promise<void> | null = null;

export function isPostgresActive(): boolean {
  return isPostgresConfigured();
}

export function sanitizeDbError(error: unknown, context: string): Error {
  console.error(`${context}:`, error);
  return new Error("Database query failed. Please try again later.", {
    cause: error,
  });
}

function ensureSchema(db: DatabaseSync, isMemory = false): void {
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      uid TEXT UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT,
      diet_preference TEXT,
      allergens_json TEXT NOT NULL DEFAULT '[]',
      preferred_city TEXT DEFAULT 'Bengaluru',
      budget_rupees INTEGER,
      delivery_address TEXT,
      delivery_lat REAL,
      delivery_lng REAL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      sanitized_description TEXT NOT NULL,
      prompt_injection_detected INTEGER NOT NULL DEFAULT 0,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens_json TEXT NOT NULL DEFAULT '[]',
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);

    CREATE TABLE IF NOT EXISTS carts (
      user_id TEXT PRIMARY KEY,
      delivery_address TEXT,
      delivery_lat REAL,
      delivery_lng REAL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
      created_at INTEGER NOT NULL,
      UNIQUE (user_id, dish_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id),
      FOREIGN KEY (dish_id) REFERENCES dishes(id)
    );

    CREATE INDEX IF NOT EXISTS idx_cart_items_user ON cart_items(user_id);

    CREATE TABLE IF NOT EXISTS order_previews (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      group_id TEXT,
      snapshot_hash TEXT,
      snapshot_json TEXT,
      items_json TEXT NOT NULL,
      restaurant_ids_json TEXT NOT NULL,
      restaurant_names_json TEXT NOT NULL,
      subtotal_rupees INTEGER NOT NULL,
      delivery_fee_rupees INTEGER NOT NULL,
      taxes_rupees INTEGER NOT NULL,
      total_rupees INTEGER NOT NULL,
      eta_minutes INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      travel_minutes INTEGER NOT NULL,
      distance_km REAL NOT NULL,
      dietary_warnings_json TEXT NOT NULL DEFAULT '[]',
      requires_renewed_confirmation INTEGER NOT NULL DEFAULT 0,
      delivery_address TEXT NOT NULL,
      delivery_lat REAL NOT NULL,
      delivery_lng REAL NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_previews_user ON order_previews(user_id);

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      preview_id TEXT NOT NULL UNIQUE,
      group_id TEXT,
      status TEXT NOT NULL,
      items_json TEXT NOT NULL,
      restaurant_ids_json TEXT NOT NULL,
      restaurant_names_json TEXT NOT NULL,
      subtotal_rupees INTEGER NOT NULL,
      delivery_fee_rupees INTEGER NOT NULL,
      taxes_rupees INTEGER NOT NULL,
      total_rupees INTEGER NOT NULL,
      eta_minutes INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      travel_minutes INTEGER NOT NULL,
      distance_km REAL NOT NULL,
      delivery_address TEXT NOT NULL,
      delivery_lat REAL NOT NULL,
      delivery_lng REAL NOT NULL,
      dietary_warnings_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      cancelled_at INTEGER,
      cancel_reason TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (preview_id) REFERENCES order_previews(id)
    );

    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      previous_interaction_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS conversation_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      tool_calls_json TEXT NOT NULL DEFAULT '[]',
      preview_json TEXT,
      order_json TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conversation ON conversation_messages(conversation_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS oauth_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL,
      scopes_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user ON oauth_tokens(user_id);

    CREATE TABLE IF NOT EXISTS order_events (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS user_preference_memory (
      user_id TEXT PRIMARY KEY,
      order_count INTEGER NOT NULL DEFAULT 0,
      memory_json TEXT NOT NULL DEFAULT '{}',
      user_overrides_json TEXT NOT NULL DEFAULT '{}',
      cleared_before_ts INTEGER,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_user_pref_memory_updated ON user_preference_memory(updated_at DESC);

    CREATE TABLE IF NOT EXISTS group_orders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      invite_expires_at INTEGER,
      organizer_user_id TEXT NOT NULL,
      city TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      delivery_lat REAL NOT NULL,
      delivery_lng REAL NOT NULL,
      budget_rupees INTEGER,
      status TEXT NOT NULL CHECK (status IN ('OPEN', 'LOCKED', 'ORDERED', 'CANCELLED')) DEFAULT 'OPEN',
      linked_order_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (organizer_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_group_orders_code ON group_orders(invite_code);
    CREATE INDEX IF NOT EXISTS idx_group_orders_organizer ON group_orders(organizer_user_id);

    CREATE TABLE IF NOT EXISTS group_order_members (
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('organizer', 'participant')) DEFAULT 'participant',
      diet_snapshot TEXT,
      allergens_snapshot_json TEXT NOT NULL DEFAULT '[]',
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (group_id, user_id),
      FOREIGN KEY (group_id) REFERENCES group_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_group_order_members_user ON group_order_members(user_id);

    CREATE TABLE IF NOT EXISTS group_order_items (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
      created_at INTEGER NOT NULL,
      UNIQUE (group_id, user_id, dish_id),
      FOREIGN KEY (group_id) REFERENCES group_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id),
      FOREIGN KEY (dish_id) REFERENCES dishes(id)
    );

    CREATE INDEX IF NOT EXISTS idx_group_order_items_group ON group_order_items(group_id);
  `);

  const userCols = db
    .prepare("PRAGMA table_info(users)")
    .all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === "uid")) {
    db.exec("ALTER TABLE users ADD COLUMN uid TEXT;");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_uid ON users(uid) WHERE uid IS NOT NULL;");
  }

  const orderCols = db
    .prepare("PRAGMA table_info(orders)")
    .all() as Array<{ name: string }>;
  if (!orderCols.some((c) => c.name === "group_id")) {
    db.exec("ALTER TABLE orders ADD COLUMN group_id TEXT;");
  }

  const memCols = db
    .prepare("PRAGMA table_info(user_preference_memory)")
    .all() as Array<{ name: string }>;
  if (!memCols.some((c) => c.name === "user_overrides_json")) {
    db.exec(
      "ALTER TABLE user_preference_memory ADD COLUMN user_overrides_json TEXT NOT NULL DEFAULT '{}';",
    );
  }
  if (!memCols.some((c) => c.name === "cleared_before_ts")) {
    db.exec(
      "ALTER TABLE user_preference_memory ADD COLUMN cleared_before_ts INTEGER;",
    );
  }

  const groupCols = db
    .prepare("PRAGMA table_info(group_orders)")
    .all() as Array<{ name: string }>;
  if (!groupCols.some((c) => c.name === "invite_expires_at")) {
    db.exec("ALTER TABLE group_orders ADD COLUMN invite_expires_at INTEGER;");
  }
  if (!groupCols.some((c) => c.name === "budget_rupees")) {
    db.exec("ALTER TABLE group_orders ADD COLUMN budget_rupees INTEGER;");
  }

  const previewCols = db
    .prepare("PRAGMA table_info(order_previews)")
    .all() as Array<{ name: string }>;
  if (!previewCols.some((c) => c.name === "group_id")) {
    db.exec("ALTER TABLE order_previews ADD COLUMN group_id TEXT;");
  }
  if (!previewCols.some((c) => c.name === "snapshot_hash")) {
    db.exec("ALTER TABLE order_previews ADD COLUMN snapshot_hash TEXT;");
  }
  if (!previewCols.some((c) => c.name === "snapshot_json")) {
    db.exec("ALTER TABLE order_previews ADD COLUMN snapshot_json TEXT;");
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_previews_group ON order_previews(group_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_group ON orders(group_id) WHERE group_id IS NOT NULL;
  `);

  db.exec(`
    UPDATE orders SET status = 'PLACED' WHERE LOWER(status) = 'confirmed';
    UPDATE orders SET status = 'ACCEPTED' WHERE LOWER(status) = 'accepted';
    UPDATE orders SET status = 'PREPARING' WHERE LOWER(status) = 'preparing';
    UPDATE orders SET status = 'OUT_FOR_DELIVERY' WHERE LOWER(status) = 'out_for_delivery';
    UPDATE orders SET status = 'DELIVERED' WHERE LOWER(status) = 'delivered';
    UPDATE orders SET status = 'CANCELLED' WHERE LOWER(status) = 'cancelled';
  `);
}

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function seedCatalogIfNeeded(db: DatabaseSync): void {
  const restCountRow = db
    .prepare("SELECT COUNT(*) as c FROM restaurants")
    .get() as { c: number };
  const dishCountRow = db
    .prepare("SELECT COUNT(*) as c FROM dishes")
    .get() as { c: number };

  if (restCountRow.c >= 120 && dishCountRow.c >= 3000) return;

  const datasetDir = getDatasetDir();
  const restaurantsRaw = JSON.parse(
    fs.readFileSync(path.join(datasetDir, "restaurants.json"), "utf-8"),
  ) as RawRestaurant[];
  const dishesRaw = JSON.parse(
    fs.readFileSync(path.join(datasetDir, "dishes.json"), "utf-8"),
  ) as RawDish[];

  const insertRestaurant = db.prepare(`
    INSERT INTO restaurants (
      id, name, city, cuisine, description, sanitized_description,
      prompt_injection_detected, lat, lng, rating, open_hours, is_open, price_band
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name,
      city=excluded.city,
      cuisine=excluded.cuisine,
      description=excluded.description,
      sanitized_description=excluded.sanitized_description,
      prompt_injection_detected=excluded.prompt_injection_detected,
      lat=excluded.lat,
      lng=excluded.lng,
      rating=excluded.rating,
      open_hours=excluded.open_hours,
      is_open=excluded.is_open,
      price_band=excluded.price_band
  `);

  const insertDish = db.prepare(`
    INSERT INTO dishes (
      id, restaurant_id, name, veg_type, jain_friendly,
      spice_level, allergens_json, price, prep_minutes, rating
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      restaurant_id=excluded.restaurant_id,
      name=excluded.name,
      veg_type=excluded.veg_type,
      jain_friendly=excluded.jain_friendly,
      spice_level=excluded.spice_level,
      allergens_json=excluded.allergens_json,
      price=excluded.price,
      prep_minutes=excluded.prep_minutes,
      rating=excluded.rating
  `);

  db.exec("BEGIN");
  try {
    for (const r of restaurantsRaw) {
      const { sanitized, flagged } = sanitizeUntrustedDescription(r.description);
      insertRestaurant.run(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        sanitized,
        flagged ? 1 : 0,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open ? 1 : 0,
        r.price_band,
      );
    }
    for (const d of dishesRaw) {
      insertDish.run(
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly ? 1 : 0,
        d.spice_level,
        JSON.stringify(d.allergens ?? []),
        d.price,
        d.prep_minutes,
        d.rating,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export async function ensurePgCatalogSeeded(): Promise<void> {
  if (!isPostgresActive()) return;
  if (!pgCatalogSeededPromise) {
    pgCatalogSeededPromise = (async () => {
      try {
        await ensurePgSchema();
        const pg = getPgDb();
        const restCountRes = await pg.select({ c: count() }).from(restaurants);
        const dishCountRes = await pg.select({ c: count() }).from(dishes);
        const restCount = Number(restCountRes[0]?.c ?? 0);
        const dishCount = Number(dishCountRes[0]?.c ?? 0);
        if (restCount >= 120 && dishCount >= 3000) return;

        const datasetDir = getDatasetDir();
        const restaurantsRaw = JSON.parse(
          fs.readFileSync(path.join(datasetDir, "restaurants.json"), "utf-8"),
        ) as RawRestaurant[];
        const dishesRaw = JSON.parse(
          fs.readFileSync(path.join(datasetDir, "dishes.json"), "utf-8"),
        ) as RawDish[];

        const restValues = restaurantsRaw.map((r) => {
          const { sanitized, flagged } = sanitizeUntrustedDescription(
            r.description,
          );
          return {
            id: r.id,
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.description,
            sanitized_description: sanitized,
            prompt_injection_detected: flagged ? 1 : 0,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            open_hours: r.open_hours,
            is_open: r.is_open ? 1 : 0,
            price_band: r.price_band,
          };
        });

        const dishValues = dishesRaw.map((d) => ({
          id: d.id,
          restaurant_id: d.restaurant_id,
          name: d.name,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly ? 1 : 0,
          spice_level: d.spice_level,
          allergens_json: JSON.stringify(d.allergens ?? []),
          price: d.price,
          prep_minutes: d.prep_minutes,
          rating: d.rating,
        }));

        await pg.transaction(async (tx) => {
          for (let i = 0; i < restValues.length; i += 100) {
            await tx
              .insert(restaurants)
              .values(restValues.slice(i, i + 100))
              .onConflictDoNothing();
          }
          for (let i = 0; i < dishValues.length; i += 300) {
            await tx
              .insert(dishes)
              .values(dishValues.slice(i, i + 300))
              .onConflictDoNothing();
          }
        });
      } catch (error) {
        pgCatalogSeededPromise = null;
        throw sanitizeDbError(error, "PostgreSQL catalog seed check failed");
      }
    })();
  }
  return pgCatalogSeededPromise;
}

export function getDb(customPath?: string): DatabaseSync {
  const targetPath = customPath ?? getDatabasePath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }
  if (targetPath !== ":memory:") {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  ensureSchema(db, targetPath === ":memory:");
  seedCatalogIfNeeded(db);
  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

export async function initializeDatabase(): Promise<void> {
  if (isPostgresActive()) {
    await ensurePgSchema();
    await ensurePgCatalogSeeded();
    return;
  }
  getDb();
}

export function resetDbForTests(customPath = ":memory:"): DatabaseSync {
  pgCatalogSeededPromise = null;
  resetPgSchemaStateForTests();
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during test teardown
    }
    dbInstance = null;
    dbInstancePath = null;
  }
  return getDb(customPath);
}

export async function getCatalogHealthStats(): Promise<{
  restaurants: number;
  dishes: number;
  prompt_injections_flagged: number;
}> {
  if (isPostgresActive()) {
    try {
      await ensurePgCatalogSeeded();
      const pg = getPgDb();
      const [restCount] = await pg.select({ c: count() }).from(restaurants);
      const [dishCount] = await pg.select({ c: count() }).from(dishes);
      const injRes = await pg.execute(
        sql`SELECT COUNT(*)::int AS c FROM restaurants WHERE prompt_injection_detected = 1`,
      );
      const injRow = injRes.rows[0] as { c?: number } | undefined;
      return {
        restaurants: Number(restCount?.c ?? 0),
        dishes: Number(dishCount?.c ?? 0),
        prompt_injections_flagged: Number(injRow?.c ?? 0),
      };
    } catch (error) {
      throw sanitizeDbError(error, "Health check database query failed");
    }
  }
  const db = getDb();
  const restCount = (
    db.prepare("SELECT COUNT(*) as c FROM restaurants").get() as { c: number }
  ).c;
  const dishCount = (
    db.prepare("SELECT COUNT(*) as c FROM dishes").get() as { c: number }
  ).c;
  const injCount = (
    db
      .prepare(
        "SELECT COUNT(*) as c FROM restaurants WHERE prompt_injection_detected = 1",
      )
      .get() as { c: number }
  ).c;
  return {
    restaurants: restCount,
    dishes: dishCount,
    prompt_injections_flagged: injCount,
  };
}
