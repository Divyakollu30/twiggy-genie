import { relations, sql } from "drizzle-orm";
import {
  bigint,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  uid: text("uid").unique(),
  email: text("email").notNull().unique(),
  password_hash: text("password_hash").notNull(),
  display_name: text("display_name"),
  diet_preference: text("diet_preference"),
  allergens_json: text("allergens_json").notNull().default("[]"),
  preferred_city: text("preferred_city").default("Bengaluru"),
  budget_rupees: integer("budget_rupees"),
  delivery_address: text("delivery_address"),
  delivery_lat: doublePrecision("delivery_lat"),
  delivery_lng: doublePrecision("delivery_lng"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(),
    sanitized_description: text("sanitized_description").notNull(),
    prompt_injection_detected: integer("prompt_injection_detected")
      .notNull()
      .default(0),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    open_hours: text("open_hours").notNull(),
    is_open: integer("is_open").notNull(),
    price_band: integer("price_band").notNull(),
  },
  (table) => [
    index("idx_restaurants_city").on(table.city),
    index("idx_restaurants_cuisine").on(table.cuisine),
  ],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurant_id: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    veg_type: text("veg_type").notNull(),
    jain_friendly: integer("jain_friendly").notNull(),
    spice_level: integer("spice_level").notNull(),
    allergens_json: text("allergens_json").notNull().default("[]"),
    price: integer("price").notNull(),
    prep_minutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
  },
  (table) => [index("idx_dishes_restaurant").on(table.restaurant_id)],
);

export const carts = pgTable("carts", {
  user_id: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  delivery_address: text("delivery_address"),
  delivery_lat: doublePrecision("delivery_lat"),
  delivery_lng: doublePrecision("delivery_lng"),
  updated_at: bigint("updated_at", { mode: "number" }).notNull(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurant_id: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    dish_id: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_cart_items_user").on(table.user_id),
    uniqueIndex("uq_cart_items_user_dish").on(table.user_id, table.dish_id),
    check(
      "chk_cart_items_quantity",
      sql`${table.quantity} > 0 AND ${table.quantity} <= 50`,
    ),
  ],
);

export const orderPreviews = pgTable(
  "order_previews",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    group_id: text("group_id"),
    snapshot_hash: text("snapshot_hash"),
    snapshot_json: text("snapshot_json"),
    items_json: text("items_json").notNull(),
    restaurant_ids_json: text("restaurant_ids_json").notNull(),
    restaurant_names_json: text("restaurant_names_json").notNull(),
    subtotal_rupees: integer("subtotal_rupees").notNull(),
    delivery_fee_rupees: integer("delivery_fee_rupees").notNull(),
    taxes_rupees: integer("taxes_rupees").notNull(),
    total_rupees: integer("total_rupees").notNull(),
    eta_minutes: integer("eta_minutes").notNull(),
    prep_minutes: integer("prep_minutes").notNull(),
    travel_minutes: integer("travel_minutes").notNull(),
    distance_km: doublePrecision("distance_km").notNull(),
    dietary_warnings_json: text("dietary_warnings_json")
      .notNull()
      .default("[]"),
    requires_renewed_confirmation: integer("requires_renewed_confirmation")
      .notNull()
      .default(0),
    delivery_address: text("delivery_address").notNull(),
    delivery_lat: doublePrecision("delivery_lat").notNull(),
    delivery_lng: doublePrecision("delivery_lng").notNull(),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    expires_at: bigint("expires_at", { mode: "number" }).notNull(),
    used_at: bigint("used_at", { mode: "number" }),
  },
  (table) => [
    index("idx_previews_user").on(table.user_id),
    index("idx_previews_group").on(table.group_id),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    preview_id: text("preview_id")
      .notNull()
      .unique()
      .references(() => orderPreviews.id),
    group_id: text("group_id"),
    status: text("status").notNull(),
    items_json: text("items_json").notNull(),
    restaurant_ids_json: text("restaurant_ids_json").notNull(),
    restaurant_names_json: text("restaurant_names_json").notNull(),
    subtotal_rupees: integer("subtotal_rupees").notNull(),
    delivery_fee_rupees: integer("delivery_fee_rupees").notNull(),
    taxes_rupees: integer("taxes_rupees").notNull(),
    total_rupees: integer("total_rupees").notNull(),
    eta_minutes: integer("eta_minutes").notNull(),
    prep_minutes: integer("prep_minutes").notNull(),
    travel_minutes: integer("travel_minutes").notNull(),
    distance_km: doublePrecision("distance_km").notNull(),
    delivery_address: text("delivery_address").notNull(),
    delivery_lat: doublePrecision("delivery_lat").notNull(),
    delivery_lng: doublePrecision("delivery_lng").notNull(),
    dietary_warnings_json: text("dietary_warnings_json")
      .notNull()
      .default("[]"),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    updated_at: bigint("updated_at", { mode: "number" }).notNull(),
    cancelled_at: bigint("cancelled_at", { mode: "number" }),
    cancel_reason: text("cancel_reason"),
  },
  (table) => [
    index("idx_orders_user").on(table.user_id, table.created_at),
    uniqueIndex("idx_orders_unique_group")
      .on(table.group_id)
      .where(sql`${table.group_id} IS NOT NULL`),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    previous_interaction_id: text("previous_interaction_id"),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    updated_at: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_conversations_user").on(table.user_id, table.updated_at),
  ],
);

