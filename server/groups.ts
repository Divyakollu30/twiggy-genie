import crypto from "node:crypto";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { getPgDb } from "../src/db/index.ts";
import {
  dishes as dishesTable,
  groupOrderItems,
  groupOrderMembers,
  groupOrders,
  orderEvents,
  orderPreviews,
  orders,
  restaurants,
  users,
} from "../src/db/schema.ts";
import { getUserProfile } from "./auth.ts";
import {
  ensurePgCatalogSeeded,
  getDb,
  isPostgresActive,
  sanitizeDbError,
} from "./db.ts";
import {
  CITY_DEFAULT_COORDS,
  CONFIRMATION_TTL_MS,
  assertConfirmationUsable,
  assertRestaurantsOpen,
  calculateDeliveryFee,
  calculateDistanceEta,
  calculateTaxes,
  getDietaryIssues,
  normalizeDiet,
  requiresRenewedConfirmation,
} from "../src/shared/ordering.ts";
import {
  broadcastGroupEvent,
  broadcastOrderEvent,
  syncGroupMembersForBroadcast,
} from "./realtime.ts";
import { refreshPreferenceMemory } from "./memory.ts";
import { trackOrder } from "./commerce.ts";
import type {
  Allergen,
  CartItemDetailed,
  City,
  DietPreference,
  GroupOrderDetail,
  GroupOrderItem,
  GroupOrderMember,
  OrderPreview,
  OrderRecord,
  VegType,
} from "../src/shared/types.ts";

export const GROUP_INVITE_TTL_MS = 24 * 60 * 60 * 1000;

function generateInviteCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(6);
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return `TG-${code}`;
}

const ALLOWED_VEG_TYPES = new Set(["veg", "egg", "nonveg"]);
const ALLOWED_DIET_VALUES = new Set(["veg", "jain", "eggetarian", "non-veg"]);

function parseAllergensStrict(raw: string | null | undefined): {
  allergens: Allergen[];
  valid: boolean;
} {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { allergens: [], valid: false };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { allergens: [], valid: false };
    }
    if (parsed.some((entry) => typeof entry !== "string")) {
      return { allergens: [], valid: false };
    }
    return {
      allergens: parsed.map((entry) => entry.trim()) as Allergen[],
      valid: true,
    };
  } catch {
    return { allergens: [], valid: false };
  }
}

function evaluateGroupDishSafety(
  dish: {
    id: string;
    prep_minutes: number;
    veg_type: string;
    jain_friendly: boolean;
    allergens_raw: string | null | undefined;
  },
  member: {
    diet_preference: string | null;
    allergens_raw: string | null | undefined;
  },
): {
  issues: string[];
  dishAllergens: Allergen[];
  dishAllergensValid: boolean;
  memberAllergensValid: boolean;
} {
  const issues: string[] = [];
  const dishParsed = parseAllergensStrict(dish.allergens_raw);
  const memberParsed = parseAllergensStrict(member.allergens_raw);

  const vegType =
    typeof dish.veg_type === "string"
      ? dish.veg_type.trim().toLowerCase()
      : "";
  if (!ALLOWED_VEG_TYPES.has(vegType)) {
    issues.push("Dish dietary metadata is missing or unverified.");
  }
  if (!dishParsed.valid) {
    issues.push("Dish allergen metadata is missing or unverified.");
  }
  if (!memberParsed.valid) {
    issues.push(
      "Participant allergen profile metadata is missing or unverified.",
    );
  }

  let normalizedDiet: string | null = null;
  if (
    typeof member.diet_preference === "string" &&
    member.diet_preference.trim() !== ""
  ) {
    normalizedDiet = normalizeDiet(member.diet_preference);
    if (!normalizedDiet || !ALLOWED_DIET_VALUES.has(normalizedDiet)) {
      issues.push("Participant dietary preference metadata is unverified.");
      normalizedDiet = null;
    }
  }

  if (issues.length === 0) {
    issues.push(
      ...getDietaryIssues(
        {
          id: dish.id,
          prep_minutes: dish.prep_minutes,
          veg_type: vegType as VegType,
          jain_friendly: dish.jain_friendly === true,
          allergens: dishParsed.allergens,
        },
        {
          diet: normalizedDiet,
          allergens: memberParsed.allergens,
        },
      ),
    );
  }

  return {
    issues,
    dishAllergens: dishParsed.allergens,
    dishAllergensValid: dishParsed.valid,
    memberAllergensValid: memberParsed.valid,
  };
}

interface RawGroupRow {
  id: string;
  name: string;
  invite_code: string;
  invite_expires_at: number | null;
  organizer_user_id: string;
  city: string;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  budget_rupees: number | null;
  status: "OPEN" | "LOCKED" | "ORDERED" | "CANCELLED";
  linked_order_id: string | null;
  created_at: number;
  updated_at: number;
}

interface RawGroupItemWithCoords {
  id: string;
  group_id: string;
  user_id: string;
  restaurant_id: string;
  dish_id: string;
  quantity: number;
  created_at: number;
  dish_name: string;
  veg_type: string;
  jain_friendly: number;
  allergens_json: string;
  unit_price: number;
  prep_minutes: number;
  restaurant_name: string;
  restaurant_city: City;
  restaurant_is_open: number;
  restaurant_lat: number;
  restaurant_lng: number;
}

interface GroupSnapshotResult {
  groupRow: RawGroupRow;
  detail: GroupOrderDetail;
  detailedItems: CartItemDetailed[];
  restaurantIds: string[];
  restaurantNames: string[];
  snapshotJson: string;
  snapshotHash: string;
}

type PgTx = Parameters<Parameters<ReturnType<typeof getPgDb>["transaction"]>[0]>[0];
type PgQueryable = ReturnType<typeof getPgDb> | PgTx;

async function assertMemberPg(
  executor: PgQueryable,
  groupId: string,
  userId: string,
): Promise<{ role: "organizer" | "participant" }> {
  let row: { role: string } | undefined;
  try {
    const rows = await executor
      .select({ role: groupOrderMembers.role })
      .from(groupOrderMembers)
      .where(
        and(
          eq(groupOrderMembers.group_id, groupId),
          eq(groupOrderMembers.user_id, userId),
        ),
      )
      .limit(1);
    row = rows[0];
  } catch (error) {
    throw sanitizeDbError(error, "Failed to verify group membership");
  }
  if (!row) {
    throw new Error("You are not a member of this group order.");
  }
  return { role: row.role as "organizer" | "participant" };
}

function assertMemberSqlite(
  groupId: string,
  userId: string,
): { role: "organizer" | "participant" } {
  const db = getDb();
  const row = db
    .prepare(
      "SELECT role FROM group_order_members WHERE group_id = ? AND user_id = ?",
    )
    .get(groupId, userId) as { role: "organizer" | "participant" } | undefined;
  if (!row) {
    throw new Error("You are not a member of this group order.");
  }
  return row;
}

