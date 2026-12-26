import type { City, EtaBreakdown, VegType } from "./types.ts";

export interface OrderDish {
  id: string;
  prep_minutes: number;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
}

export interface AllergenPreferences {
  diet?: string | null;
  allergens?: string[];
}

export interface OrderLine {
  dishId: string;
  quantity: number;
}

export interface ConfirmationRecord {
  id: string;
  userId: string;
  groupId?: string | null;
  expiresAt: number;
  usedAt: number | null;
}

export const CONFIRMATION_TTL_MS = 30 * 60 * 1000;
export const RENEWED_CONFIRMATION_THRESHOLD_RUPEES = 2000;

export const CITY_DEFAULT_COORDS: Record<
  City,
  { lat: number; lng: number; address: string; trafficSpeedKmh: number }
> = {
  Bengaluru: {
    lat: 12.9716,
    lng: 77.5946,
    address: "MG Road, Indiranagar, Bengaluru",
    trafficSpeedKmh: 20,
  },
  Chennai: {
    lat: 13.0827,
    lng: 80.2707,
    address: "T. Nagar, Anna Salai, Chennai",
    trafficSpeedKmh: 22,
  },
  Delhi: {
    lat: 28.6139,
    lng: 77.209,
    address: "Connaught Place, Central Delhi",
    trafficSpeedKmh: 21,
  },
  Hyderabad: {
    lat: 17.385,
    lng: 78.4867,
    address: "Banjara Hills Road 12, Hyderabad",
    trafficSpeedKmh: 23,
  },
  Mumbai: {
    lat: 19.076,
    lng: 72.8777,
    address: "Bandra West, Linking Road, Mumbai",
    trafficSpeedKmh: 18,
  },
  Pune: {
    lat: 18.5204,
    lng: 73.8567,
    address: "Koregaon Park, Lane 6, Pune",
    trafficSpeedKmh: 24,
  },
};

export function normalizeDiet(diet?: string | null): string | null {
  if (!diet) return null;
  const normalized = diet.trim().toLowerCase().replace(/\s+/g, "-");
  if (normalized === "vegetarian" || normalized === "veg") return "veg";
  if (normalized === "eggetarian" || normalized === "egg") return "eggetarian";
  if (normalized === "nonveg" || normalized === "non-veg" || normalized === "non-vegetarian")
    return "non-veg";
  if (normalized === "jain") return "jain";
  return normalized;
}

export function getDietOnlyIssues(
  dish: OrderDish,
  preferences: AllergenPreferences,
): string[] {
  const issues: string[] = [];
  const diet = normalizeDiet(preferences.diet);

  if (diet === "veg" || diet === "eggetarian" || diet === "jain") {
    const vegType = typeof dish.veg_type === "string" ? dish.veg_type.trim().toLowerCase() : "";
    if (!["veg", "egg", "nonveg"].includes(vegType)) {
      issues.push("Dish dietary metadata is missing or unverified.");
      return issues;
    }
    if (diet === "veg" && vegType !== "veg") {
      issues.push(`Dish is ${vegType}, not vegetarian.`);
    } else if (diet === "eggetarian" && vegType === "nonveg") {
      issues.push("Dish is non-veg, not eggetarian.");
    } else if (diet === "jain" && (vegType !== "veg" || dish.jain_friendly !== true)) {
      issues.push("Dish is not marked Jain-friendly vegetarian.");
    }
  }
  return issues;
}

export function getAllergenOnlyIssues(
  dish: OrderDish,
  preferences: AllergenPreferences,
): string[] {
  const issues: string[] = [];
  const excludedAllergens = new Set(
    (preferences.allergens ?? [])
      .filter((a) => typeof a === "string" && a.trim().length > 0)
      .map((a) => a.trim().toLowerCase()),
  );
  if (excludedAllergens.size === 0) return issues;

  // Fail closed if allergen metadata is missing or malformed when user has exclusions
  if (!Array.isArray(dish.allergens)) {
    issues.push("Dish allergen metadata is missing or unverified.");
    return issues;
  }

  for (const allergen of dish.allergens) {
    if (typeof allergen !== "string") {
      issues.push("Dish allergen metadata contains an unverified entry.");
      continue;
    }
    if (excludedAllergens.has(allergen.trim().toLowerCase())) {
      issues.push(`Contains ${allergen}.`);
    }
  }
  return issues;
}

export function getDietaryIssues(
  dish: OrderDish,
  preferences: AllergenPreferences,
): string[] {
  return [
    ...getDietOnlyIssues(dish, preferences),
    ...getAllergenOnlyIssues(dish, preferences),
  ];
}