export const conversationMessages = pgTable(
  "conversation_messages",
  {
    id: text("id").primaryKey(),
    conversation_id: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: text("content").notNull(),
    tool_calls_json: text("tool_calls_json").notNull().default("[]"),
    preview_json: text("preview_json"),
    order_json: text("order_json"),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_messages_conversation").on(
      table.conversation_id,
      table.created_at,
    ),
    check("chk_conv_msg_role", sql`${table.role} IN ('user', 'assistant')`),
  ],
);

export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: text("id").primaryKey(),
    token_hash: text("token_hash").notNull().unique(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    scopes_json: text("scopes_json").notNull().default("[]"),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    expires_at: bigint("expires_at", { mode: "number" }).notNull(),
    revoked_at: bigint("revoked_at", { mode: "number" }),
  },
  (table) => [index("idx_oauth_tokens_user").on(table.user_id)],
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: text("id").primaryKey(),
    order_id: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    note: text("note").notNull().default(""),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_order_events_order").on(table.order_id, table.created_at),
  ],
);

export const userPreferenceMemory = pgTable(
  "user_preference_memory",
  {
    user_id: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    order_count: integer("order_count").notNull().default(0),
    memory_json: text("memory_json").notNull().default("{}"),
    user_overrides_json: text("user_overrides_json").notNull().default("{}"),
    cleared_before_ts: bigint("cleared_before_ts", { mode: "number" }),
    updated_at: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [index("idx_user_pref_memory_updated").on(table.updated_at)],
);

export const groupOrders = pgTable(
  "group_orders",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    invite_code: text("invite_code").notNull().unique(),
    invite_expires_at: bigint("invite_expires_at", { mode: "number" }),
    organizer_user_id: text("organizer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    city: text("city").notNull(),
    delivery_address: text("delivery_address").notNull(),
    delivery_lat: doublePrecision("delivery_lat").notNull(),
    delivery_lng: doublePrecision("delivery_lng").notNull(),
    budget_rupees: integer("budget_rupees"),
    status: text("status").notNull().default("OPEN"),
    linked_order_id: text("linked_order_id"),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    updated_at: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_group_orders_code").on(table.invite_code),
    index("idx_group_orders_organizer").on(table.organizer_user_id),
    check(
      "chk_group_orders_status",
      sql`${table.status} IN ('OPEN', 'LOCKED', 'ORDERED', 'CANCELLED')`,
    ),
  ],
);

export const groupOrderMembers = pgTable(
  "group_order_members",
  {
    group_id: text("group_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("participant"),
    diet_snapshot: text("diet_snapshot"),
    allergens_snapshot_json: text("allergens_snapshot_json")
      .notNull()
      .default("[]"),
    joined_at: bigint("joined_at", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.group_id, table.user_id] }),
    index("idx_group_order_members_user").on(table.user_id),
    check(
      "chk_group_member_role",
      sql`${table.role} IN ('organizer', 'participant')`,
    ),
  ],
);

export const groupOrderItems = pgTable(
  "group_order_items",
  {
    id: text("id").primaryKey(),
    group_id: text("group_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurant_id: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    dish_id: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_group_order_items_group").on(table.group_id),
    uniqueIndex("uq_group_order_items_user_dish").on(
      table.group_id,
      table.user_id,
      table.dish_id,
    ),
    check(
      "chk_group_order_items_qty",
      sql`${table.quantity} > 0 AND ${table.quantity} <= 50`,
    ),
  ],
);

export const usersRelations = relations(users, ({ many, one }) => ({
  carts: many(carts),
  cartItems: many(cartItems),
  orderPreviews: many(orderPreviews),
  orders: many(orders),
  conversations: many(conversations),
  oauthTokens: many(oauthTokens),
  preferenceMemory: one(userPreferenceMemory, {
    fields: [users.id],
    references: [userPreferenceMemory.user_id],
  }),
  organizedGroups: many(groupOrders),
  groupMemberships: many(groupOrderMembers),
  groupItems: many(groupOrderItems),
}));

export const restaurantsRelations = relations(restaurants, ({ many }) => ({
  dishes: many(dishes),
}));

export const dishesRelations = relations(dishes, ({ one }) => ({
  restaurant: one(restaurants, {
    fields: [dishes.restaurant_id],
    references: [restaurants.id],
  }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(users, {
    fields: [orders.user_id],
    references: [users.id],
  }),
  preview: one(orderPreviews, {
    fields: [orders.preview_id],
    references: [orderPreviews.id],
  }),
  events: many(orderEvents),
}));

export const orderEventsRelations = relations(orderEvents, ({ one }) => ({
  order: one(orders, {
    fields: [orderEvents.order_id],
    references: [orders.id],
  }),
}));

export const conversationsRelations = relations(
  conversations,
  ({ one, many }) => ({
    user: one(users, {
      fields: [conversations.user_id],
      references: [users.id],
    }),
    messages: many(conversationMessages),
  }),
);

export const conversationMessagesRelations = relations(
  conversationMessages,
  ({ one }) => ({
    conversation: one(conversations, {
      fields: [conversationMessages.conversation_id],
      references: [conversations.id],
    }),
    user: one(users, {
      fields: [conversationMessages.user_id],
      references: [users.id],
    }),
  }),
);

export const groupOrdersRelations = relations(groupOrders, ({ one, many }) => ({
  organizer: one(users, {
    fields: [groupOrders.organizer_user_id],
    references: [users.id],
  }),
  members: many(groupOrderMembers),
  items: many(groupOrderItems),
}));
