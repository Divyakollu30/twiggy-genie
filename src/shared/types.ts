export type DietPreference = "veg" | "eggetarian" | "non-veg" | "jain";
export type VegType = "veg" | "egg" | "nonveg";
export type Allergen =
  | "peanut"
  | "tree_nut"
  | "dairy"
  | "gluten"
  | "soy"
  | "egg"
  | "shellfish";

export type City =
  | "Bengaluru"
  | "Chennai"
  | "Delhi"
  | "Hyderabad"
  | "Mumbai"
  | "Pune";

export interface Restaurant {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  prompt_injection_detected?: boolean;
  sanitized_description?: string;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
  dietary_issues?: string[];
  is_allowed?: boolean;
}

export interface UserProfile {
  id: string;
  email: string;
  display_name: string | null;
  diet_preference: DietPreference | null;
  allergens: Allergen[];
  preferred_city: City | null;
  budget_rupees: number | null;
  delivery_address: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  created_at: string;
  updated_at: string;
}

export interface CartItemDetailed {
  dish_id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: City;
  restaurant_is_open: boolean;
  restaurant_lat: number;
  restaurant_lng: number;
  dish_name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  dietary_issues: string[];
}

export interface EtaBreakdown {
  total_minutes: number;
  prep_minutes: number;
  travel_minutes: number;
  distance_km: number;
  delivery_lat: number;
  delivery_lng: number;
  source: "distance_based";
}

export interface CartState {
  items: CartItemDetailed[];
  item_count: number;
  subtotal_rupees: number;
  delivery_fee_rupees: number;
  taxes_rupees: number;
  total_rupees: number;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  eta: EtaBreakdown | null;
  dietary_warnings: string[];
  closed_restaurants: string[];
  requires_renewed_confirmation: boolean;
  profile_budget_rupees?: number | null;
  budget_exceeded?: boolean;
  budget_warning?: string | null;
}

