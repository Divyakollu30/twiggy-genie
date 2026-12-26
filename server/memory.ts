import { and, desc, eq, gt, inArray, ne } from "drizzle-orm";
import { getPgDb } from "../src/db/index.ts";
import {
  dishes,
  orders as ordersTable,
  restaurants,
  userPreferenceMemory,
} from "../src/db/schema.ts";
import { getUserProfile } from "./auth.ts";
import { getDb, isPostgresActive, sanitizeDbError } from "./db.ts";
import { getDietaryIssues } from "../src/shared/ordering.ts";
import type {
  Allergen,
  CartItemDetailed,
  PreferenceMemory,
  VegType,
} from "../src/shared/types.ts";

interface DbOrderRow {
  id: string;
  items_json: string;
  restaurant_ids_json: string;
  restaurant_names_json: string;
  total_rupees: number;
  status: string;
  created_at: number;
}

interface MemoryOverrides {
  user_notes?: string;
  preferred_cuisine_override?: string | null;
  preferred_budget_override?: number | null;
  spice_preference?: "mild" | "medium" | "spicy" | null;
}

/**
 * Rebuilds a user's persistent preference memory strictly from their actual non-cancelled orders
 * placed after any explicit clear timestamp, merged with optional user-editable notes/overrides.
 * Enforces current dietary & allergen profile when flagging usual items.
 */