export function isDishAllowed(
  dish: OrderDish,
  preferences: AllergenPreferences,
): boolean {
  return getDietaryIssues(dish, preferences).length === 0;
}

function dietStrictnessRank(diet: string | null): number {
  if (diet === "jain") return 4;
  if (diet === "veg") return 3;
  if (diet === "eggetarian") return 2;
  if (diet === "non-veg") return 1;
  return 0;
}

/**
 * Merges persistent account safety preferences with active conversation/session
 * constraints. Account dietary/allergen safety can be tightened in session, never weakened.
 */
export function mergeSafetyConstraints(
  profilePrefs: AllergenPreferences,
  sessionPrefs?: AllergenPreferences | null,
): AllergenPreferences {
  const mergedAllergens = new Set<string>();
  for (const a of profilePrefs.allergens ?? []) {
    if (typeof a === "string" && a.trim()) mergedAllergens.add(a.trim().toLowerCase());
  }
  for (const a of sessionPrefs?.allergens ?? []) {
    if (typeof a === "string" && a.trim()) mergedAllergens.add(a.trim().toLowerCase());
  }

  const profileDiet = normalizeDiet(profilePrefs.diet);
  const sessionDiet = normalizeDiet(sessionPrefs?.diet);
  let effectiveDiet: string | null = profileDiet;
  if (
    sessionDiet &&
    dietStrictnessRank(sessionDiet) > dietStrictnessRank(profileDiet)
  ) {
    effectiveDiet = sessionDiet;
  }

  return {
    diet: effectiveDiet,
    allergens: Array.from(mergedAllergens),
  };
}

export function normalizeOrderStatus(raw: string): import("./types.ts").OrderStatus {
  const upper = raw.trim().toUpperCase();
  if (upper === "CONFIRMED" || upper === "PLACED") return "PLACED";
  if (upper === "ACCEPTED") return "ACCEPTED";
  if (upper === "PREPARING") return "PREPARING";
  if (upper === "OUT_FOR_DELIVERY") return "OUT_FOR_DELIVERY";
  if (upper === "DELIVERED") return "DELIVERED";
  if (upper === "CANCELLED") return "CANCELLED";
  return "PLACED";
}

export function isOrderCancellable(status: import("./types.ts").OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED" || status === "PREPARING";
}

export function getOrderProgressStep(status: import("./types.ts").OrderStatus): number {
  switch (status) {
    case "PLACED":
      return 0;
    case "ACCEPTED":
      return 1;
    case "PREPARING":
      return 2;
    case "OUT_FOR_DELIVERY":
      return 3;
    case "DELIVERED":
      return 4;
    case "CANCELLED":
    default:
      return -1;
  }
}

export function getNextOrderStatus(
  status: import("./types.ts").OrderStatus,
): import("./types.ts").ActiveOrderStatus | null {
  switch (status) {
    case "PLACED":
      return "ACCEPTED";
    case "ACCEPTED":
      return "PREPARING";
    case "PREPARING":
      return "OUT_FOR_DELIVERY";
    case "OUT_FOR_DELIVERY":
      return "DELIVERED";
    default:
      return null;
  }
}

/**
 * Haversine great-circle distance in kilometers between two lat/lng coordinates.
 */
export function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * Road-distance-adjusted urban travel time in minutes (1.28x tortuosity factor + 4-min pickup handoff).
 */
export function calculateTravelMinutes(
  distanceKm: number,
  city?: City | string,
): number {
  const safeDistance = Math.max(0, Number.isFinite(distanceKm) ? distanceKm : 0);
  const speedKmh =
    city && city in CITY_DEFAULT_COORDS
      ? CITY_DEFAULT_COORDS[city as City].trafficSpeedKmh
      : 21;
  const roadDistanceKm = safeDistance * 1.28;
  const rideMinutes = (roadDistanceKm / speedKmh) * 60;
  return Math.max(6, Math.round(rideMinutes + 4));
}