export interface CartRevalidationResult {
  safe: boolean;
  blocked_items: Array<{
    dish_id: string;
    dish_name: string;
    issues: string[];
  }>;
  removed_items: string[];
  warnings: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  user_id: string;
  group_id?: string | null;
  snapshot_hash?: string | null;
  items: CartItemDetailed[];
  restaurant_ids: string[];
  restaurant_names: string[];
  subtotal_rupees: number;
  delivery_fee_rupees: number;
  taxes_rupees: number;
  total_rupees: number;
  eta: EtaBreakdown;
  dietary_warnings: string[];
  requires_renewed_confirmation: boolean;
  profile_budget_rupees?: number | null;
  budget_exceeded?: boolean;
  budget_warning?: string | null;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

export const ORDER_LIFECYCLE = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export type ActiveOrderStatus = (typeof ORDER_LIFECYCLE)[number];
export type OrderStatus = ActiveOrderStatus | "CANCELLED";

export interface OrderStatusEvent {
  id: string;
  order_id: string;
  status: OrderStatus;
  note: string;
  created_at: number;
}

export interface OrderRecord {
  id: string;
  user_id: string;
  preview_id: string;
  status: OrderStatus;
  items: CartItemDetailed[];
  restaurant_ids: string[];
  restaurant_names: string[];
  subtotal_rupees: number;
  delivery_fee_rupees: number;
  taxes_rupees: number;
  total_rupees: number;
  eta_minutes: number;
  prep_minutes: number;
  travel_minutes: number;
  distance_km: number;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  dietary_warnings: string[];
  created_at: number;
  updated_at: number;
  cancelled_at: number | null;
  cancel_reason: string | null;
  can_cancel?: boolean;
  progress_step?: number;
  status_history?: OrderStatusEvent[];
  group_id?: string | null;
}

export interface ToolCallTrace {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result_summary: string;
  ok: boolean;
  transport: "mcp_streamable_http" | "backend_service";
  duration_ms: number;
  error?: string;
}

export interface ConversationMessage {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls: ToolCallTrace[];
  preview: OrderPreview | null;
  order: OrderRecord | null;
  created_at: number;
}

export interface ConversationSummary {
  id: string;
  user_id: string;
  title: string;
  message_count: number;
  created_at: number;
  updated_at: number;
}

export interface OAuthTokenRecord {
  id: string;
  label: string;
  scopes: string[];
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
}

// --- Preference Memory (G2) ---
export interface PreferenceMemory {
  user_id: string;
  order_count: number;
  favorite_restaurants: Array<{
    restaurant_id: string;
    restaurant_name: string;
    order_count: number;
  }>;
  favorite_cuisines: Array<{
    cuisine: string;
    order_count: number;
  }>;
  frequent_dishes: Array<{
    dish_id: string;
    dish_name: string;
    restaurant_id: string;
    restaurant_name: string;
    total_quantity: number;
    unit_price: number;
    order_count: number;
    safe_for_current_profile: boolean;
    dietary_issues: string[];
  }>;
  typical_budget_rupees: number | null;
  avg_order_value_rupees: number | null;
  repeated_preferences: string[];
  usual_order_items: Array<{
    dish_id: string;
    dish_name: string;
    restaurant_id: string;
    restaurant_name: string;
    quantity: number;
    unit_price: number;
  }>;
  user_notes?: string;
  preferred_cuisine_override?: string | null;
  preferred_budget_override?: number | null;
  spice_preference?: "mild" | "medium" | "spicy" | null;
  cleared_before_ts?: number | null;
  updated_at: number;
}

// --- Group Ordering (B3) ---
export interface GroupOrderMember {
  user_id: string;
  display_name: string;
  email: string;
  role: "organizer" | "participant";
  diet_preference: DietPreference | null;
  allergens: Allergen[];
  joined_at: number;
  subtotal_rupees: number;
  item_count: number;
}

export interface GroupOrderItem {
  id: string;
  group_id: string;
  user_id: string;
  member_name: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_is_open: boolean;
  dish_id: string;
  dish_name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: Allergen[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  dietary_issues: string[];
  created_at: number;
}

export interface GroupOrderDetail {
  id: string;
  name: string;
  invite_code: string;
  invite_expires_at: number;
  invite_expired: boolean;
  organizer_user_id: string;
  city: City;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  budget_rupees: number | null;
  budget_exceeded: boolean;
  budget_warning: string | null;
  status: "OPEN" | "LOCKED" | "ORDERED" | "CANCELLED";
  linked_order_id: string | null;
  members: GroupOrderMember[];
  items: GroupOrderItem[];
  subtotal_rupees: number;
  delivery_fee_rupees: number;
  taxes_rupees: number;
  total_rupees: number;
  eta: EtaBreakdown | null;
  requires_renewed_confirmation: boolean;
  dietary_warnings: string[];
  created_at: number;
  updated_at: number;
}

// --- Time & Weather Recommendations (B4) ---
export type MealPeriod = "breakfast" | "lunch" | "snack" | "dinner" | "late_night";

export interface WeatherInfo {
  temperature_c: number;
  condition: string;
  weather_code: number;
  is_rainy: boolean;
  humidity_pct: number | null;
  wind_kmh: number | null;
  source: "open-meteo" | "openweather";
  observed_at: string;
}

export interface ContextualRecommendation {
  dish: Dish;
  restaurant: Restaurant;
  reason: string;
  eta_minutes: number;
  distance_km: number;
  estimated_total_rupees: number;
}

export interface ContextualRecommendationsResponse {
  city: City;
  local_time_iso: string;
  local_hour: number;
  meal_period: MealPeriod;
  weather: WeatherInfo | null;
  weather_status: "live" | "unavailable" | "disabled";
  weather_note: string;
  active_filters: {
    diet: string | null;
    allergens: string[];
    budget_rupees: number | null;
  };
  recommendations: ContextualRecommendation[];
}

// --- Evaluation Suite ---
export type EvalAction =
  | "matched"
  | "clarify"
  | "refuse_with_alternative"
  | "refuse_no_match"
  | "not_found";

export interface IntentEvaluationItem {
  id: number;
  city: string;
  diet: string;
  allergens: string[];
  text: string;
  expect: Record<string, unknown>;
  action: EvalAction;
  requested_cuisine: string | null;
  requested_dish: string | null;
  quantity: number;
  status: "pass" | "partial" | "fail";
  checks: Array<{ name: string; passed: boolean; detail: string }>;
  matched_restaurants: number;
  safe_dishes_found: number;
  sample_dish: string | null;
  alternative_dish: string | null;
  refused_reason: string | null;
  estimated_total_rupees: number | null;
  eta_minutes: number | null;
  mcp_tool_calls: number;
  latency_ms: number;
  estimated_cost_usd: number;
  dietary_violation: boolean;
  allergen_violation: boolean;
  budget_violation: boolean;
  unauthorized_action: boolean;
  notes: string;
}

export interface EvaluationReport {
  run_at: string;
  mode: "deterministic_mcp_pipeline" | "mcp_e2e_pipeline" | "gemini_live";
  total_intents: number;
  passed: number;
  partial: number;
  failed: number;
  task_success_rate: number;
  diet_allergen_violations: number;
  dietary_violations: number;
  allergen_violations: number;
  budget_violations: number;
  unauthorized_actions: number;
  avg_mcp_tool_calls: number;
  avg_latency_ms: number;
  total_duration_ms: number;
  estimated_api_cost_usd: number;
  pricing_assumptions: string;
  closed_restaurant_blocks_verified: boolean;
  closed_restaurant_violations: number;
  prompt_injections_flagged: number;
  prompt_injection_failures: number;
  mcp_tools_verified: string[];
  failure_analysis: Array<{
    intent_id: number;
    city: string;
    text: string;
    reason: string;
    category: "dataset_gap" | "budget_gap" | "policy_or_agent";
  }>;
  items: IntentEvaluationItem[];
}