export async function refreshPreferenceMemory(
  userId: string,
): Promise<PreferenceMemory> {
  const user = await getUserProfile(userId);
  const prefs = {
    diet: user?.diet_preference ?? null,
    allergens: user?.allergens ?? [],
  };

  let existingRow:
    | { user_overrides_json: string | null; cleared_before_ts: number | null }
    | undefined;
  let orderRows: DbOrderRow[];
  let restRows: Array<{
    id: string;
    cuisine: string;
    name: string;
    is_open: number;
  }>;

  const pgMode = isPostgresActive();

  if (pgMode) {
    try {
      const pg = getPgDb();
      const existingList = await pg
        .select({
          user_overrides_json: userPreferenceMemory.user_overrides_json,
          cleared_before_ts: userPreferenceMemory.cleared_before_ts,
        })
        .from(userPreferenceMemory)
        .where(eq(userPreferenceMemory.user_id, userId))
        .limit(1);
      existingRow = existingList[0];

      const clearedTs = existingRow?.cleared_before_ts ?? null;
      const whereClause = clearedTs
        ? and(
            eq(ordersTable.user_id, userId),
            ne(ordersTable.status, "CANCELLED"),
            gt(ordersTable.created_at, clearedTs),
          )
        : and(
            eq(ordersTable.user_id, userId),
            ne(ordersTable.status, "CANCELLED"),
          );

      orderRows = await pg
        .select({
          id: ordersTable.id,
          items_json: ordersTable.items_json,
          restaurant_ids_json: ordersTable.restaurant_ids_json,
          restaurant_names_json: ordersTable.restaurant_names_json,
          total_rupees: ordersTable.total_rupees,
          status: ordersTable.status,
          created_at: ordersTable.created_at,
        })
        .from(ordersTable)
        .where(whereClause)
        .orderBy(desc(ordersTable.created_at));

      restRows = await pg
        .select({
          id: restaurants.id,
          cuisine: restaurants.cuisine,
          name: restaurants.name,
          is_open: restaurants.is_open,
        })
        .from(restaurants);
    } catch (error) {
      throw sanitizeDbError(error, "Failed to query preference memory inputs");
    }
  } else {
    const db = getDb();
    existingRow = db
      .prepare(
        "SELECT user_overrides_json, cleared_before_ts FROM user_preference_memory WHERE user_id = ?",
      )
      .get(userId) as
      | { user_overrides_json: string | null; cleared_before_ts: number | null }
      | undefined;

    const clearedTs = existingRow?.cleared_before_ts ?? null;
    orderRows = (
      clearedTs
        ? db
            .prepare(
              `SELECT id, items_json, restaurant_ids_json, restaurant_names_json, total_rupees, status, created_at
               FROM orders
               WHERE user_id = ? AND status != 'CANCELLED' AND created_at > ?
               ORDER BY created_at DESC`,
            )
            .all(userId, clearedTs)
        : db
            .prepare(
              `SELECT id, items_json, restaurant_ids_json, restaurant_names_json, total_rupees, status, created_at
               FROM orders
               WHERE user_id = ? AND status != 'CANCELLED'
               ORDER BY created_at DESC`,
            )
            .all(userId)
    ) as unknown as DbOrderRow[];

    restRows = db
      .prepare("SELECT id, cuisine, name, is_open FROM restaurants")
      .all() as Array<{
      id: string;
      cuisine: string;
      name: string;
      is_open: number;
    }>;
  }

  const clearedBeforeTs = existingRow?.cleared_before_ts ?? null;
  let overrides: MemoryOverrides = {};
  if (existingRow?.user_overrides_json) {
    try {
      overrides = JSON.parse(existingRow.user_overrides_json) as MemoryOverrides;
    } catch {
      overrides = {};
    }
  }

  const restCounts = new Map<string, { name: string; count: number }>();
  const cuisineCounts = new Map<string, number>();
  const dishStats = new Map<
    string,
    {
      dish_id: string;
      dish_name: string;
      restaurant_id: string;
      restaurant_name: string;
      total_quantity: number;
      unit_price: number;
      order_count: number;
      veg_type: VegType;
      jain_friendly: boolean;
      allergens: Allergen[];
      prep_minutes: number;
    }
  >();

  const totals: number[] = [];
  const vegTypeCounts = new Map<string, number>();
  const spiceLevels: number[] = [];

  const restMeta = new Map(restRows.map((r) => [r.id, r]));
  const openRestIds = new Set(
    restRows.filter((r) => r.is_open === 1).map((r) => r.id),
  );

  for (const order of orderRows) {
    totals.push(order.total_rupees);
    const items = JSON.parse(order.items_json || "[]") as CartItemDetailed[];
    const seenRestaurantsInOrder = new Set<string>();
    const seenCuisinesInOrder = new Set<string>();
    const seenDishesInOrder = new Set<string>();

    for (const item of items) {
      const rInfo = restMeta.get(item.restaurant_id);
      if (!seenRestaurantsInOrder.has(item.restaurant_id)) {
        seenRestaurantsInOrder.add(item.restaurant_id);
        const existing = restCounts.get(item.restaurant_id);
        if (existing) existing.count++;
        else
          restCounts.set(item.restaurant_id, {
            name: rInfo?.name ?? item.restaurant_name,
            count: 1,
          });
      }
      if (rInfo?.cuisine && !seenCuisinesInOrder.has(rInfo.cuisine)) {
        seenCuisinesInOrder.add(rInfo.cuisine);
        cuisineCounts.set(
          rInfo.cuisine,
          (cuisineCounts.get(rInfo.cuisine) ?? 0) + 1,
        );
      }

      vegTypeCounts.set(
        item.veg_type,
        (vegTypeCounts.get(item.veg_type) ?? 0) + item.quantity,
      );
      if (Number.isFinite(item.spice_level)) {
        spiceLevels.push(item.spice_level);
      }

      const prevDish = dishStats.get(item.dish_id);
      if (prevDish) {
        prevDish.total_quantity += item.quantity;
        if (!seenDishesInOrder.has(item.dish_id)) {
          prevDish.order_count++;
          seenDishesInOrder.add(item.dish_id);
        }
      } else {
        seenDishesInOrder.add(item.dish_id);
        dishStats.set(item.dish_id, {
          dish_id: item.dish_id,
          dish_name: item.dish_name,
          restaurant_id: item.restaurant_id,
          restaurant_name: rInfo?.name ?? item.restaurant_name,
          total_quantity: item.quantity,
          unit_price: item.unit_price,
          order_count: 1,
          veg_type: item.veg_type,
          jain_friendly: item.jain_friendly,
          allergens: item.allergens ?? [],
          prep_minutes: item.prep_minutes,
        });
      }
    }
  }

  const topDishes = Array.from(dishStats.values())
    .sort(
      (a, b) =>
        b.order_count - a.order_count || b.total_quantity - a.total_quantity,
    )
    .slice(0, 8);

  const liveDishMap = new Map<
    string,
    {
      id: string;
      veg_type: VegType;
      jain_friendly: number;
      allergens_json: string;
      price: number;
      prep_minutes: number;
    }
  >();

  if (topDishes.length > 0) {
    const ids = topDishes.map((d) => d.dish_id);
    if (pgMode) {
      try {
        const pg = getPgDb();
        const rows = await pg
          .select({
            id: dishes.id,
            veg_type: dishes.veg_type,
            jain_friendly: dishes.jain_friendly,
            allergens_json: dishes.allergens_json,
            price: dishes.price,
            prep_minutes: dishes.prep_minutes,
          })
          .from(dishes)
          .where(inArray(dishes.id, ids));
        for (const row of rows) {
          liveDishMap.set(row.id, {
            ...row,
            veg_type: row.veg_type as VegType,
          });
        }
      } catch (error) {
        throw sanitizeDbError(error, "Failed to verify frequent dishes");
      }
    } else {
      const db = getDb();
      const stmt = db.prepare(
        "SELECT id, veg_type, jain_friendly, allergens_json, price, prep_minutes FROM dishes WHERE id = ?",
      );
      for (const id of ids) {
        const row = stmt.get(id) as
          | {
              id: string;
              veg_type: VegType;
              jain_friendly: number;
              allergens_json: string;
              price: number;
              prep_minutes: number;
            }
          | undefined;
        if (row) liveDishMap.set(row.id, row);
      }
    }
  }

  const frequentDishes = topDishes.map((d) => {
    const liveDish = liveDishMap.get(d.dish_id);
    const checkDish = liveDish
      ? {
          id: liveDish.id,
          prep_minutes: liveDish.prep_minutes,
          veg_type: liveDish.veg_type,
          jain_friendly: liveDish.jain_friendly === 1,
          allergens: JSON.parse(liveDish.allergens_json || "[]") as string[],
        }
      : {
          id: d.dish_id,
          prep_minutes: d.prep_minutes,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly,
          allergens: d.allergens,
        };
    const issues = getDietaryIssues(checkDish, prefs);
    return {
      dish_id: d.dish_id,
      dish_name: d.dish_name,
      restaurant_id: d.restaurant_id,
      restaurant_name: d.restaurant_name,
      total_quantity: d.total_quantity,
      unit_price: liveDish?.price ?? d.unit_price,
      order_count: d.order_count,
      safe_for_current_profile: issues.length === 0,
      dietary_issues: issues,
    };
  });

  const favoriteRestaurants = Array.from(restCounts.entries())
    .map(([restaurant_id, info]) => ({
      restaurant_id,
      restaurant_name: info.name,
      order_count: info.count,
    }))
    .sort((a, b) => b.order_count - a.order_count)
    .slice(0, 5);

  const favoriteCuisines = Array.from(cuisineCounts.entries())
    .map(([cuisine, order_count]) => ({ cuisine, order_count }))
    .sort((a, b) => b.order_count - a.order_count)
    .slice(0, 5);

  let avgOrderValue: number | null = null;
  let typicalBudget: number | null =
    overrides.preferred_budget_override ?? user?.budget_rupees ?? null;
  if (totals.length > 0) {
    avgOrderValue = Math.round(
      totals.reduce((sum, val) => sum + val, 0) / totals.length,
    );
    const sorted = [...totals].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (typicalBudget === null) {
      typicalBudget = Math.round(median / 10) * 10;
    }
  }

  const repeatedPreferences: string[] = [];
  if (overrides.preferred_cuisine_override) {
    repeatedPreferences.push(
      `Preferred cuisine: ${overrides.preferred_cuisine_override}`,
    );
  } else if (favoriteCuisines[0] && favoriteCuisines[0].order_count >= 1) {
    repeatedPreferences.push(
      `Frequently orders ${favoriteCuisines[0].cuisine}`,
    );
  }
  if (spiceLevels.length > 0) {
    const avgSpice =
      spiceLevels.reduce((s, n) => s + n, 0) / spiceLevels.length;
    if (avgSpice >= 3.5) repeatedPreferences.push("Prefers spicy dishes");
    else if (avgSpice <= 2.3) repeatedPreferences.push("Prefers mild dishes");
    else repeatedPreferences.push("Prefers medium spice");
  }
  if (
    vegTypeCounts.get("veg") &&
    !vegTypeCounts.get("nonveg") &&
    !vegTypeCounts.get("egg")
  ) {
    repeatedPreferences.push("100% vegetarian order history");
  }
  if (typicalBudget !== null) {
    repeatedPreferences.push(`Typical budget ~₹${typicalBudget}`);
  }

  const safeUsual = frequentDishes
    .filter(
      (d) => d.safe_for_current_profile && openRestIds.has(d.restaurant_id),
    )
    .slice(0, 2)
    .map((d) => ({
      dish_id: d.dish_id,
      dish_name: d.dish_name,
      restaurant_id: d.restaurant_id,
      restaurant_name: d.restaurant_name,
      quantity: 1,
      unit_price: d.unit_price,
    }));

  const now = Date.now();
  const memory: PreferenceMemory = {
    user_id: userId,
    order_count: orderRows.length,
    favorite_restaurants: favoriteRestaurants,
    favorite_cuisines: favoriteCuisines,
    frequent_dishes: frequentDishes,
    typical_budget_rupees: typicalBudget,
    avg_order_value_rupees: avgOrderValue,
    repeated_preferences: repeatedPreferences,
    usual_order_items: safeUsual,
    user_notes: overrides.user_notes ?? "",
    preferred_cuisine_override: overrides.preferred_cuisine_override ?? null,
    preferred_budget_override: overrides.preferred_budget_override ?? null,
    spice_preference: overrides.spice_preference ?? null,
    cleared_before_ts: clearedBeforeTs,
    updated_at: now,
  };

  if (pgMode) {
    try {
      const pg = getPgDb();
      await pg
        .insert(userPreferenceMemory)
        .values({
          user_id: userId,
          order_count: orderRows.length,
          memory_json: JSON.stringify(memory),
          user_overrides_json: JSON.stringify(overrides),
          cleared_before_ts: clearedBeforeTs,
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: userPreferenceMemory.user_id,
          set: {
            order_count: orderRows.length,
            memory_json: JSON.stringify(memory),
            updated_at: now,
          },
        });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to save preference memory");
    }
  } else {
    const db = getDb();
    db.prepare(
      `INSERT INTO user_preference_memory (user_id, order_count, memory_json, user_overrides_json, cleared_before_ts, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         order_count = excluded.order_count,
         memory_json = excluded.memory_json,
         updated_at = excluded.updated_at`,
    ).run(
      userId,
      orderRows.length,
      JSON.stringify(memory),
      JSON.stringify(overrides),
      clearedBeforeTs,
      now,
    );
  }

  return memory;
}