function assembleGroupSnapshot(
  groupRow: RawGroupRow,
  memberRows: Array<{
    user_id: string;
    role: "organizer" | "participant";
    joined_at: number;
    display_name: string | null;
    email: string;
    diet_preference: string | null;
    allergens_json: string;
  }>,
  itemRows: RawGroupItemWithCoords[],
): GroupSnapshotResult {
  const memberById = new Map(memberRows.map((m) => [m.user_id, m]));
  const memberTotals = new Map<string, { subtotal: number; count: number }>();
  const dietaryWarnings: string[] = [];
  const items: GroupOrderItem[] = [];
  const detailedItems: CartItemDetailed[] = [];
  const snapshotItems: Array<Record<string, unknown>> = [];
  let subtotal = 0;

  for (const r of itemRows) {
    const member = memberById.get(r.user_id);
    const safety = member
      ? evaluateGroupDishSafety(
          {
            id: r.dish_id,
            prep_minutes: r.prep_minutes,
            veg_type: r.veg_type,
            jain_friendly: r.jain_friendly === 1,
            allergens_raw: r.allergens_json,
          },
          {
            diet_preference: member.diet_preference,
            allergens_raw: member.allergens_json,
          },
        )
      : {
          issues: ["Item owner is no longer a member of this group order."],
          dishAllergens: parseAllergensStrict(r.allergens_json).allergens,
          dishAllergensValid: parseAllergensStrict(r.allergens_json).valid,
          memberAllergensValid: false,
        };

    const memberName =
      member?.display_name || member?.email.split("@")[0] || "Participant";
    for (const iss of safety.issues) {
      dietaryWarnings.push(`${memberName} — ${r.dish_name}: ${iss}`);
    }

    const lineTotal = r.unit_price * r.quantity;
    subtotal += lineTotal;
    const mt = memberTotals.get(r.user_id) ?? { subtotal: 0, count: 0 };
    mt.subtotal += lineTotal;
    mt.count += r.quantity;
    memberTotals.set(r.user_id, mt);

    items.push({
      id: r.id,
      group_id: r.group_id,
      user_id: r.user_id,
      member_name: memberName,
      restaurant_id: r.restaurant_id,
      restaurant_name: r.restaurant_name,
      restaurant_is_open: r.restaurant_is_open === 1,
      dish_id: r.dish_id,
      dish_name: r.dish_name,
      veg_type: r.veg_type as VegType,
      jain_friendly: r.jain_friendly === 1,
      allergens: safety.dishAllergens,
      unit_price: r.unit_price,
      quantity: r.quantity,
      line_total: lineTotal,
      prep_minutes: r.prep_minutes,
      dietary_issues: safety.issues,
      created_at: Number(r.created_at),
    });

    detailedItems.push({
      dish_id: r.dish_id,
      restaurant_id: r.restaurant_id,
      restaurant_name: r.restaurant_name,
      restaurant_city: r.restaurant_city,
      restaurant_is_open: r.restaurant_is_open === 1,
      restaurant_lat: r.restaurant_lat,
      restaurant_lng: r.restaurant_lng,
      dish_name: `${r.dish_name} [${memberName}]`,
      veg_type: r.veg_type as VegType,
      jain_friendly: r.jain_friendly === 1,
      spice_level: 2,
      allergens: safety.dishAllergens,
      unit_price: r.unit_price,
      quantity: r.quantity,
      line_total: lineTotal,
      prep_minutes: r.prep_minutes,
      dietary_issues: safety.issues,
    });

    snapshotItems.push({
      id: r.id,
      user_id: r.user_id,
      restaurant_id: r.restaurant_id,
      restaurant_is_open: r.restaurant_is_open === 1,
      restaurant_lat: r.restaurant_lat,
      restaurant_lng: r.restaurant_lng,
      dish_id: r.dish_id,
      quantity: r.quantity,
      unit_price: r.unit_price,
      veg_type:
        typeof r.veg_type === "string" ? r.veg_type.trim().toLowerCase() : "",
      jain_friendly: r.jain_friendly === 1,
      allergens: safety.dishAllergens.map((a) => a.toLowerCase()).sort(),
      allergens_valid: safety.dishAllergensValid,
      prep_minutes: r.prep_minutes,
    });
  }

  let eta = null;
  let deliveryFee = 0;
  let taxes = 0;
  let total = 0;

  if (itemRows.length > 0) {
    eta = calculateDistanceEta({
      prepMinutesList: itemRows.map((i) => i.prep_minutes),
      restaurantCoords: itemRows.map((i) => ({
        lat: i.restaurant_lat,
        lng: i.restaurant_lng,
        city: i.restaurant_city,
      })),
      deliveryLat: groupRow.delivery_lat,
      deliveryLng: groupRow.delivery_lng,
    });
    deliveryFee = calculateDeliveryFee(eta.distance_km, subtotal);
    taxes = calculateTaxes(subtotal);
    total = subtotal + deliveryFee + taxes;
  }

  const members: GroupOrderMember[] = memberRows.map((m) => {
    const totals = memberTotals.get(m.user_id) ?? { subtotal: 0, count: 0 };
    const parsedAllergens = parseAllergensStrict(m.allergens_json);
    return {
      user_id: m.user_id,
      display_name: m.display_name || m.email.split("@")[0],
      email: m.email,
      role: m.role,
      diet_preference: m.diet_preference as DietPreference | null,
      allergens: parsedAllergens.allergens,
      joined_at: Number(m.joined_at),
      subtotal_rupees: totals.subtotal,
      item_count: totals.count,
    };
  });

  const snapshotMembers = [...memberRows]
    .sort((a, b) => a.user_id.localeCompare(b.user_id))
    .map((m) => {
      const parsed = parseAllergensStrict(m.allergens_json);
      return {
        user_id: m.user_id,
        role: m.role,
        diet_preference: m.diet_preference ?? null,
        allergens: parsed.allergens.map((a) => a.toLowerCase()).sort(),
        allergens_valid: parsed.valid,
      };
    });

  snapshotItems.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  const inviteExpiresAt =
    groupRow.invite_expires_at ?? groupRow.created_at + GROUP_INVITE_TTL_MS;
  const inviteExpired = Number(inviteExpiresAt) <= Date.now();
  const groupBudget = groupRow.budget_rupees ?? null;
  const budgetExceeded = groupBudget !== null && total > groupBudget;
  const budgetWarning = budgetExceeded
    ? `Combined group total ₹${total} (subtotal ₹${subtotal} + delivery ₹${deliveryFee} + tax ₹${taxes}) exceeds the organizer budget of ₹${groupBudget}.`
    : null;

  const detail: GroupOrderDetail = {
    id: groupRow.id,
    name: groupRow.name,
    invite_code: groupRow.invite_code,
    invite_expires_at: Number(inviteExpiresAt),
    invite_expired: inviteExpired,
    organizer_user_id: groupRow.organizer_user_id,
    city: groupRow.city as City,
    delivery_address: groupRow.delivery_address,
    delivery_lat: groupRow.delivery_lat,
    delivery_lng: groupRow.delivery_lng,
    budget_rupees: groupBudget,
    budget_exceeded: budgetExceeded,
    budget_warning: budgetWarning,
    status: groupRow.status,
    linked_order_id: groupRow.linked_order_id,
    members,
    items,
    subtotal_rupees: subtotal,
    delivery_fee_rupees: deliveryFee,
    taxes_rupees: taxes,
    total_rupees: total,
    eta,
    requires_renewed_confirmation: requiresRenewedConfirmation(total, false),
    dietary_warnings: dietaryWarnings,
    created_at: Number(groupRow.created_at),
    updated_at: Number(groupRow.updated_at),
  };

  const canonicalSnapshot = {
    version: 1,
    group_id: groupRow.id,
    organizer_user_id: groupRow.organizer_user_id,
    city: groupRow.city,
    delivery_address: groupRow.delivery_address,
    delivery_lat: groupRow.delivery_lat,
    delivery_lng: groupRow.delivery_lng,
    budget_rupees: groupBudget,
    subtotal_rupees: subtotal,
    delivery_fee_rupees: deliveryFee,
    taxes_rupees: taxes,
    total_rupees: total,
    distance_km: eta?.distance_km ?? 0,
    prep_minutes: eta?.prep_minutes ?? 0,
    travel_minutes: eta?.travel_minutes ?? 0,
    eta_minutes: eta?.total_minutes ?? 0,
    members: snapshotMembers,
    items: snapshotItems,
  };
  const snapshotJson = JSON.stringify(canonicalSnapshot);
  const snapshotHash = crypto
    .createHash("sha256")
    .update(snapshotJson)
    .digest("hex");

  return {
    groupRow,
    detail,
    detailedItems,
    restaurantIds: Array.from(new Set(items.map((i) => i.restaurant_id))),
    restaurantNames: Array.from(new Set(items.map((i) => i.restaurant_name))),
    snapshotJson,
    snapshotHash,
  };
}