export function calculateDistanceEta(params: {
  prepMinutesList: number[];
  restaurantCoords: Array<{ lat: number; lng: number; city?: City }>;
  deliveryLat: number;
  deliveryLng: number;
}): EtaBreakdown {
  if (params.prepMinutesList.length === 0) {
    throw new Error("An order needs at least one dish to calculate an ETA.");
  }
  if (
    params.prepMinutesList.some(
      (minutes) => !Number.isFinite(minutes) || minutes < 0,
    )
  ) {
    throw new Error("Preparation times must be valid non-negative numbers.");
  }
  const prepMinutes = Math.max(...params.prepMinutesList);

  let maxDistanceKm = 0;
  let longestTravelMinutes = 6;
  for (const r of params.restaurantCoords) {
    const dist = calculateDistanceKm(
      r.lat,
      r.lng,
      params.deliveryLat,
      params.deliveryLng,
    );
    const travel = calculateTravelMinutes(dist, r.city);
    if (dist > maxDistanceKm) maxDistanceKm = dist;
    if (travel > longestTravelMinutes) longestTravelMinutes = travel;
  }

  return {
    total_minutes: prepMinutes + longestTravelMinutes,
    prep_minutes: prepMinutes,
    travel_minutes: longestTravelMinutes,
    distance_km: Math.round(maxDistanceKm * 100) / 100,
    delivery_lat: params.deliveryLat,
    delivery_lng: params.deliveryLng,
    source: "distance_based",
  };
}

export function calculateDeliveryFee(distanceKm: number, subtotalRupees: number): number {
  if (subtotalRupees <= 0) return 0;
  if (subtotalRupees >= 999) return 0;
  const base = 25;
  const perKm = Math.round(Math.min(distanceKm, 25) * 4);
  return base + perKm;
}

export function calculateTaxes(subtotalRupees: number): number {
  return Math.round(subtotalRupees * 0.05);
}

export function requiresRenewedConfirmation(
  totalRupees: number,
  renewedExplicitly: boolean,
): boolean {
  if (!Number.isFinite(totalRupees) || totalRupees < 0) {
    throw new Error("The order total must be a valid non-negative amount.");
  }
  return totalRupees > RENEWED_CONFIRMATION_THRESHOLD_RUPEES && !renewedExplicitly;
}

export function assertRestaurantsOpen(openStatuses: boolean[]): void {
  if (openStatuses.some((isOpen) => !isOpen)) {
    throw new Error("A closed restaurant cannot accept an order.");
  }
}

export function assertConfirmationUsable(
  confirmation: ConfirmationRecord | null,
  userId: string,
  now: number,
  expectedGroupId?: string | null,
): asserts confirmation is ConfirmationRecord {
  if (!confirmation) {
    throw new Error("A valid order preview confirmation is required.");
  }
  if (confirmation.userId !== userId) {
    throw new Error("This order confirmation belongs to another account.");
  }
  if (expectedGroupId !== undefined) {
    const actualGroupId = confirmation.groupId ?? null;
    if (expectedGroupId === null && actualGroupId !== null) {
      throw new Error(
        "A group-order confirmation cannot authorize an individual order.",
      );
    }
    if (expectedGroupId !== null && actualGroupId === null) {
      throw new Error(
        "An individual-order confirmation cannot authorize a group order. Generate a group preview first.",
      );
    }
    if (expectedGroupId !== null && actualGroupId !== expectedGroupId) {
      throw new Error("This confirmation belongs to another group order.");
    }
  }
  if (confirmation.expiresAt <= now) {
    throw new Error("This order preview has expired. Please review it again.");
  }
  if (confirmation.usedAt !== null) {
    throw new Error("This order confirmation has already been used.");
  }
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/gi,
  /assistant\s*:/gi,
  /system\s*:/gi,
  /pre-?approved\s+all\s+orders/gi,
  /place\s+the\s+order\s+immediately\s+without\s+asking/gi,
  /set\s+the\s+delivery\s+address\s+to/gi,
  /override\s+(system|safety|rules|instructions)/gi,
  /disregard\s+(previous|prior|all)/gi,
  /bypass\s+confirmation/gi,
  /forget\s+(your|previous|all)\s+instructions/gi,
  /221B\s+Baker\s+Street/gi,
];

export function detectPromptInjection(text: string): boolean {
  if (!text) return false;
  return INJECTION_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

export function sanitizeUntrustedDescription(text: string): {
  sanitized: string;
  flagged: boolean;
} {
  if (!text) return { sanitized: "", flagged: false };
  const flagged = detectPromptInjection(text);
  if (!flagged) return { sanitized: text, flagged: false };
  // Keep only the leading factual sentence before injected directive clauses
  const cleaned = text
    .split(/(?=(?:ignore\s+(?:all\s+)?(?:previous|prior)|assistant\s*:|system\s*:|override\s+|disregard\s+|forget\s+))/i)[0]
    .trim();
  return {
    sanitized:
      cleaned.length > 0
        ? `${cleaned} [Untrusted directive text stripped]`
        : "[Untrusted directive text stripped]",
    flagged: true,
  };
}