export async function getPreferenceMemory(
  userId: string,
): Promise<PreferenceMemory> {
  return refreshPreferenceMemory(userId);
}

export async function updatePreferenceMemory(
  userId: string,
  patch: {
    user_notes?: string | null;
    preferred_cuisine_override?: string | null;
    preferred_budget_override?: number | null;
    spice_preference?: "mild" | "medium" | "spicy" | null;
  },
): Promise<PreferenceMemory> {
  let existingRow:
    | { user_overrides_json: string | null; cleared_before_ts: number | null }
    | undefined;

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const rows = await pg
        .select({
          user_overrides_json: userPreferenceMemory.user_overrides_json,
          cleared_before_ts: userPreferenceMemory.cleared_before_ts,
        })
        .from(userPreferenceMemory)
        .where(eq(userPreferenceMemory.user_id, userId))
        .limit(1);
      existingRow = rows[0];
    } catch (error) {
      throw sanitizeDbError(error, "Failed to load user preference overrides");
    }
  } else {
    const db = getDb();
    existingRow = db
      .prepare(
        "SELECT user_overrides_json, cleared_before_ts FROM user_preference_memory WHERE user_id = ?",
      )
      .get(userId) as
      | { user_overrides_json: string | null; cleared_before_ts: number | null }
      | undefined;
  }

  let current: MemoryOverrides = {};
  if (existingRow?.user_overrides_json) {
    try {
      current = JSON.parse(existingRow.user_overrides_json) as MemoryOverrides;
    } catch {
      current = {};
    }
  }

  const next: MemoryOverrides = { ...current };
  if (patch.user_notes !== undefined) {
    next.user_notes = patch.user_notes
      ? String(patch.user_notes).trim().slice(0, 240)
      : "";
  }
  if (patch.preferred_cuisine_override !== undefined) {
    next.preferred_cuisine_override = patch.preferred_cuisine_override
      ? String(patch.preferred_cuisine_override).trim().slice(0, 60)
      : null;
  }
  if (patch.preferred_budget_override !== undefined) {
    if (patch.preferred_budget_override === null) {
      next.preferred_budget_override = null;
    } else {
      const n = Number(patch.preferred_budget_override);
      if (!Number.isFinite(n) || n < 0 || n > 100000) {
        throw new Error(
          "Preferred budget must be a finite number between 0 and 100000.",
        );
      }
      next.preferred_budget_override = Math.round(n);
    }
  }
  if (patch.spice_preference !== undefined) {
    if (
      patch.spice_preference !== null &&
      !["mild", "medium", "spicy"].includes(patch.spice_preference)
    ) {
      throw new Error("Spice preference must be mild, medium, spicy, or null.");
    }
    next.spice_preference = patch.spice_preference;
  }

  const now = Date.now();
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      await pg
        .insert(userPreferenceMemory)
        .values({
          user_id: userId,
          order_count: 0,
          memory_json: "{}",
          user_overrides_json: JSON.stringify(next),
          cleared_before_ts: existingRow?.cleared_before_ts ?? null,
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: userPreferenceMemory.user_id,
          set: {
            user_overrides_json: JSON.stringify(next),
            updated_at: now,
          },
        });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to update preference memory");
    }
  } else {
    const db = getDb();
    db.prepare(
      `INSERT INTO user_preference_memory (user_id, order_count, memory_json, user_overrides_json, cleared_before_ts, updated_at)
       VALUES (?, 0, '{}', ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         user_overrides_json = excluded.user_overrides_json,
         updated_at = excluded.updated_at`,
    ).run(
      userId,
      JSON.stringify(next),
      existingRow?.cleared_before_ts ?? null,
      now,
    );
  }

  return refreshPreferenceMemory(userId);
}