async function buildGroupSnapshotPg(
  executor: PgQueryable,
  groupId: string,
): Promise<GroupSnapshotResult> {
  let groupRow: RawGroupRow | undefined;
  let memberRows: Array<{
    user_id: string;
    role: "organizer" | "participant";
    joined_at: number;
    display_name: string | null;
    email: string;
    diet_preference: string | null;
    allergens_json: string;
  }>;
  let itemRows: RawGroupItemWithCoords[];

  try {
    const groupRows = await executor
      .select()
      .from(groupOrders)
      .where(eq(groupOrders.id, groupId))
      .limit(1);
    const rawGroup = groupRows[0];
    if (rawGroup) {
      groupRow = {
        ...rawGroup,
        invite_expires_at:
          rawGroup.invite_expires_at !== null
            ? Number(rawGroup.invite_expires_at)
            : null,
        status: rawGroup.status as RawGroupRow["status"],
        created_at: Number(rawGroup.created_at),
        updated_at: Number(rawGroup.updated_at),
      };
    }

    if (!groupRow) {
      throw new Error("Group order not found.");
    }

    const rawMembers = await executor
      .select({
        user_id: groupOrderMembers.user_id,
        role: groupOrderMembers.role,
        joined_at: groupOrderMembers.joined_at,
        display_name: users.display_name,
        email: users.email,
        diet_preference: users.diet_preference,
        allergens_json: users.allergens_json,
      })
      .from(groupOrderMembers)
      .innerJoin(users, eq(users.id, groupOrderMembers.user_id))
      .where(eq(groupOrderMembers.group_id, groupId))
      .orderBy(asc(groupOrderMembers.joined_at), asc(groupOrderMembers.user_id));

    memberRows = rawMembers.map((m) => ({
      ...m,
      role: m.role as "organizer" | "participant",
      joined_at: Number(m.joined_at),
    }));

    const rawItems = await executor
      .select({
        id: groupOrderItems.id,
        group_id: groupOrderItems.group_id,
        user_id: groupOrderItems.user_id,
        restaurant_id: groupOrderItems.restaurant_id,
        dish_id: groupOrderItems.dish_id,
        quantity: groupOrderItems.quantity,
        created_at: groupOrderItems.created_at,
        dish_name: dishesTable.name,
        veg_type: dishesTable.veg_type,
        jain_friendly: dishesTable.jain_friendly,
        allergens_json: dishesTable.allergens_json,
        unit_price: dishesTable.price,
        prep_minutes: dishesTable.prep_minutes,
        restaurant_name: restaurants.name,
        restaurant_city: restaurants.city,
        restaurant_is_open: restaurants.is_open,
        restaurant_lat: restaurants.lat,
        restaurant_lng: restaurants.lng,
      })
      .from(groupOrderItems)
      .innerJoin(dishesTable, eq(dishesTable.id, groupOrderItems.dish_id))
      .innerJoin(restaurants, eq(restaurants.id, groupOrderItems.restaurant_id))
      .where(eq(groupOrderItems.group_id, groupId))
      .orderBy(asc(groupOrderItems.created_at), asc(groupOrderItems.id));

    itemRows = rawItems.map((i) => ({
      ...i,
      restaurant_city: i.restaurant_city as City,
      created_at: Number(i.created_at),
    }));
  } catch (error) {
    if (error instanceof Error && error.message === "Group order not found.") {
      throw error;
    }
    throw sanitizeDbError(error, "Failed to load group snapshot");
  }

  return assembleGroupSnapshot(groupRow, memberRows, itemRows);
}

function buildGroupSnapshotSqlite(groupId: string): GroupSnapshotResult {
  const db = getDb();
  const groupRow = db
    .prepare("SELECT * FROM group_orders WHERE id = ?")
    .get(groupId) as RawGroupRow | undefined;
  if (!groupRow) throw new Error("Group order not found.");

  const memberRows = db
    .prepare(
      `SELECT m.user_id, m.role, m.joined_at,
              u.display_name, u.email, u.diet_preference, u.allergens_json
       FROM group_order_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.group_id = ?
       ORDER BY m.joined_at ASC, m.user_id ASC`,
    )
    .all(groupId) as Array<{
    user_id: string;
    role: "organizer" | "participant";
    joined_at: number;
    display_name: string | null;
    email: string;
    diet_preference: string | null;
    allergens_json: string;
  }>;

  const itemRows = db
    .prepare(
      `SELECT gi.id, gi.group_id, gi.user_id, gi.restaurant_id, gi.dish_id, gi.quantity, gi.created_at,
              d.name as dish_name, d.veg_type, d.jain_friendly, d.allergens_json,
              d.price as unit_price, d.prep_minutes,
              r.name as restaurant_name, r.city as restaurant_city,
              r.is_open as restaurant_is_open, r.lat as restaurant_lat, r.lng as restaurant_lng
       FROM group_order_items gi
       JOIN dishes d ON d.id = gi.dish_id
       JOIN restaurants r ON r.id = gi.restaurant_id
       WHERE gi.group_id = ?
       ORDER BY gi.created_at ASC, gi.id ASC`,
    )
    .all(groupId) as unknown as RawGroupItemWithCoords[];

  return assembleGroupSnapshot(groupRow, memberRows, itemRows);
}

export async function getGroupOrderDetail(
  groupId: string,
  requesterUserId: string,
): Promise<GroupOrderDetail> {
  if (isPostgresActive()) {
    const pg = getPgDb();
    await assertMemberPg(pg, groupId, requesterUserId);
    const { detail } = await buildGroupSnapshotPg(pg, groupId);
    syncGroupMembersForBroadcast(
      detail.id,
      detail.members.map((m) => m.user_id),
    );
    return detail;
  }

  assertMemberSqlite(groupId, requesterUserId);
  const { detail } = buildGroupSnapshotSqlite(groupId);
  syncGroupMembersForBroadcast(
    detail.id,
    detail.members.map((m) => m.user_id),
  );
  return detail;
}

export async function listUserGroups(
  userId: string,
): Promise<GroupOrderDetail[]> {
  let groupIds: string[];
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const rows = await pg
        .select({ id: groupOrders.id })
        .from(groupOrders)
        .innerJoin(
          groupOrderMembers,
          eq(groupOrderMembers.group_id, groupOrders.id),
        )
        .where(eq(groupOrderMembers.user_id, userId))
        .orderBy(desc(groupOrders.updated_at));
      groupIds = rows.map((r) => r.id);
    } catch (error) {
      throw sanitizeDbError(error, "Failed to list user group orders");
    }
  } else {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT g.id FROM group_orders g
         JOIN group_order_members m ON m.group_id = g.id
         WHERE m.user_id = ?
         ORDER BY g.updated_at DESC`,
      )
      .all(userId) as Array<{ id: string }>;
    groupIds = rows.map((r) => r.id);
  }

  return Promise.all(groupIds.map((id) => getGroupOrderDetail(id, userId)));
}

export async function createGroupOrder(
  userId: string,
  input: {
    name: string;
    city?: City;
    deliveryAddress?: string;
    budgetRupees?: number | null;
    inviteTtlMs?: number;
  },
): Promise<GroupOrderDetail> {
  const user = await getUserProfile(userId);
  if (!user) throw new Error("User not found.");

  const name = input.name.trim().slice(0, 80) || "Team Lunch";
  const city: City =
    input.city && input.city in CITY_DEFAULT_COORDS
      ? input.city
      : user.preferred_city ?? "Bengaluru";
  const defaults = CITY_DEFAULT_COORDS[city];
  const address =
    input.deliveryAddress?.trim() || user.delivery_address || defaults.address;
  const lat = user.delivery_lat ?? defaults.lat;
  const lng = user.delivery_lng ?? defaults.lng;

  let budgetRupees: number | null = null;
  if (input.budgetRupees !== undefined && input.budgetRupees !== null) {
    const n = Number(input.budgetRupees);
    if (!Number.isFinite(n) || n < 0 || n > 200000) {
      throw new Error(
        "Group budget must be a finite number between 0 and 200000.",
      );
    }
    budgetRupees = Math.round(n);
  }

  const groupId = `grp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const now = Date.now();
  const ttlMs =
    typeof input.inviteTtlMs === "number" && Number.isFinite(input.inviteTtlMs)
      ? Math.max(1000, Math.min(input.inviteTtlMs, 7 * 24 * 60 * 60 * 1000))
      : GROUP_INVITE_TTL_MS;
  const inviteExpiresAt = now + ttlMs;

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      let inviteCode = generateInviteCode();
      for (let i = 0; i < 8; i++) {
        const collision = await pg
          .select({ id: groupOrders.id })
          .from(groupOrders)
          .where(eq(groupOrders.invite_code, inviteCode))
          .limit(1);
        if (collision.length === 0) break;
        inviteCode = generateInviteCode();
      }

      await pg.transaction(async (tx) => {
        await tx.insert(groupOrders).values({
          id: groupId,
          name,
          invite_code: inviteCode,
          invite_expires_at: inviteExpiresAt,
          organizer_user_id: userId,
          city,
          delivery_address: address,
          delivery_lat: lat,
          delivery_lng: lng,
          budget_rupees: budgetRupees,
          status: "OPEN",
          linked_order_id: null,
          created_at: now,
          updated_at: now,
        });

        await tx.insert(groupOrderMembers).values({
          group_id: groupId,
          user_id: userId,
          role: "organizer",
          diet_snapshot: user.diet_preference,
          allergens_snapshot_json: JSON.stringify(user.allergens ?? []),
          joined_at: now,
        });
      });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to create group order");
    }
  } else {
    const db = getDb();
    let inviteCode = generateInviteCode();
    while (
      db
        .prepare("SELECT id FROM group_orders WHERE invite_code = ?")
        .get(inviteCode)
    ) {
      inviteCode = generateInviteCode();
    }

    db.exec("BEGIN");
    try {
      db.prepare(
        `INSERT INTO group_orders (
          id, name, invite_code, invite_expires_at, organizer_user_id, city, delivery_address,
          delivery_lat, delivery_lng, budget_rupees, status, linked_order_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', NULL, ?, ?)`,
      ).run(
        groupId,
        name,
        inviteCode,
        inviteExpiresAt,
        userId,
        city,
        address,
        lat,
        lng,
        budgetRupees,
        now,
        now,
      );

      db.prepare(
        `INSERT INTO group_order_members (
          group_id, user_id, role, diet_snapshot, allergens_snapshot_json, joined_at
        ) VALUES (?, ?, 'organizer', ?, ?, ?)`,
      ).run(
        groupId,
        userId,
        user.diet_preference,
        JSON.stringify(user.allergens ?? []),
        now,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const detail = await getGroupOrderDetail(groupId, userId);
  broadcastGroupEvent(detail);
  return detail;
}

export async function joinGroupByInviteCode(
  userId: string,
  inviteCodeRaw: string,
): Promise<GroupOrderDetail> {
  const user = await getUserProfile(userId);
  if (!user) throw new Error("User not found.");

  const code = inviteCodeRaw.trim().toUpperCase();
  let groupRow:
    | {
        id: string;
        status: string;
        invite_expires_at: number | null;
        created_at: number;
      }
    | undefined;

  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      const rows = await pg
        .select({
          id: groupOrders.id,
          status: groupOrders.status,
          invite_expires_at: groupOrders.invite_expires_at,
          created_at: groupOrders.created_at,
        })
        .from(groupOrders)
        .where(sql`UPPER(${groupOrders.invite_code}) = ${code}`)
        .limit(1);
      if (rows[0]) {
        groupRow = {
          id: rows[0].id,
          status: rows[0].status,
          invite_expires_at:
            rows[0].invite_expires_at !== null
              ? Number(rows[0].invite_expires_at)
              : null,
          created_at: Number(rows[0].created_at),
        };
      }
    } catch (error) {
      throw sanitizeDbError(error, "Failed to look up group invite code");
    }
  } else {
    const db = getDb();
    groupRow = db
      .prepare(
        "SELECT id, status, invite_expires_at, created_at FROM group_orders WHERE UPPER(invite_code) = ?",
      )
      .get(code) as typeof groupRow;
  }

  if (!groupRow) {
    throw new Error(`No group order found for invite code "${code}".`);
  }
  if (groupRow.status === "ORDERED" || groupRow.status === "CANCELLED") {
    throw new Error("This group order is already closed.");
  }
  const expiresAt =
    groupRow.invite_expires_at ?? groupRow.created_at + GROUP_INVITE_TTL_MS;
  if (expiresAt <= Date.now()) {
    throw new Error(
      "This group invite code has expired. Ask the organizer to create a new group order.",
    );
  }

  const now = Date.now();
  if (isPostgresActive()) {
    try {
      const pg = getPgDb();
      await pg.transaction(async (tx) => {
        await tx
          .insert(groupOrderMembers)
          .values({
            group_id: groupRow!.id,
            user_id: userId,
            role: "participant",
            diet_snapshot: user.diet_preference,
            allergens_snapshot_json: JSON.stringify(user.allergens ?? []),
            joined_at: now,
          })
          .onConflictDoNothing();
        await tx
          .update(groupOrders)
          .set({ updated_at: now })
          .where(eq(groupOrders.id, groupRow!.id));
      });
    } catch (error) {
      throw sanitizeDbError(error, "Failed to join group order");
    }
  } else {
    const db = getDb();
    db.prepare(
      `INSERT INTO group_order_members (
        group_id, user_id, role, diet_snapshot, allergens_snapshot_json, joined_at
      ) VALUES (?, ?, 'participant', ?, ?, ?)
      ON CONFLICT(group_id, user_id) DO NOTHING`,
    ).run(
      groupRow.id,
      userId,
      user.diet_preference,
      JSON.stringify(user.allergens ?? []),
      now,
    );
    db.prepare("UPDATE group_orders SET updated_at = ? WHERE id = ?").run(
      now,
      groupRow.id,
    );
  }

  const detail = await getGroupOrderDetail(groupRow.id, userId);
  broadcastGroupEvent(detail);
  return detail;
}