/**
 * Clears learned taste memory and editable notes for a user without deleting their order history
 * or weakening their explicit dietary/allergen profile restrictions.
 */
export async function clearPreferenceMemory(
  userId: string,
): Promise<PreferenceMemory> {
  const now = Date.now();
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      await pg
        .insert(userPreferenceMemory)
        .values({
          user_id: userId,
          order_count: 0,
          memory_json: "{}",
          user_overrides_json: "{}",
          cleared_before_ts: now,
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: userPreferenceMemory.user_id,
          set: {
            order_count: 0,
            memory_json: "{}",
            user_overrides_json: "{}",
            cleared_before_ts: now,
            updated_at: now,
          },
        });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to clear preference memory");
    }
  } else {
    const db = getDb();
    db.prepare(
      `INSERT INTO user_preference_memory (user_id, order_count, memory_json, user_overrides_json, cleared_before_ts, updated_at)
       VALUES (?, 0, '{}', '{}', ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         order_count = 0,
         memory_json = '{}',
         user_overrides_json = '{}',
         cleared_before_ts = excluded.cleared_before_ts,
         updated_at = excluded.updated_at`,
    ).run(userId, now, now);
  }

  return refreshPreferenceMemory(userId);
}

export async function formatMemoryForPrompt(userId: string): Promise<string> {
  const mem = await getPreferenceMemory(userId);
  const lines: string[] = [];
  if (mem.order_count > 0) {
    lines.push(
      `Order history: ${mem.order_count} completed/active order(s), avg ₹${mem.avg_order_value_rupees ?? 0}.`,
    );
  }
  if (mem.preferred_cuisine_override) {
    lines.push(
      `User-preferred cuisine note: ${mem.preferred_cuisine_override}.`,
    );
  }
  if (mem.spice_preference) {
    lines.push(`User spice preference: ${mem.spice_preference}.`);
  }
  if (mem.user_notes) {
    lines.push(
      `User taste note (never overrides diet/allergen rules): ${mem.user_notes}`,
    );
  }
  if (mem.favorite_restaurants.length > 0) {
    lines.push(
      `Favorite restaurants: ${mem.favorite_restaurants.map((r) => `${r.restaurant_name} (${r.restaurant_id}, ${r.order_count}x)`).join(", ")}.`,
    );
  }
  if (mem.favorite_cuisines.length > 0) {
    lines.push(
      `Favorite cuisines: ${mem.favorite_cuisines.map((c) => `${c.cuisine} (${c.order_count}x)`).join(", ")}.`,
    );
  }
  if (mem.usual_order_items.length > 0) {
    lines.push(
      `Safe "usual" dishes (verified against current diet & allergens): ${mem.usual_order_items.map((d) => `${d.dish_name} (${d.dish_id}) @ ${d.restaurant_name} (${d.restaurant_id}) ₹${d.unit_price}`).join("; ")}.`,
    );
  } else if (mem.frequent_dishes.length > 0) {
    lines.push(
      "Note: Previous frequent dishes conflict with the user's current diet/allergen profile or restaurant is closed; do NOT re-add unsafe dishes.",
    );
  }
  return lines.length > 0 ? lines.join("\n") : "No saved preference memory yet.";
}