export async function addGroupOrderItem(
  userId: string,
  groupId: string,
  input: { dishId: string; quantity?: number },
): Promise<GroupOrderDetail> {
  const qty = input.quantity ?? 1;
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
    throw new Error("Quantity must be between 1 and 50.");
  }
  const trimmedDishId = input.dishId.trim();

  if (isPostgresActive()) {
    await ensurePgCatalogSeeded();
    const pg = getPgDb();
    await pg.transaction(async (tx) => {
      await assertMemberPg(tx, groupId, userId);

      let groupRow: { status: string } | undefined;
      try {
        const gRows = await tx
          .select({ status: groupOrders.status })
          .from(groupOrders)
          .where(eq(groupOrders.id, groupId))
          .limit(1);
        groupRow = gRows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to load group order status");
      }
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status !== "OPEN") {
        throw new Error(
          `Group cart is ${groupRow.status} and cannot accept new items.`,
        );
      }

      let dishRow:
        | {
            id: string;
            restaurant_id: string;
            name: string;
            veg_type: string;
            jain_friendly: number;
            allergens_json: string;
            prep_minutes: number;
            r_is_open: number;
            r_name: string;
          }
        | undefined;
      let userRow:
        | { diet_preference: string | null; allergens_json: string }
        | undefined;
      try {
        const dRows = await tx
          .select({
            id: dishesTable.id,
            restaurant_id: dishesTable.restaurant_id,
            name: dishesTable.name,
            veg_type: dishesTable.veg_type,
            jain_friendly: dishesTable.jain_friendly,
            allergens_json: dishesTable.allergens_json,
            prep_minutes: dishesTable.prep_minutes,
            r_is_open: restaurants.is_open,
            r_name: restaurants.name,
          })
          .from(dishesTable)
          .innerJoin(restaurants, eq(restaurants.id, dishesTable.restaurant_id))
          .where(sql`UPPER(${dishesTable.id}) = UPPER(${trimmedDishId})`)
          .limit(1);
        dishRow = dRows[0];

        const uRows = await tx
          .select({
            diet_preference: users.diet_preference,
            allergens_json: users.allergens_json,
          })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);
        userRow = uRows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to verify dish for group cart");
      }

      if (!dishRow) throw new Error(`Dish ${input.dishId} not found.`);
      if (dishRow.r_is_open !== 1) {
        throw new Error(
          `Cannot add "${dishRow.name}" because ${dishRow.r_name} (${dishRow.restaurant_id}) is currently closed.`,
        );
      }
      if (!userRow) throw new Error("User not found.");

      const safety = evaluateGroupDishSafety(
        {
          id: dishRow.id,
          prep_minutes: dishRow.prep_minutes,
          veg_type: dishRow.veg_type,
          jain_friendly: dishRow.jain_friendly === 1,
          allergens_raw: dishRow.allergens_json,
        },
        {
          diet_preference: userRow.diet_preference,
          allergens_raw: userRow.allergens_json,
        },
      );
      if (safety.issues.length > 0) {
        throw new Error(
          `Dietary/allergen safeguard blocked "${dishRow.name}" (${dishRow.id}) for your profile: ${safety.issues.join(" ")}`,
        );
      }

      const now = Date.now();
      try {
        const existingRows = await tx
          .select({
            id: groupOrderItems.id,
            quantity: groupOrderItems.quantity,
          })
          .from(groupOrderItems)
          .where(
            and(
              eq(groupOrderItems.group_id, groupId),
              eq(groupOrderItems.user_id, userId),
              eq(groupOrderItems.dish_id, dishRow.id),
            ),
          )
          .limit(1);
        const existing = existingRows[0];
        if (existing) {
          await tx
            .update(groupOrderItems)
            .set({ quantity: Math.min(50, existing.quantity + qty) })
            .where(eq(groupOrderItems.id, existing.id));
        } else {
          await tx.insert(groupOrderItems).values({
            id: `gi_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
            group_id: groupId,
            user_id: userId,
            restaurant_id: dishRow.restaurant_id,
            dish_id: dishRow.id,
            quantity: qty,
            created_at: now,
          });
        }
        await tx
          .update(groupOrders)
          .set({ updated_at: now })
          .where(eq(groupOrders.id, groupId));
      } catch (error) {
        throw sanitizeDbError(error, "Failed to insert group order item");
      }
    });
  } else {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      assertMemberSqlite(groupId, userId);

      const groupRow = db
        .prepare("SELECT status FROM group_orders WHERE id = ?")
        .get(groupId) as { status: string } | undefined;
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status !== "OPEN") {
        throw new Error(
          `Group cart is ${groupRow.status} and cannot accept new items.`,
        );
      }

      const dishRow = db
        .prepare(
          `SELECT d.*, r.is_open as r_is_open, r.name as r_name
           FROM dishes d
           JOIN restaurants r ON r.id = d.restaurant_id
           WHERE UPPER(d.id) = UPPER(?)`,
        )
        .get(trimmedDishId) as
        | {
            id: string;
            restaurant_id: string;
            name: string;
            veg_type: string;
            jain_friendly: number;
            allergens_json: string;
            prep_minutes: number;
            r_is_open: number;
            r_name: string;
          }
        | undefined;

      if (!dishRow) throw new Error(`Dish ${input.dishId} not found.`);
      if (dishRow.r_is_open !== 1) {
        throw new Error(
          `Cannot add "${dishRow.name}" because ${dishRow.r_name} (${dishRow.restaurant_id}) is currently closed.`,
        );
      }

      const userRow = db
        .prepare("SELECT diet_preference, allergens_json FROM users WHERE id = ?")
        .get(userId) as
        | { diet_preference: string | null; allergens_json: string }
        | undefined;
      if (!userRow) throw new Error("User not found.");

      const safety = evaluateGroupDishSafety(
        {
          id: dishRow.id,
          prep_minutes: dishRow.prep_minutes,
          veg_type: dishRow.veg_type,
          jain_friendly: dishRow.jain_friendly === 1,
          allergens_raw: dishRow.allergens_json,
        },
        {
          diet_preference: userRow.diet_preference,
          allergens_raw: userRow.allergens_json,
        },
      );
      if (safety.issues.length > 0) {
        throw new Error(
          `Dietary/allergen safeguard blocked "${dishRow.name}" (${dishRow.id}) for your profile: ${safety.issues.join(" ")}`,
        );
      }

      const now = Date.now();
      const existing = db
        .prepare(
          "SELECT id, quantity FROM group_order_items WHERE group_id = ? AND user_id = ? AND dish_id = ?",
        )
        .get(groupId, userId, dishRow.id) as
        | { id: string; quantity: number }
        | undefined;

      if (existing) {
        db.prepare("UPDATE group_order_items SET quantity = ? WHERE id = ?").run(
          Math.min(50, existing.quantity + qty),
          existing.id,
        );
      } else {
        db.prepare(
          `INSERT INTO group_order_items (id, group_id, user_id, restaurant_id, dish_id, quantity, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          `gi_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          groupId,
          userId,
          dishRow.restaurant_id,
          dishRow.id,
          qty,
          now,
        );
      }
      db.prepare("UPDATE group_orders SET updated_at = ? WHERE id = ?").run(
        now,
        groupId,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const detail = await getGroupOrderDetail(groupId, userId);
  broadcastGroupEvent(detail);
  return detail;
}

export async function updateGroupOrderItem(
  userId: string,
  groupId: string,
  itemId: string,
  quantity: number,
): Promise<GroupOrderDetail> {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new Error("Quantity must be between 0 and 50.");
  }

  if (isPostgresActive()) {
    const pg = getPgDb();
    await pg.transaction(async (tx) => {
      const member = await assertMemberPg(tx, groupId, userId);

      let groupRow: { status: string } | undefined;
      try {
        const gRows = await tx
          .select({ status: groupOrders.status })
          .from(groupOrders)
          .where(eq(groupOrders.id, groupId))
          .limit(1);
        groupRow = gRows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to load group order");
      }
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status !== "OPEN") {
        throw new Error(
          `Group cart is ${groupRow.status} and cannot be modified. Unlock the group cart first.`,
        );
      }

      let item:
        | {
            id: string;
            user_id: string;
            dish_id: string;
            name: string;
            veg_type: string;
            jain_friendly: number;
            allergens_json: string;
            prep_minutes: number;
            r_is_open: number;
            r_name: string;
            r_id: string;
          }
        | undefined;
      try {
        const rows = await tx
          .select({
            id: groupOrderItems.id,
            user_id: groupOrderItems.user_id,
            dish_id: groupOrderItems.dish_id,
            name: dishesTable.name,
            veg_type: dishesTable.veg_type,
            jain_friendly: dishesTable.jain_friendly,
            allergens_json: dishesTable.allergens_json,
            prep_minutes: dishesTable.prep_minutes,
            r_is_open: restaurants.is_open,
            r_name: restaurants.name,
            r_id: restaurants.id,
          })
          .from(groupOrderItems)
          .innerJoin(dishesTable, eq(dishesTable.id, groupOrderItems.dish_id))
          .innerJoin(
            restaurants,
            eq(restaurants.id, groupOrderItems.restaurant_id),
          )
          .where(
            and(
              eq(groupOrderItems.id, itemId),
              eq(groupOrderItems.group_id, groupId),
            ),
          )
          .limit(1);
        item = rows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to look up group item");
      }
      if (!item) throw new Error("Group item not found.");

      if (item.user_id !== userId && member.role !== "organizer") {
        throw new Error(
          "You can only modify your own items in this group order.",
        );
      }

      if (quantity === 0) {
        try {
          await tx
            .delete(groupOrderItems)
            .where(
              and(
                eq(groupOrderItems.id, itemId),
                eq(groupOrderItems.group_id, groupId),
              ),
            );
        } catch (error) {
          throw sanitizeDbError(error, "Failed to delete group item");
        }
      } else {
        if (item.r_is_open !== 1) {
          throw new Error(
            `Cannot update "${item.name}" because ${item.r_name} (${item.r_id}) is currently closed.`,
          );
        }
        let ownerRow:
          | { diet_preference: string | null; allergens_json: string }
          | undefined;
        try {
          const owners = await tx
            .select({
              diet_preference: users.diet_preference,
              allergens_json: users.allergens_json,
            })
            .from(users)
            .where(eq(users.id, item.user_id))
            .limit(1);
          ownerRow = owners[0];
        } catch (error) {
          throw sanitizeDbError(error, "Failed to load group item owner");
        }
        if (!ownerRow) throw new Error("Item owner profile not found.");

        const safety = evaluateGroupDishSafety(
          {
            id: item.dish_id,
            prep_minutes: item.prep_minutes,
            veg_type: item.veg_type,
            jain_friendly: item.jain_friendly === 1,
            allergens_raw: item.allergens_json,
          },
          {
            diet_preference: ownerRow.diet_preference,
            allergens_raw: ownerRow.allergens_json,
          },
        );
        if (safety.issues.length > 0) {
          throw new Error(
            `Dietary/allergen safeguard blocked quantity update for "${item.name}": ${safety.issues.join(" ")}`,
          );
        }
        try {
          await tx
            .update(groupOrderItems)
            .set({ quantity })
            .where(
              and(
                eq(groupOrderItems.id, itemId),
                eq(groupOrderItems.group_id, groupId),
              ),
            );
        } catch (error) {
          throw sanitizeDbError(error, "Failed to update group item");
        }
      }

      try {
        await tx
          .update(groupOrders)
          .set({ updated_at: Date.now() })
          .where(eq(groupOrders.id, groupId));
      } catch (error) {
        throw sanitizeDbError(error, "Failed to update group timestamp");
      }
    });
  } else {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const member = assertMemberSqlite(groupId, userId);

      const groupRow = db
        .prepare("SELECT status FROM group_orders WHERE id = ?")
        .get(groupId) as { status: string } | undefined;
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status !== "OPEN") {
        throw new Error(
          `Group cart is ${groupRow.status} and cannot be modified. Unlock the group cart first.`,
        );
      }

      const item = db
        .prepare(
          `SELECT gi.id, gi.user_id, gi.dish_id, d.name, d.veg_type, d.jain_friendly, d.allergens_json, d.prep_minutes,
                  r.is_open as r_is_open, r.name as r_name, r.id as r_id
           FROM group_order_items gi
           JOIN dishes d ON d.id = gi.dish_id
           JOIN restaurants r ON r.id = gi.restaurant_id
           WHERE gi.id = ? AND gi.group_id = ?`,
        )
        .get(itemId, groupId) as
        | {
            id: string;
            user_id: string;
            dish_id: string;
            name: string;
            veg_type: string;
            jain_friendly: number;
            allergens_json: string;
            prep_minutes: number;
            r_is_open: number;
            r_name: string;
            r_id: string;
          }
        | undefined;
      if (!item) throw new Error("Group item not found.");

      if (item.user_id !== userId && member.role !== "organizer") {
        throw new Error(
          "You can only modify your own items in this group order.",
        );
      }

      if (quantity === 0) {
        db.prepare(
          "DELETE FROM group_order_items WHERE id = ? AND group_id = ?",
        ).run(itemId, groupId);
      } else {
        if (item.r_is_open !== 1) {
          throw new Error(
            `Cannot update "${item.name}" because ${item.r_name} (${item.r_id}) is currently closed.`,
          );
        }
        const ownerRow = db
          .prepare(
            "SELECT diet_preference, allergens_json FROM users WHERE id = ?",
          )
          .get(item.user_id) as
          | { diet_preference: string | null; allergens_json: string }
          | undefined;
        if (!ownerRow) throw new Error("Item owner profile not found.");

        const safety = evaluateGroupDishSafety(
          {
            id: item.dish_id,
            prep_minutes: item.prep_minutes,
            veg_type: item.veg_type,
            jain_friendly: item.jain_friendly === 1,
            allergens_raw: item.allergens_json,
          },
          {
            diet_preference: ownerRow.diet_preference,
            allergens_raw: ownerRow.allergens_json,
          },
        );
        if (safety.issues.length > 0) {
          throw new Error(
            `Dietary/allergen safeguard blocked quantity update for "${item.name}": ${safety.issues.join(" ")}`,
          );
        }
        db.prepare(
          "UPDATE group_order_items SET quantity = ? WHERE id = ? AND group_id = ?",
        ).run(quantity, itemId, groupId);
      }

      db.prepare("UPDATE group_orders SET updated_at = ? WHERE id = ?").run(
        Date.now(),
        groupId,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const detail = await getGroupOrderDetail(groupId, userId);
  broadcastGroupEvent(detail);
  return detail;
}

export async function setGroupLockState(
  organizerUserId: string,
  groupId: string,
  locked: boolean,
): Promise<GroupOrderDetail> {
  const now = Date.now();

  if (isPostgresActive()) {
    const pg = getPgDb();
    await pg.transaction(async (tx) => {
      const member = await assertMemberPg(tx, groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error(
          "Only the group organizer can lock or unlock the group cart.",
        );
      }
      let groupRow: { status: string } | undefined;
      try {
        const gRows = await tx
          .select({ status: groupOrders.status })
          .from(groupOrders)
          .where(eq(groupOrders.id, groupId))
          .limit(1);
        groupRow = gRows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to read group status");
      }
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status === "ORDERED" || groupRow.status === "CANCELLED") {
        throw new Error(
          `Cannot change lock state when group is ${groupRow.status}.`,
        );
      }

      const nextStatus = locked ? "LOCKED" : "OPEN";
      try {
        await tx
          .update(groupOrders)
          .set({ status: nextStatus, updated_at: now })
          .where(eq(groupOrders.id, groupId));
        if (!locked) {
          await tx
            .update(orderPreviews)
            .set({ expires_at: now })
            .where(
              and(
                eq(orderPreviews.group_id, groupId),
                isNull(orderPreviews.used_at),
                gt(orderPreviews.expires_at, now),
              ),
            );
        }
      } catch (error) {
        throw sanitizeDbError(error, "Failed to update group lock state");
      }
    });
  } else {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const member = assertMemberSqlite(groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error(
          "Only the group organizer can lock or unlock the group cart.",
        );
      }
      const groupRow = db
        .prepare("SELECT status FROM group_orders WHERE id = ?")
        .get(groupId) as { status: string } | undefined;
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status === "ORDERED" || groupRow.status === "CANCELLED") {
        throw new Error(
          `Cannot change lock state when group is ${groupRow.status}.`,
        );
      }

      const nextStatus = locked ? "LOCKED" : "OPEN";
      db.prepare(
        "UPDATE group_orders SET status = ?, updated_at = ? WHERE id = ?",
      ).run(nextStatus, now, groupId);
      if (!locked) {
        db.prepare(
          "UPDATE order_previews SET expires_at = ? WHERE group_id = ? AND used_at IS NULL AND expires_at > ?",
        ).run(now, groupId, now);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const detail = await getGroupOrderDetail(groupId, organizerUserId);
  broadcastGroupEvent(detail);
  return detail;
}

export async function previewGroupOrder(
  organizerUserId: string,
  groupId: string,
): Promise<OrderPreview> {
  const now = Date.now();
  const expiresAt = now + CONFIRMATION_TTL_MS;
  const confirmationId = `gprv_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

  let snapshot!: GroupSnapshotResult;

  if (isPostgresActive()) {
    const pg = getPgDb();
    await pg.transaction(async (tx) => {
      const member = await assertMemberPg(tx, groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error(
          "Only the group organizer can preview and finalize the group order.",
        );
      }

      snapshot = await buildGroupSnapshotPg(tx, groupId);
      const {
        detail,
        detailedItems,
        restaurantIds,
        restaurantNames,
        snapshotJson,
        snapshotHash,
      } = snapshot;

      if (detail.status === "ORDERED") {
        throw new Error("This group order has already been placed.");
      }
      if (detail.status === "CANCELLED") {
        throw new Error("This group order has been cancelled.");
      }
      if (detail.status !== "LOCKED") {
        throw new Error(
          "Group order must be locked before generating the final preview confirmation.",
        );
      }
      if (detail.items.length === 0) {
        throw new Error("Group cart is empty.");
      }

      assertRestaurantsOpen(detail.items.map((i) => i.restaurant_is_open));

      if (detail.dietary_warnings.length > 0) {
        throw new Error(
          `Cannot finalize group order due to participant dietary/allergen conflicts: ${detail.dietary_warnings.join(" ")}`,
        );
      }

      if (detail.budget_exceeded && detail.budget_warning) {
        throw new Error(detail.budget_warning);
      }

      try {
        await tx.insert(orderPreviews).values({
          id: confirmationId,
          user_id: organizerUserId,
          group_id: groupId,
          snapshot_hash: snapshotHash,
          snapshot_json: snapshotJson,
          items_json: JSON.stringify(detailedItems),
          restaurant_ids_json: JSON.stringify(restaurantIds),
          restaurant_names_json: JSON.stringify(restaurantNames),
          subtotal_rupees: detail.subtotal_rupees,
          delivery_fee_rupees: detail.delivery_fee_rupees,
          taxes_rupees: detail.taxes_rupees,
          total_rupees: detail.total_rupees,
          eta_minutes: detail.eta!.total_minutes,
          prep_minutes: detail.eta!.prep_minutes,
          travel_minutes: detail.eta!.travel_minutes,
          distance_km: detail.eta!.distance_km,
          dietary_warnings_json: "[]",
          requires_renewed_confirmation: detail.requires_renewed_confirmation
            ? 1
            : 0,
          delivery_address: detail.delivery_address,
          delivery_lat: detail.delivery_lat,
          delivery_lng: detail.delivery_lng,
          created_at: now,
          expires_at: expiresAt,
          used_at: null,
        });
      } catch (error) {
        throw sanitizeDbError(error, "Failed to insert group preview");
      }
    });
  } else {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const member = assertMemberSqlite(groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error(
          "Only the group organizer can preview and finalize the group order.",
        );
      }

      snapshot = buildGroupSnapshotSqlite(groupId);
      const {
        detail,
        detailedItems,
        restaurantIds,
        restaurantNames,
        snapshotJson,
        snapshotHash,
      } = snapshot;

      if (detail.status === "ORDERED") {
        throw new Error("This group order has already been placed.");
      }
      if (detail.status === "CANCELLED") {
        throw new Error("This group order has been cancelled.");
      }
      if (detail.status !== "LOCKED") {
        throw new Error(
          "Group order must be locked before generating the final preview confirmation.",
        );
      }
      if (detail.items.length === 0) {
        throw new Error("Group cart is empty.");
      }

      assertRestaurantsOpen(detail.items.map((i) => i.restaurant_is_open));

      if (detail.dietary_warnings.length > 0) {
        throw new Error(
          `Cannot finalize group order due to participant dietary/allergen conflicts: ${detail.dietary_warnings.join(" ")}`,
        );
      }

      if (detail.budget_exceeded && detail.budget_warning) {
        throw new Error(detail.budget_warning);
      }

      db.prepare(
        `INSERT INTO order_previews (
          id, user_id, group_id, snapshot_hash, snapshot_json,
          items_json, restaurant_ids_json, restaurant_names_json,
          subtotal_rupees, delivery_fee_rupees, taxes_rupees, total_rupees,
          eta_minutes, prep_minutes, travel_minutes, distance_km,
          dietary_warnings_json, requires_renewed_confirmation,
          delivery_address, delivery_lat, delivery_lng, created_at, expires_at, used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(
        confirmationId,
        organizerUserId,
        groupId,
        snapshotHash,
        snapshotJson,
        JSON.stringify(detailedItems),
        JSON.stringify(restaurantIds),
        JSON.stringify(restaurantNames),
        detail.subtotal_rupees,
        detail.delivery_fee_rupees,
        detail.taxes_rupees,
        detail.total_rupees,
        detail.eta!.total_minutes,
        detail.eta!.prep_minutes,
        detail.eta!.travel_minutes,
        detail.eta!.distance_km,
        detail.requires_renewed_confirmation ? 1 : 0,
        detail.delivery_address,
        detail.delivery_lat,
        detail.delivery_lng,
        now,
        expiresAt,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  return {
    confirmation_id: confirmationId,
    user_id: organizerUserId,
    group_id: groupId,
    snapshot_hash: snapshot.snapshotHash,
    items: snapshot.detailedItems,
    restaurant_ids: snapshot.restaurantIds,
    restaurant_names: snapshot.restaurantNames,
    subtotal_rupees: snapshot.detail.subtotal_rupees,
    delivery_fee_rupees: snapshot.detail.delivery_fee_rupees,
    taxes_rupees: snapshot.detail.taxes_rupees,
    total_rupees: snapshot.detail.total_rupees,
    eta: snapshot.detail.eta!,
    dietary_warnings: [],
    requires_renewed_confirmation: snapshot.detail.requires_renewed_confirmation,
    profile_budget_rupees: snapshot.detail.budget_rupees,
    budget_exceeded: false,
    budget_warning: null,
    delivery_address: snapshot.detail.delivery_address,
    delivery_lat: snapshot.detail.delivery_lat,
    delivery_lng: snapshot.detail.delivery_lng,
    created_at: now,
    expires_at: expiresAt,
    used_at: null,
  };
}

export async function placeGroupOrder(
  organizerUserId: string,
  groupId: string,
  input: {
    confirmationId: string;
    explicitConfirm: boolean;
    renewedBudgetConfirm?: boolean;
  },
): Promise<{ group: GroupOrderDetail; order: OrderRecord }> {
  const confirmationId =
    typeof input.confirmationId === "string" ? input.confirmationId.trim() : "";
  if (!confirmationId) {
    throw new Error("A valid group order preview confirmation is required.");
  }
  if (!input.explicitConfirm) {
    throw new Error(
      "Explicit organizer confirmation is required before placing the group order.",
    );
  }

  const now = Date.now();
  const orderId = `ORD-G${crypto.randomUUID().replace(/-/g, "").slice(0, 7).toUpperCase()}`;

  if (isPostgresActive()) {
    const pg = getPgDb();
    await pg.transaction(async (tx) => {
      const member = await assertMemberPg(tx, groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error("Only the group organizer can place the group order.");
      }

      let previewRow:
        | {
            id: string;
            user_id: string;
            group_id: string | null;
            snapshot_hash: string | null;
            snapshot_json: string | null;
            subtotal_rupees: number;
            delivery_fee_rupees: number;
            taxes_rupees: number;
            total_rupees: number;
            expires_at: number;
            used_at: number | null;
          }
        | undefined;
      try {
        const pRows = await tx
          .select({
            id: orderPreviews.id,
            user_id: orderPreviews.user_id,
            group_id: orderPreviews.group_id,
            snapshot_hash: orderPreviews.snapshot_hash,
            snapshot_json: orderPreviews.snapshot_json,
            subtotal_rupees: orderPreviews.subtotal_rupees,
            delivery_fee_rupees: orderPreviews.delivery_fee_rupees,
            taxes_rupees: orderPreviews.taxes_rupees,
            total_rupees: orderPreviews.total_rupees,
            expires_at: orderPreviews.expires_at,
            used_at: orderPreviews.used_at,
          })
          .from(orderPreviews)
          .where(eq(orderPreviews.id, confirmationId))
          .limit(1);
        previewRow = pRows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to look up group preview");
      }

      if (!previewRow) {
        throw new Error("A valid order preview confirmation is required.");
      }
      if (previewRow.user_id !== organizerUserId) {
        throw new Error("This order confirmation belongs to another account.");
      }
      if (!previewRow.group_id) {
        throw new Error(
          "An individual-order confirmation cannot authorize a group order. Generate a group preview first.",
        );
      }
      if (previewRow.group_id !== groupId) {
        throw new Error("This confirmation belongs to another group order.");
      }
      if (previewRow.used_at !== null) {
        throw new Error("This order confirmation has already been used.");
      }

      const live = await buildGroupSnapshotPg(tx, groupId);
      const {
        detail,
        detailedItems,
        restaurantIds,
        restaurantNames,
        snapshotHash,
      } = live;

      if (detail.status === "ORDERED") {
        throw new Error("This group order has already been placed.");
      }
      if (detail.status === "CANCELLED") {
        throw new Error("This group order has been cancelled.");
      }
      if (detail.status !== "LOCKED") {
        throw new Error("Group order must remain locked before placing the order.");
      }

      assertConfirmationUsable(
        {
          id: previewRow.id,
          userId: previewRow.user_id,
          groupId: previewRow.group_id,
          expiresAt: Number(previewRow.expires_at),
          usedAt:
            previewRow.used_at !== null ? Number(previewRow.used_at) : null,
        },
        organizerUserId,
        now,
        groupId,
      );

      if (detail.items.length === 0) {
        throw new Error("Group cart is empty.");
      }

      assertRestaurantsOpen(detail.items.map((i) => i.restaurant_is_open));

      if (detail.dietary_warnings.length > 0) {
        throw new Error(
          `Cannot place group order due to participant dietary/allergen conflicts: ${detail.dietary_warnings.join(" ")}`,
        );
      }

      if (detail.budget_exceeded && detail.budget_warning) {
        throw new Error(detail.budget_warning);
      }

      if (!previewRow.snapshot_hash || previewRow.snapshot_hash !== snapshotHash) {
        let budgetChanged = false;
        if (previewRow.snapshot_json) {
          try {
            const parsedSnap = JSON.parse(previewRow.snapshot_json) as {
              budget_rupees?: number | null;
            };
            if ((parsedSnap.budget_rupees ?? null) !== detail.budget_rupees) {
              budgetChanged = true;
            }
          } catch {
            // treat malformed snapshot JSON as stale
          }
        }
        throw new Error(
          budgetChanged
            ? "This group preview is stale because the organizer budget changed after preview. Please generate a new preview confirmation."
            : "This group preview is stale because the basket, participant restrictions, delivery details, or pricing changed after preview. Please generate a new preview confirmation.",
        );
      }

      if (
        detail.subtotal_rupees !== previewRow.subtotal_rupees ||
        detail.delivery_fee_rupees !== previewRow.delivery_fee_rupees ||
        detail.taxes_rupees !== previewRow.taxes_rupees ||
        detail.total_rupees !== previewRow.total_rupees
      ) {
        throw new Error(
          "Group order pricing changed since preview. Please generate a new preview confirmation.",
        );
      }

      if (
        requiresRenewedConfirmation(
          detail.total_rupees,
          Boolean(input.renewedBudgetConfirm),
        )
      ) {
        throw new Error(
          `Group order total (₹${detail.total_rupees}) exceeds ₹2,000. Renewed explicit confirmation is required.`,
        );
      }

      let claimRows: Array<{ id: string }>;
      try {
        claimRows = await tx
          .update(orderPreviews)
          .set({ used_at: now })
          .where(
            and(
              eq(orderPreviews.id, previewRow.id),
              eq(orderPreviews.user_id, organizerUserId),
              eq(orderPreviews.group_id, groupId),
              isNull(orderPreviews.used_at),
              gt(orderPreviews.expires_at, now),
            ),
          )
          .returning({ id: orderPreviews.id });
      } catch (error) {
        throw sanitizeDbError(error, "Failed to claim group preview confirmation");
      }
      if (claimRows.length !== 1) {
        throw new Error("This order confirmation has already been used.");
      }

      let groupClaimRows: Array<{ id: string }>;
      try {
        groupClaimRows = await tx
          .update(groupOrders)
          .set({ status: "ORDERED", linked_order_id: orderId, updated_at: now })
          .where(
            and(eq(groupOrders.id, groupId), eq(groupOrders.status, "LOCKED")),
          )
          .returning({ id: groupOrders.id });
      } catch (error) {
        throw sanitizeDbError(error, "Failed to lock group order for placement");
      }
      if (groupClaimRows.length !== 1) {
        throw new Error(
          "Group order state changed concurrently and could not be placed.",
        );
      }

      try {
        await tx.insert(orders).values({
          id: orderId,
          user_id: organizerUserId,
          preview_id: previewRow.id,
          group_id: groupId,
          status: "PLACED",
          items_json: JSON.stringify(detailedItems),
          restaurant_ids_json: JSON.stringify(restaurantIds),
          restaurant_names_json: JSON.stringify(restaurantNames),
          subtotal_rupees: detail.subtotal_rupees,
          delivery_fee_rupees: detail.delivery_fee_rupees,
          taxes_rupees: detail.taxes_rupees,
          total_rupees: detail.total_rupees,
          eta_minutes: detail.eta!.total_minutes,
          prep_minutes: detail.eta!.prep_minutes,
          travel_minutes: detail.eta!.travel_minutes,
          distance_km: detail.eta!.distance_km,
          delivery_address: detail.delivery_address,
          delivery_lat: detail.delivery_lat,
          delivery_lng: detail.delivery_lng,
          dietary_warnings_json: "[]",
          created_at: now,
          updated_at: now,
          cancelled_at: null,
          cancel_reason: null,
        });

        await tx.insert(orderEvents).values({
          id: `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          order_id: orderId,
          status: "PLACED",
          note: `Group order "${detail.name}" placed (${detail.members.length} participants)`,
          created_at: now,
        });
      } catch (error) {
        throw sanitizeDbError(error, "Failed to persist group order");
      }
    });
  } else {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const member = assertMemberSqlite(groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error("Only the group organizer can place the group order.");
      }

      const previewRow = db
        .prepare("SELECT * FROM order_previews WHERE id = ?")
        .get(confirmationId) as
        | {
            id: string;
            user_id: string;
            group_id: string | null;
            snapshot_hash: string | null;
            snapshot_json: string | null;
            subtotal_rupees: number;
            delivery_fee_rupees: number;
            taxes_rupees: number;
            total_rupees: number;
            expires_at: number;
            used_at: number | null;
          }
        | undefined;

      if (!previewRow) {
        throw new Error("A valid order preview confirmation is required.");
      }
      if (previewRow.user_id !== organizerUserId) {
        throw new Error("This order confirmation belongs to another account.");
      }
      if (!previewRow.group_id) {
        throw new Error(
          "An individual-order confirmation cannot authorize a group order. Generate a group preview first.",
        );
      }
      if (previewRow.group_id !== groupId) {
        throw new Error("This confirmation belongs to another group order.");
      }
      if (previewRow.used_at !== null) {
        throw new Error("This order confirmation has already been used.");
      }

      const live = buildGroupSnapshotSqlite(groupId);
      const {
        detail,
        detailedItems,
        restaurantIds,
        restaurantNames,
        snapshotHash,
      } = live;

      if (detail.status === "ORDERED") {
        throw new Error("This group order has already been placed.");
      }
      if (detail.status === "CANCELLED") {
        throw new Error("This group order has been cancelled.");
      }
      if (detail.status !== "LOCKED") {
        throw new Error("Group order must remain locked before placing the order.");
      }

      assertConfirmationUsable(
        {
          id: previewRow.id,
          userId: previewRow.user_id,
          groupId: previewRow.group_id,
          expiresAt: previewRow.expires_at,
          usedAt: previewRow.used_at,
        },
        organizerUserId,
        now,
        groupId,
      );

      if (detail.items.length === 0) {
        throw new Error("Group cart is empty.");
      }

      assertRestaurantsOpen(detail.items.map((i) => i.restaurant_is_open));

      if (detail.dietary_warnings.length > 0) {
        throw new Error(
          `Cannot place group order due to participant dietary/allergen conflicts: ${detail.dietary_warnings.join(" ")}`,
        );
      }

      if (detail.budget_exceeded && detail.budget_warning) {
        throw new Error(detail.budget_warning);
      }

      if (!previewRow.snapshot_hash || previewRow.snapshot_hash !== snapshotHash) {
        let budgetChanged = false;
        if (previewRow.snapshot_json) {
          try {
            const parsedSnap = JSON.parse(previewRow.snapshot_json) as {
              budget_rupees?: number | null;
            };
            if ((parsedSnap.budget_rupees ?? null) !== detail.budget_rupees) {
              budgetChanged = true;
            }
          } catch {
            // treat malformed snapshot JSON as stale
          }
        }
        throw new Error(
          budgetChanged
            ? "This group preview is stale because the organizer budget changed after preview. Please generate a new preview confirmation."
            : "This group preview is stale because the basket, participant restrictions, delivery details, or pricing changed after preview. Please generate a new preview confirmation.",
        );
      }

      if (
        detail.subtotal_rupees !== previewRow.subtotal_rupees ||
        detail.delivery_fee_rupees !== previewRow.delivery_fee_rupees ||
        detail.taxes_rupees !== previewRow.taxes_rupees ||
        detail.total_rupees !== previewRow.total_rupees
      ) {
        throw new Error(
          "Group order pricing changed since preview. Please generate a new preview confirmation.",
        );
      }

      if (
        requiresRenewedConfirmation(
          detail.total_rupees,
          Boolean(input.renewedBudgetConfirm),
        )
      ) {
        throw new Error(
          `Group order total (₹${detail.total_rupees}) exceeds ₹2,000. Renewed explicit confirmation is required.`,
        );
      }

      const claim = db
        .prepare(
          "UPDATE order_previews SET used_at = ? WHERE id = ? AND user_id = ? AND group_id = ? AND used_at IS NULL AND expires_at > ?",
        )
        .run(now, previewRow.id, organizerUserId, groupId, now);
      if (Number(claim.changes) !== 1) {
        throw new Error("This order confirmation has already been used.");
      }

      const groupClaim = db
        .prepare(
          "UPDATE group_orders SET status = 'ORDERED', linked_order_id = ?, updated_at = ? WHERE id = ? AND status = 'LOCKED'",
        )
        .run(orderId, now, groupId);
      if (Number(groupClaim.changes) !== 1) {
        throw new Error(
          "Group order state changed concurrently and could not be placed.",
        );
      }

      db.prepare(
        `INSERT INTO orders (
          id, user_id, preview_id, status, items_json, restaurant_ids_json, restaurant_names_json,
          subtotal_rupees, delivery_fee_rupees, taxes_rupees, total_rupees,
          eta_minutes, prep_minutes, travel_minutes, distance_km,
          delivery_address, delivery_lat, delivery_lng, dietary_warnings_json,
          created_at, updated_at, cancelled_at, cancel_reason, group_id
        ) VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, NULL, NULL, ?)`,
      ).run(
        orderId,
        organizerUserId,
        previewRow.id,
        JSON.stringify(detailedItems),
        JSON.stringify(restaurantIds),
        JSON.stringify(restaurantNames),
        detail.subtotal_rupees,
        detail.delivery_fee_rupees,
        detail.taxes_rupees,
        detail.total_rupees,
        detail.eta!.total_minutes,
        detail.eta!.prep_minutes,
        detail.eta!.travel_minutes,
        detail.eta!.distance_km,
        detail.delivery_address,
        detail.delivery_lat,
        detail.delivery_lng,
        now,
        now,
        groupId,
      );

      db.prepare(
        "INSERT INTO order_events (id, order_id, status, note, created_at) VALUES (?, ?, 'PLACED', ?, ?)",
      ).run(
        `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
        orderId,
        `Group order "${detail.name}" placed (${detail.members.length} participants)`,
        now,
      );

      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  await refreshPreferenceMemory(organizerUserId);
  const order = await trackOrder(organizerUserId, orderId);
  const updatedGroup = await getGroupOrderDetail(groupId, organizerUserId);
  broadcastOrderEvent("order:created", order);
  broadcastGroupEvent(updatedGroup);

  return { group: updatedGroup, order };
}

export async function setGroupBudget(
  organizerUserId: string,
  groupId: string,
  budgetRupees: number | null,
): Promise<GroupOrderDetail> {
  let cleanBudget: number | null = null;
  if (budgetRupees !== null) {
    const n = Number(budgetRupees);
    if (!Number.isFinite(n) || n < 0 || n > 200000) {
      throw new Error(
        "Group budget must be a finite number between 0 and 200000.",
      );
    }
    cleanBudget = Math.round(n);
  }

  if (isPostgresActive()) {
    const pg = getPgDb();
    await pg.transaction(async (tx) => {
      const member = await assertMemberPg(tx, groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error("Only the group organizer can update the group budget.");
      }
      let groupRow: { status: string } | undefined;
      try {
        const gRows = await tx
          .select({ status: groupOrders.status })
          .from(groupOrders)
          .where(eq(groupOrders.id, groupId))
          .limit(1);
        groupRow = gRows[0];
      } catch (error) {
        throw sanitizeDbError(error, "Failed to read group status");
      }
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status === "ORDERED" || groupRow.status === "CANCELLED") {
        throw new Error(`Cannot change budget when group is ${groupRow.status}.`);
      }
      try {
        await tx
          .update(groupOrders)
          .set({ budget_rupees: cleanBudget, updated_at: Date.now() })
          .where(eq(groupOrders.id, groupId));
      } catch (error) {
        throw sanitizeDbError(error, "Failed to update group budget");
      }
    });
  } else {
    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const member = assertMemberSqlite(groupId, organizerUserId);
      if (member.role !== "organizer") {
        throw new Error("Only the group organizer can update the group budget.");
      }
      const groupRow = db
        .prepare("SELECT status FROM group_orders WHERE id = ?")
        .get(groupId) as { status: string } | undefined;
      if (!groupRow) throw new Error("Group order not found.");
      if (groupRow.status === "ORDERED" || groupRow.status === "CANCELLED") {
        throw new Error(`Cannot change budget when group is ${groupRow.status}.`);
      }
      db.prepare(
        "UPDATE group_orders SET budget_rupees = ?, updated_at = ? WHERE id = ?",
      ).run(cleanBudget, Date.now(), groupId);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const detail = await getGroupOrderDetail(groupId, organizerUserId);
  broadcastGroupEvent(detail);
  return detail;
}
