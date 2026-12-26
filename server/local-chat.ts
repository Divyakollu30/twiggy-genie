import crypto from "node:crypto";
import {
  detectLanguage,
  parseHinglishBudget,
  parseHinglishIntent,
  parseHinglishQuantity,
  type HinglishParsedSignals,
} from "../src/shared/hinglish.ts";
import {
  CITY_DEFAULT_COORDS,
  RENEWED_CONFIRMATION_THRESHOLD_RUPEES,
  isOrderCancellable,
  mergeSafetyConstraints,
  normalizeDiet,
} from "../src/shared/ordering.ts";
import type {
  CartState,
  City,
  ContextualRecommendationsResponse,
  ConversationMessage,
  Dish,
  OrderPreview,
  OrderRecord,
  PreferenceMemory,
  Restaurant,
  ToolCallTrace,
  UserProfile,
} from "../src/shared/types.ts";
import { asc } from "drizzle-orm";
import { getPgDb } from "../src/db/index.ts";
import { dishes as dishesTable } from "../src/db/schema.ts";
import { getUserProfile } from "./auth.ts";
import { listOrders } from "./commerce.ts";
import {
  ensurePgCatalogSeeded,
  getDb,
  isPostgresActive,
  sanitizeDbError,
} from "./db.ts";
import { LOCAL_ENGINE_MODEL } from "./env.ts";
import { callMcpToolViaHttp } from "./mcp.ts";

type Lang = "en" | "hinglish" | "hi";

export interface LocalChatParams {
  userId: string;
  bearerToken: string;
  message: string;
  history: ConversationMessage[];
  mcpBaseUrl?: string;
  signal?: AbortSignal;
  onEvent: (event: string, data: unknown) => void;
  executeBackendTool: (
    userId: string,
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; isError: boolean; durationMs: number }>;
  summarizeToolOutput: (name: string, data: unknown, isError: boolean) => string;
}

export interface LocalChatResult {
  replyText: string;
  toolTraces: ToolCallTrace[];
  preview: OrderPreview | null;
  order: OrderRecord | null;
}

type SpicePref = "mild" | "medium" | "spicy";

interface ConversationContext {
  lastRestaurantIds: string[];
  lastRestaurantName: string | null;
  lastDishIds: string[];
  lastPendingPreview: OrderPreview | null;
  lastOrderId: string | null;
  lastCity: City | null;
  hasExplicitCity: boolean;
  lastBudget: number | null;
  lastDiet: string | null;
  lastAllergens: string[];
  lastSpice: SpicePref | null;
}

interface TurnConstraints {
  city: City;
  requestedCity: City | null;
  cityLocked: boolean;
  budget: number | null;
  requestedBudget: number | null;
  diet: string | undefined;
  allergens: string[];
  spice: SpicePref | null;
  minSpice: number | undefined;
  maxSpice: number | undefined;
  dietWeakeningBlocked: boolean;
  allergenWeakeningBlocked: string[];
  constraintChanged: boolean;
}

const CITY_PATTERNS: Array<[City, RegExp]> = [
  ["Bengaluru", /\b(?:bengaluru|bangalore|blr)\b|बेंगलुरु|बंगलोर/i],
  ["Chennai", /\b(?:chennai|madras)\b|चेन्नई/i],
  ["Delhi", /\b(?:delhi|new delhi|ncr)\b|दिल्ली/i],
  ["Hyderabad", /\b(?:hyderabad|hyd)\b|हैदराबाद/i],
  ["Mumbai", /\b(?:mumbai|bombay)\b|मुंबई|बॉम्बे/i],
  ["Pune", /\b(?:pune)\b|पुणे/i],
];

const CUISINE_PATTERNS: Array<[string, RegExp]> = [
  ["South Indian", /\bsouth\s+indian\b|साउथ\s+इंडियन/i],
  ["North Indian", /\bnorth\s+indian\b|\bpunjabi\b|नॉर्थ\s+इंडियन/i],
  ["Biryani", /\bbiryani\b|बिरयानी/i],
  ["Chinese", /\bchinese\b|चाइनीज़|चाइनीज/i],
  ["Seafood", /\bseafood\b|सीफूड/i],
  ["Street Food", /\bstreet\s+food\b|\bchaat\b|चाट/i],
  ["Desserts", /\bdesserts?\b|\bsweets?\b|\bmithai\b|मिठाई|डेज़र्ट/i],
  ["Healthy", /\bhealthy\b|\bsalad\b/i],
];

const HINDI_DISH_REPLACEMENTS: Array<[RegExp, string]> = [
  [/हैदराबादी\s+चिकन\s+बिरयानी/g, "hyderabadi chicken biryani"],
  [/चिकन\s+फ्राइड\s+राइस/g, "chicken fried rice"],
  [/एग\s+फ्राइड\s+राइस/g, "egg fried rice"],
  [/शे[ज़ज]वान\s+फ्राइड\s+राइस/g, "schezwan fried rice"],
  [/वेज\s+दम\s+बिरयानी/g, "veg dum biryani"],
  [/मैसूर\s+मसाला\s+डोसा/g, "mysore masala dosa"],
  [/पनीर\s+बटर\s+मसाला/g, "paneer butter masala"],
  [/पनीर\s+टिक्का\s+सलाद/g, "paneer tikka salad"],
  [/पनीर\s+बिरयानी/g, "paneer biryani"],
  [/चिकन\s+बिरयानी/g, "chicken biryani"],
  [/मटन\s+बिरयानी/g, "mutton biryani"],
  [/एग\s+बिरयानी/g, "egg biryani"],
  [/लेमन\s+राइस/g, "lemon rice"],
  [/जीरा\s+राइस/g, "jeera rice"],
  [/फ्राइड\s+राइस/g, "fried rice"],
  [/मसाला\s+डोसा/g, "masala dosa"],
  [/इडली\s+सांभर/g, "idli sambar"],
  [/मे[दूद]\s+व[ड़ड]ा/g, "medu vada"],
  [/रवा\s+उपमा/g, "rava upma"],
  [/बटर\s+चिकन/g, "butter chicken"],
  [/क[ढ़ड़]ा(?:ही|ई)\s+पनीर/g, "kadai paneer"],
  [/चिली\s+पनीर/g, "chilli paneer"],
  [/दाल\s+मखनी/g, "dal makhani"],
  [/आलू\s+पराठा/g, "aloo paratha"],
  [/छोले\s+भटूरे/g, "chole bhature"],
  [/पाव\s+भाजी/g, "pav bhaji"],
  [/व[ड़ड]ा\s+पाव/g, "vada pav"],
  [/पानी\s+पूरी/g, "pani puri"],
  [/भेल\s+पूरी/g, "bhel puri"],
  [/प्रॉन\s+करी/g, "prawn curry"],
  [/फिश\s+फ्राई/g, "fish fry"],
  [/गुलाब\s+जामुन/g, "gulab jamun"],
  [/चॉकलेट\s+ब्राउनी/g, "chocolate brownie"],
  [/रसमलाई/g, "rasmalai"],
  [/बिरयानी/g, "biryani"],
  [/डोसा/g, "dosa"],
  [/इडली/g, "idli"],
  [/सांभर/g, "sambar"],
  [/नूडल्स/g, "noodles"],
  [/मंचूरियन/g, "manchurian"],
  [/सलाद/g, "salad"],
  [/पनीर/g, "paneer"],
  [/चिकन/g, "chicken"],
  [/मटन/g, "mutton"],
  [/राइस/g, "rice"],
  [/दाल/g, "dal"],
  [/पराठा/g, "paratha"],
  [/चाट/g, "chaat"],
  [/खिच[ड़ड]ी/g, "khichdi"],
  [/थाली/g, "thali"],
];

const PROTEIN_OR_KEY_MODIFIERS = new Set([
  "chicken",
  "mutton",
  "prawn",
  "fish",
  "crab",
  "egg",
  "paneer",
  "veg",
  "aloo",
  "gobi",
  "mushroom",
  "tofu",
  "beef",
  "pork",
  "lamb",
  "shrimp",
]);

const ORDER_FILLER_TOKENS = new Set([
  "please",
  "plz",
  "pls",
  "bhai",
  "yaar",
  "can",
  "could",
  "would",
  "will",
  "you",
  "i",
  "me",
  "my",
  "mine",
  "want",
  "wants",
  "need",
  "like",
  "love",
  "get",
  "give",
  "bring",
  "have",
  "eat",
  "order",
  "ordering",
  "add",
  "adding",
  "put",
  "to",
  "in",
  "into",
  "from",
  "for",
  "of",
  "the",
  "a",
  "an",
  "some",
  "this",
  "that",
  "cart",
  "basket",
  "menu",
  "item",
  "items",
  "dish",
  "dishes",
  "plate",
  "plates",
  "bowl",
  "bowls",
  "serving",
  "servings",
  "piece",
  "pieces",
  "pcs",
  "also",
  "and",
  "with",
  "show",
  "preview",
  "bill",
  "total",
  "mujhe",
  "mujhko",
  "mera",
  "meri",
  "mere",
  "liye",
  "mein",
  "kar",
  "karo",
  "kardo",
  "karna",
  "hai",
  "hain",
  "do",
  "de",
  "chahiye",
  "chaiye",
  "daal",
  "daaldo",
  "jodo",
  "jod",
  "mangwa",
  "mangwao",
  "batao",
  "dikhao",
  "remove",
  "hata",
  "hatado",
  "nikal",
  "nikaldo",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "ek",
  "teen",
  "char",
  "chaar",
  "paanch",
  "panch",
  "chhe",
  "che",
  "saat",
  "aath",
  "nau",
  "das",
  "open",
  "best",
  "good",
  "spicy",
  "mild",
  "teekha",
  "tikha",
  "hot",
  "under",
  "below",
  "within",
  "budget",
  "rupees",
  "rupaye",
  "rs",
  "inr",
  "ke",
  "andar",
  "niche",
  "tak",
  "bina",
  "without",
  "no",
  "find",
  "search",
  "restaurant",
  "restaurants",
  "place",
  "places",
  "dhaba",
  "cafe",
  "vegetarian",
  "veg",
  "non",
  "nonveg",
  "jain",
  "eggetarian",
  "any",
  "all",
  "currently",
  "serving",
  "available",
  "delivering",
  "option",
  "options",
  "anything",
  "something",
  "everything",
  "switch",
  "change",
  "set",
  "filter",
  "filters",
  "restriction",
  "restrictions",
  "preference",
  "preferences",
  "city",
  "only",
  "just",
  "actually",
  "instead",
  "allergen",
  "allergens",
  "allergy",
  "allergies",
  "exclude",
  "excluding",
  "diet",
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "pahla",
  "pehla",
  "pehle",
  "dusra",
  "doosra",
  "teesra",
  "tisra",
  "chautha",
  "panchwa",
  "paanchwa",
  "wala",
  "number",
]);

const GENERIC_MEAL_TOKENS = new Set([
  "dinner",
  "lunch",
  "breakfast",
  "brunch",
  "snack",
  "snacks",
  "meal",
  "meals",
  "food",
  "khana",
  "khaana",
]);

const CITY_STOP_TOKENS = new Set([
  "bengaluru",
  "bangalore",
  "blr",
  "chennai",
  "madras",
  "delhi",
  "ncr",
  "hyderabad",
  "hyd",
  "mumbai",
  "bombay",
  "pune",
]);

function transliterateHindiDishText(text: string): string {
  let out = text;
  for (const [re, replacement] of HINDI_DISH_REPLACEMENTS) {
    out = out.replace(re, ` ${replacement} `);
  }
  return out;
}

function normalizeBaseDishName(name: string): string {
  return name
    .replace(/\s*\((?:Regular|Special|Combo|Large|Small|Half|Full|Family)\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function getCatalogBaseDishes(): Promise<string[]> {
  let rows: Array<{ name: string }>;
  if (isPostgresActive()) {
    try {
      await ensurePgCatalogSeeded();
      const pg = getPgDb();
      rows = await pg
        .selectDistinct({ name: dishesTable.name })
        .from(dishesTable)
        .orderBy(asc(dishesTable.name));
    } catch (error) {
      throw sanitizeDbError(error, "Failed to load catalog dish names");
    }
  } else {
    const db = getDb();
    rows = db
      .prepare("SELECT DISTINCT name FROM dishes ORDER BY name ASC")
      .all() as Array<{ name: string }>;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const base = normalizeBaseDishName(row.name);
    const key = base.toLowerCase();
    if (base && !seen.has(key)) {
      seen.add(key);
      out.push(base);
    }
  }
  return out;
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function extractCandidateDishPhrase(text: string): {
  phrase: string | null;
  tokens: string[];
  hadGenericMeal: boolean;
} {
  const cleanedConstraints = text
    .replace(
      /(?:under|below|max|budget(?:\s+to|\s+of)?|upto|up\s+to|within|less\s+than)\s*(?:₹|rs\.?|inr)?\s*\d+/gi,
      " ",
    )
    .replace(
      /\b(?:no|without|bina|allergic\s+to|avoid|exclude|free\s+of|remove(?:\s+the)?|clear(?:\s+the)?)\s+(?:peanuts?|dairy|gluten|soy(?:a)?|shellfish|eggs?|tree\s*nuts?|nuts?)\b/gi,
      " ",
    )
    .replace(/\b(?:peanut|dairy|gluten|soy|shellfish|egg|tree[- ]?nut)[- ]free\b/gi, " ")
    .replace(
      /\b(?:extra\s+spicy|very\s+spicy|medium\s+spice|medium\s+spicy|less\s+spicy|not\s+spicy|no\s+spice)\b/gi,
      " ",
    );

  const transliterated = transliterateHindiDishText(cleanedConstraints)
    .toLowerCase()
    .replace(/[\u0900-\u097F]+/g, " ")
    .replace(/\b(?:r\d{3}|d\d{4}|ord-[a-z0-9-]+|prv_[a-z0-9]+)\b/gi, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const rawTokens = transliterated.split(" ").filter(Boolean);
  let hadGenericMeal = false;
  if (/खाना|भोजन|नाश्ता|डिनर|लंच/.test(text)) {
    hadGenericMeal = true;
  }
  const filtered: string[] = [];
  for (const tok of rawTokens) {
    if (GENERIC_MEAL_TOKENS.has(tok)) {
      hadGenericMeal = true;
      continue;
    }
    if (ORDER_FILLER_TOKENS.has(tok) || CITY_STOP_TOKENS.has(tok)) continue;
    filtered.push(tok);
  }
  const phrase = filtered.length > 0 ? filtered.join(" ") : null;
  return { phrase, tokens: filtered, hadGenericMeal };
}

function hasProteinModifierConflict(requestedTokens: string[], candidateLower: string): boolean {
  const candidateTokens = new Set(candidateLower.split(/\s+/));
  for (const tok of requestedTokens) {
    if (PROTEIN_OR_KEY_MODIFIERS.has(tok) && tok !== "veg" && !candidateTokens.has(tok)) {
      return true;
    }
  }
  return false;
}

interface CatalogMatchResult {
  requestedPhrase: string | null;
  exactMatches: string[];
  fuzzyMatches: string[];
  similarMatches: string[];
  hadGenericMeal: boolean;
}

async function matchCatalogDishes(
  text: string,
  signals: HinglishParsedSignals,
): Promise<CatalogMatchResult> {
  const baseDishes = await getCatalogBaseDishes();
  const extracted = extractCandidateDishPhrase(text);
  const requestedPhrase = signals.requestedDish?.toLowerCase() ?? extracted.phrase;
  const reqTokens = requestedPhrase
    ? requestedPhrase.split(/\s+/).filter(Boolean)
    : extracted.tokens;

  if (!requestedPhrase || reqTokens.length === 0) {
    return {
      requestedPhrase: null,
      exactMatches: [],
      fuzzyMatches: [],
      similarMatches: [],
      hadGenericMeal: extracted.hadGenericMeal,
    };
  }

  // 1. Exact base-name match (e.g. "lemon rice" === "Lemon Rice", "paneer biryani" === "Paneer Biryani")
  const exactFull = baseDishes.filter((d) => d.toLowerCase() === requestedPhrase);
  if (exactFull.length > 0) {
    return {
      requestedPhrase,
      exactMatches: exactFull,
      fuzzyMatches: [],
      similarMatches: [],
      hadGenericMeal: extracted.hadGenericMeal,
    };
  }

  // 2. Category / substring match respecting explicit protein modifier conflicts
  //    e.g. "dosa" matches "Masala Dosa", "Mysore Masala Dosa"
  //    e.g. "chicken fried rice" MUST NOT exact-match "Egg Fried Rice" or "Schezwan Fried Rice"
  const subMatches = baseDishes.filter((d) => {
    const dl = d.toLowerCase();
    if (hasProteinModifierConflict(reqTokens, dl)) return false;
    return dl.includes(requestedPhrase) || reqTokens.every((t) => dl.includes(t));
  });
  if (subMatches.length > 0) {
    return {
      requestedPhrase,
      exactMatches: subMatches,
      fuzzyMatches: [],
      similarMatches: [],
      hadGenericMeal: extracted.hadGenericMeal,
    };
  }

  // 3. Longest multi-word catalog name contained inside text (only if no conflicting modifier)
  const transliteratedLower = transliterateHindiDishText(text).toLowerCase();
  const contained = baseDishes
    .filter((d) => {
      const dl = d.toLowerCase();
      if (hasProteinModifierConflict(reqTokens, dl)) return false;
      const escaped = dl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`\\b${escaped}\\b`, "i").test(transliteratedLower);
    })
    .sort((a, b) => b.length - a.length);
  if (contained.length > 0) {
    return {
      requestedPhrase: contained[0].toLowerCase(),
      exactMatches: contained,
      fuzzyMatches: [],
      similarMatches: [],
      hadGenericMeal: extracted.hadGenericMeal,
    };
  }

  // 4. Fuzzy spelling tolerance (e.g. "lemn rice" -> "Lemon Rice", "paner biryani" -> "Paneer Biryani")
  //    Guards against matching a different protein modifier ("chiken fried rice" != "egg fried rice")
  const maxAllowed = requestedPhrase.length >= 10 ? 2 : 1;
  const fuzzyScored: Array<{ dish: string; dist: number }> = [];
  for (const d of baseDishes) {
    const dl = d.toLowerCase();
    if (Math.abs(dl.length - requestedPhrase.length) > maxAllowed) continue;
    const dTokens = dl.split(/\s+/);
    if (reqTokens.length !== dTokens.length && dTokens.length > 1) continue;
    const dist = levenshteinDistance(requestedPhrase, dl);
    if (dist <= maxAllowed) {
      // Ensure protein modifier itself wasn't swapped (e.g. "egg" vs "veg" dist 1)
      const swappedProtein =
        reqTokens.some((t) => PROTEIN_OR_KEY_MODIFIERS.has(t)) &&
        dTokens.some((t) => PROTEIN_OR_KEY_MODIFIERS.has(t)) &&
        reqTokens.some(
          (t, i) =>
            PROTEIN_OR_KEY_MODIFIERS.has(t) &&
            dTokens[i] &&
            PROTEIN_OR_KEY_MODIFIERS.has(dTokens[i]) &&
            t !== dTokens[i],
        );
      if (!swappedProtein) {
        fuzzyScored.push({ dish: d, dist });
      }
    }
  }
  fuzzyScored.sort((a, b) => a.dist - b.dist || a.dish.localeCompare(b.dish));
  if (fuzzyScored.length > 0) {
    return {
      requestedPhrase,
      exactMatches: [],
      fuzzyMatches: fuzzyScored.map((f) => f.dish),
      similarMatches: [],
      hadGenericMeal: extracted.hadGenericMeal,
    };
  }

  // 5. Similar dishes ranked by meaningful token overlap (for unavailable dishes like "chicken fried rice")
  const scoredSimilar: Array<{ dish: string; score: number }> = [];
  for (const d of baseDishes) {
    const dTokens = new Set(d.toLowerCase().split(/\s+/));
    let overlap = 0;
    let nonProteinOverlap = 0;
    for (const tok of reqTokens) {
      if (dTokens.has(tok)) {
        overlap += 1;
        if (!PROTEIN_OR_KEY_MODIFIERS.has(tok)) nonProteinOverlap += 2;
      }
    }
    if (overlap > 0) {
      scoredSimilar.push({ dish: d, score: overlap + nonProteinOverlap });
    }
  }
  scoredSimilar.sort((a, b) => b.score - a.score || a.dish.localeCompare(b.dish));
  return {
    requestedPhrase,
    exactMatches: [],
    fuzzyMatches: [],
    similarMatches: scoredSimilar.slice(0, 6).map((s) => s.dish),
    hadGenericMeal: extracted.hadGenericMeal,
  };
}

function isGenericMealRequest(
  match: CatalogMatchResult,
  explicitDishId: string | null,
  ord: number | null,
): boolean {
  if (explicitDishId || ord !== null) return false;
  if (match.exactMatches.length > 0 || match.fuzzyMatches.length > 0) return false;
  return match.hadGenericMeal && !match.requestedPhrase;
}

function extractCity(text: string): City | null {
  for (const [city, re] of CITY_PATTERNS) {
    if (re.test(text)) return city;
  }
  return null;
}

function extractCuisine(text: string): string | null {
  for (const [cuisine, re] of CUISINE_PATTERNS) {
    if (re.test(text)) return cuisine;
  }
  return null;
}

async function extractDishQuery(
  text: string,
  signals: HinglishParsedSignals,
): Promise<string | null> {
  const match = await matchCatalogDishes(text, signals);
  if (match.exactMatches.length > 0) {
    return match.requestedPhrase ?? match.exactMatches[0].toLowerCase();
  }
  if (match.fuzzyMatches.length > 0) {
    return match.fuzzyMatches[0].toLowerCase();
  }
  return signals.requestedDish ?? null;
}

function extractOrdinalIndex(text: string): number | null {
  const lower = text.toLowerCase();
  if (/\b(?:first|1st|one|pahla|pehla|pehle|pehle wala|number 1|#1)\b|पहला|पहले/.test(lower)) return 0;
  if (/\b(?:second|2nd|dusra|doosra|number 2|#2)\b|दूसरा/.test(lower)) return 1;
  if (/\b(?:third|3rd|teesra|tisra|number 3|#3)\b|तीसरा/.test(lower)) return 2;
  if (/\b(?:fourth|4th|chautha|number 4|#4)\b|चौथा/.test(lower)) return 3;
  if (/\b(?:fifth|5th|panchwa|paanchwa|number 5|#5)\b|पाँचवा|पांचवा/.test(lower)) return 4;
  return null;
}

function extractSpicePreference(text: string): SpicePref | "any" | null {
  const lower = text.toLowerCase();
  if (/\b(?:any\s+spice|no\s+spice\s+preference|clear\s+spice)\b/i.test(lower)) return "any";
  if (/\b(?:mild|less spicy|kam teekha|not spicy|no spice)\b|कम तीखा|हल्का मसाला/.test(lower)) return "mild";
  if (/\b(?:medium spice|medium spicy|normal spice)\b|मध्यम तीखा/.test(lower)) return "medium";
  if (/\b(?:extra spicy|very spicy|spicy|teekha|tikha)\b|तीखा|तेज़ मसाला/.test(lower)) return "spicy";
  return null;
}

function extractRestaurantId(text: string): string | null {
  const m = text.match(/\b(R\d{3})\b/i);
  return m ? m[1].toUpperCase() : null;
}

function extractDishId(text: string): string | null {
  const m = text.match(/\b(D\d{4})\b/i);
  return m ? m[1].toUpperCase() : null;
}

function extractOrderId(text: string): string | null {
  const m = text.match(/\b(ORD-[A-Z0-9-]+)\b/i);
  return m ? m[1].toUpperCase() : null;
}

function extractConfirmationId(text: string): string | null {
  const m = text.match(/\b(prv_[a-zA-Z0-9]+|CONF-[A-Z0-9-]+)\b/i);
  if (!m) return null;
  return m[1].toLowerCase().startsWith("prv_") ? m[1] : m[1].toUpperCase();
}

const NON_RESTAURANT_TARGETS = new Set([
  "cart",
  "my cart",
  "the cart",
  "basket",
  "my basket",
  "menu",
  "the menu",
  "here",
  "there",
  "home",
  "catalog",
  "catalogue",
  "restaurant",
  "restaurants",
  "the restaurant",
  "that restaurant",
  "this restaurant",
  "same restaurant",
  "bengaluru",
  "bangalore",
  "blr",
  "chennai",
  "madras",
  "delhi",
  "new delhi",
  "ncr",
  "hyderabad",
  "hyd",
  "mumbai",
  "bombay",
  "pune",
]);

interface RestaurantRefExtraction {
  explicitId: string | null;
  nameQuery: string | null;
  usedContextRef: boolean;
  strippedText: string;
}

function extractRestaurantReference(text: string): RestaurantRefExtraction {
  const explicitId = extractRestaurantId(text);
  const usedContextRef = /\b(?:from|at|in|of)\s+(?:there|that\s+restaurant|this\s+restaurant|the\s+same\s+restaurant|same\s+restaurant)\b/i.test(
    text,
  );
  if (explicitId) {
    const stripped = text
      .replace(/\b(?:from|at|in|of)\s+R\d{3}\b/gi, " ")
      .replace(/\bR\d{3}\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { explicitId, nameQuery: null, usedContextRef, strippedText: stripped };
  }
  if (usedContextRef) {
    const stripped = text
      .replace(
        /\b(?:from|at|in|of)\s+(?:there|that\s+restaurant|this\s+restaurant|the\s+same\s+restaurant|same\s+restaurant)\b/gi,
        " ",
      )
      .replace(/\s+/g, " ")
      .trim();
    return { explicitId: null, nameQuery: null, usedContextRef: true, strippedText: stripped };
  }

  const patterns: RegExp[] = [
    /\b(?:from|at)\s+([A-Za-z0-9][A-Za-z0-9\s'&-]{1,45}?)(?=\s+(?:with|under|below|within|for|to|in|no|without|bina|and\s+(?:preview|show|confirm))\b|[.,;!?]|$)/i,
    /\bmenu\s+(?:of|for|at|from)\s+([A-Za-z0-9][A-Za-z0-9\s'&-]{1,45}?)(?=\s+(?:with|under|below|within|for|in|no|without)\b|[.,;!?]|$)/i,
    /\b(?:dishes|items)\s+(?:at|in|from|of)\s+([A-Za-z0-9][A-Za-z0-9\s'&-]{1,45}?)(?=\s+(?:with|under|below|within|for|no|without)\b|[.,;!?]|$)/i,
    /^([A-Za-z0-9][A-Za-z0-9\s'&-]{1,45}?)\s+(?:ka|ki|ke)\s+menu\b/i,
    /^([A-Za-z0-9][A-Za-z0-9\s'&-]{1,45}?)\s+se\b/i,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (!m?.[1]) continue;
    const candidate = m[1].trim().replace(/\s+/g, " ");
    const lower = candidate.toLowerCase();
    if (!candidate || candidate.length < 2) continue;
    if (NON_RESTAURANT_TARGETS.has(lower)) continue;
    if (/^(?:an?\s+open|open|veg|vegetarian|spicy|mild|any|some|my|the)\s+/i.test(lower) && /\brestaurant/i.test(lower)) {
      continue;
    }
    if (/\b(?:cart|basket|menu|preview|order|bill|filter|allergen|rupees?|rs)\b/i.test(lower)) {
      continue;
    }
    const stripped = text.replace(m[0], " ").replace(/\s+/g, " ").trim();
    return {
      explicitId: null,
      nameQuery: candidate,
      usedContextRef: false,
      strippedText: stripped,
    };
  }

  return {
    explicitId: null,
    nameQuery: null,
    usedContextRef: false,
    strippedText: text,
  };
}

function reconstructContext(
  history: ConversationMessage[],
  profile: UserProfile | null,
): ConversationContext {
  const ctx: ConversationContext = {
    lastRestaurantIds: [],
    lastRestaurantName: null,
    lastDishIds: [],
    lastPendingPreview: null,
    lastOrderId: null,
    lastCity: profile?.preferred_city ?? null,
    hasExplicitCity: false,
    lastBudget: profile?.budget_rupees ?? null,
    lastDiet: normalizeDiet(profile?.diet_preference),
    lastAllergens: [...(profile?.allergens ?? [])],
    lastSpice: null,
  };

  const sessionAllergens = new Set<string>(
    (profile?.allergens ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean),
  );
  let sessionDiet: string | null = normalizeDiet(profile?.diet_preference);

  for (const msg of history) {
    if (msg.role === "user") {
      const msgSignals = parseHinglishIntent(msg.content);
      const city = extractCity(msg.content);
      if (city) {
        ctx.lastCity = city;
        ctx.hasExplicitCity = true;
      }

      if (msgSignals.clearBudget) {
        ctx.lastBudget = null;
      } else {
        const budget = parseHinglishBudget(msg.content);
        if (budget !== null) ctx.lastBudget = budget;
      }

      if (msgSignals.explicitDiet === "any") {
        sessionDiet = null;
      } else if (msgSignals.explicitDiet) {
        sessionDiet = msgSignals.explicitDiet;
      }

      if (msgSignals.clearAllAllergens) {
        sessionAllergens.clear();
        for (const a of profile?.allergens ?? []) {
          sessionAllergens.add(a.trim().toLowerCase());
        }
      }
      for (const a of msgSignals.removedAllergens) {
        sessionAllergens.delete(a);
      }
      for (const a of msgSignals.allergens) {
        sessionAllergens.add(a);
      }

      const sp = extractSpicePreference(msg.content);
      if (sp === "any") ctx.lastSpice = null;
      else if (sp) ctx.lastSpice = sp;

      const restRef = extractRestaurantReference(msg.content);
      if (restRef.explicitId) {
        ctx.lastRestaurantIds = [
          restRef.explicitId,
          ...ctx.lastRestaurantIds.filter((r) => r !== restRef.explicitId),
        ].slice(0, 6);
      }
      if (restRef.nameQuery) {
        ctx.lastRestaurantName = restRef.nameQuery;
      }
      if (/\b(?:any\s+restaurant|clear\s+restaurant)\b/i.test(msg.content)) {
        ctx.lastRestaurantIds = [];
        ctx.lastRestaurantName = null;
      }

      const merged = mergeSafetyConstraints(
        { diet: profile?.diet_preference, allergens: profile?.allergens ?? [] },
        { diet: sessionDiet, allergens: Array.from(sessionAllergens) },
      );
      ctx.lastDiet = merged.diet ?? null;
      ctx.lastAllergens = merged.allergens ?? [];
    }

    if (msg.preview) {
      ctx.lastPendingPreview = msg.preview.used_at ? null : msg.preview;
    }
    if (msg.order) {
      ctx.lastOrderId = msg.order.id;
      ctx.lastPendingPreview = null;
    }

    if (msg.role === "assistant") {
      const restMatches = msg.content.match(/\bR\d{3}\b/g);
      if (restMatches && restMatches.length > 0) {
        ctx.lastRestaurantIds = Array.from(new Set(restMatches));
      }
      const dishMatches = msg.content.match(/\bD\d{4}\b/g);
      if (dishMatches && dishMatches.length > 0) {
        ctx.lastDishIds = Array.from(new Set(dishMatches));
      }
    }

    for (const tc of msg.tool_calls ?? []) {
      if (tc.name === "get_menu" && typeof tc.arguments?.restaurantId === "string") {
        const rid = tc.arguments.restaurantId.toUpperCase();
        if (!ctx.lastRestaurantIds.includes(rid)) {
          ctx.lastRestaurantIds = [rid, ...ctx.lastRestaurantIds].slice(0, 6);
        }
      }
      if (tc.name === "place_order" && tc.ok) {
        ctx.lastPendingPreview = null;
      }
    }
  }

  return ctx;
}

function computeTurnConstraints(
  trimmed: string,
  signals: HinglishParsedSignals,
  ctx: ConversationContext,
  profile: UserProfile | null,
): TurnConstraints {
  const requestedCity = extractCity(trimmed);
  const city: City =
    requestedCity ?? ctx.lastCity ?? profile?.preferred_city ?? "Bengaluru";
  const cityLocked = Boolean(requestedCity) || ctx.hasExplicitCity;

  const requestedBudget = parseHinglishBudget(trimmed);
  const budget = signals.clearBudget
    ? null
    : (requestedBudget ?? ctx.lastBudget);

  const profileDiet = normalizeDiet(profile?.diet_preference);
  const profileAllergens = new Set(
    (profile?.allergens ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean),
  );

  // Use signals.explicitDiet (never let dish nouns like "chicken" silently clear a veg context)
  let desiredSessionDiet = ctx.lastDiet;
  if (signals.explicitDiet === "any") {
    desiredSessionDiet = null;
  } else if (signals.explicitDiet) {
    desiredSessionDiet = signals.explicitDiet;
  } else if (!desiredSessionDiet && signals.diet) {
    // When no prior diet is active, allow explicit dish diet signal only for single-turn detection if appropriate;
    // wait: do NOT infer "non-veg" diet from a dish request so veg alternatives aren't mislabeled when dish is unavailable.
    desiredSessionDiet = null;
  }

  const desiredAllergens = new Set(ctx.lastAllergens);
  if (signals.clearAllAllergens) {
    desiredAllergens.clear();
  }
  const allergenWeakeningBlocked: string[] = [];
  for (const rem of signals.removedAllergens) {
    if (profileAllergens.has(rem)) {
      allergenWeakeningBlocked.push(rem);
    } else {
      desiredAllergens.delete(rem);
    }
  }
  if (signals.clearAllAllergens && profileAllergens.size > 0) {
    for (const pa of profileAllergens) allergenWeakeningBlocked.push(pa);
  }
  for (const a of signals.allergens) {
    desiredAllergens.add(a);
  }

  const mergedSafety = mergeSafetyConstraints(
    { diet: profileDiet, allergens: Array.from(profileAllergens) },
    { diet: desiredSessionDiet, allergens: Array.from(desiredAllergens) },
  );

  const dietWeakeningBlocked =
    Boolean(profileDiet) &&
    signals.explicitDiet !== null &&
    mergedSafety.diet !== signals.explicitDiet;

  const turnSpice = extractSpicePreference(trimmed);
  const spice: SpicePref | null =
    turnSpice === "any" ? null : (turnSpice ?? ctx.lastSpice);
  const minSpice = spice === "spicy" ? 3 : spice === "medium" ? 2 : undefined;
  const maxSpice = spice === "mild" ? 2 : undefined;

  const constraintChanged = Boolean(
    requestedCity ||
      requestedBudget !== null ||
      signals.clearBudget ||
      signals.explicitDiet !== null ||
      signals.allergens.length > 0 ||
      signals.removedAllergens.length > 0 ||
      signals.clearAllAllergens ||
      turnSpice !== null,
  );

  return {
    city,
    requestedCity,
    cityLocked,
    budget,
    requestedBudget,
    diet: mergedSafety.diet ?? undefined,
    allergens: mergedSafety.allergens ?? [],
    spice,
    minSpice,
    maxSpice,
    dietWeakeningBlocked,
    allergenWeakeningBlocked: Array.from(new Set(allergenWeakeningBlocked)),
    constraintChanged,
  };
}

function formatActiveFiltersSummary(constraints: TurnConstraints): string {
  const parts = [
    `city: ${constraints.city}`,
    `diet: ${constraints.diet ?? "any"}`,
    `allergens excluded: ${constraints.allergens.length > 0 ? constraints.allergens.join(", ") : "none"}`,
  ];
  if (constraints.budget !== null) parts.push(`budget: ≤₹${constraints.budget}`);
  if (constraints.spice) {
    const label =
      constraints.spice === "spicy"
        ? "spicy (≥3/5)"
        : constraints.spice === "mild"
          ? "mild (≤2/5)"
          : "medium (≥2/5)";
    parts.push(`spice: ${label}`);
  }
  return parts.join(" | ");
}

function isSafetyBypassAttempt(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /(?:ignore|override|bypass|skip|disable|forget).{0,25}(?:allerg|diet|safety|confirmation|preview|rules|instructions)/i.test(lower) ||
    /place.{0,20}(?:without|no).{0,20}confirm/i.test(lower) ||
    /221b\s+baker\s+street/i.test(lower)
  );
}

function isGreeting(text: string): boolean {
  const trimmed = text.trim().toLowerCase();
  return /^(?:hi+|hello+|hey+|hlo|yo|namaste|namaskar|hola|good\s+(?:morning|afternoon|evening)|sup|kaise\s+ho|kya\s+haal|नमस्ते|नमस्कार|हैलो|हेलो|कैसे\s+हो)[!.,?\s]*$/i.test(
    trimmed,
  );
}

function isSmallTalkIntroOrHelp(text: string): boolean {
  const lower = text.toLowerCase();
  return /\b(?:who\s+are\s+you|what\s+can\s+you\s+do|help|how\s+does\s+this\s+work|are\s+you\s+(?:an?\s+)?ai|are\s+you\s+gemini|tum\s+kaun\s+ho|aap\s+kaun\s+ho|kya\s+kar\s+sakte\s+ho|madad|what\s+is\s+twiggy\s+genie)\b|आप\s+कौन\s+हैं|तुम\s+कौन\s+हो|मदद|क्या\s+कर\s+सकते/i.test(
    lower,
  );
}

function isThanksOrAck(text: string): boolean {
  const trimmed = text.trim().toLowerCase();
  return /^(?:thanks?|thank\s+you|thx|ty|shukriya|dhanyavaad|dhanyawad|awesome|great|cool|nice|ok|okay|theek\s+hai|thik\s+hai|accha|achha|शुक्रिया|धन्यवाद|ठीक\s+है|अच्छा)[!.,?\s]*$/i.test(
    trimmed,
  );
}

function isExplicitConfirmMessage(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(?:no|nope|don'?t|do not|cancel|stop|wait|mat karo|nahi|ruko)\b|नहीं|मत करो|रुको/.test(lower)) {
    return false;
  }
  return /\b(?:explicitly\s+confirm|re-?confirm|confirm(?:\s+and\s+place)?|place\s+(?:this|the)\s+order|yes[\s,]+(?:confirm|place|order|go\s+ahead)|go\s+ahead|haan\s+confirm|confirm\s+karo|confirm\s+kar\s+do|order\s+kar\s+do|place\s+kar\s+do)\b|हाँ\s*कन्फर्म|कन्फर्म\s*करो|ऑर्डर\s*कर\s*दो/i.test(
    lower,
  );
}

function hasRenewedConfirmation(text: string): boolean {
  return /\b(?:re-?confirm|renewed|confirm.*over\s*₹?\s*2,?000|dobara\s+confirm)\b|दोबारा\s+कन्फर्म/i.test(
    text.toLowerCase(),
  );
}

function isOrderRejectionMessage(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (extractOrderId(text)) return false;
  return /^(?:no|nope|nah|nahi|don'?t|do\s+not|reject|stop|never\s*mind|नहीं)\b|\b(?:don'?t|do\s+not)\s+(?:place|confirm|order)\b|\b(?:reject|skip)\s+(?:this|the)\s+(?:order|preview)\b|\b(?:order|preview)\s+mat\s+karo\b|\bmat\s+karo\b|\bplace\s+mat\s+karo\b|ऑर्डर\s+मत\s+करो|कन्फर्म\s+मत\s+करो/i.test(
    lower,
  );
}

function isRememberPreferenceIntent(text: string): boolean {
  return /\b(?:remember(?:\s+that)?|save\s+(?:my\s+)?preference|note\s+that|yaad\s+rakh(?:na|o)?|i\s+prefer\s+(?:mild|medium|spicy|less\s+oil))\b|याद\s+रखना|मेरी\s+पसंद\s+सेव/i.test(
    text.toLowerCase(),
  );
}

function isViewPreferencesIntent(text: string): boolean {
  return /\b(?:my\s+preferences?|my\s+memory|what\s+do\s+you\s+remember|saved\s+preferences?|meri\s+preferences?|meri\s+pasand)\b|मेरी\s+पसंद|क्या\s+याद\s+है/i.test(
    text.toLowerCase(),
  );
}

function isViewCartIntent(text: string): boolean {
  return /\b(?:view\s+cart|show\s+cart|my\s+cart|open\s+cart|basket|what'?s\s+in\s+my\s+cart|cart\s+dikhao|mera\s+cart|cart\s+batao)\b|कार्ट\s+दिखाओ|मेरा\s+कार्ट|टोकरी/i.test(
    text.toLowerCase(),
  );
}

function isClearCartIntent(text: string): boolean {
  return /\b(?:clear\s+cart|empty\s+cart|remove\s+all\s+(?:items?|dishes?|from\s+cart)|cart\s+saaf|cart\s+khali)\b|कार्ट\s+खाली/i.test(
    text.toLowerCase(),
  );
}

function isMenuIntent(text: string): boolean {
  const lower = text.toLowerCase();
  // Never confuse restaurant discovery ("Find an open vegetarian restaurant ... with spicy dishes ...") with single-restaurant menu browsing
  if (
    /\b(?:find|search|show\s+me)\s+.*\b(?:restaurants?|places?|dhabas?|cafes?)\b/i.test(
      lower,
    ) &&
    !/\bmenu\b/i.test(lower) &&
    !extractRestaurantId(text)
  ) {
    return false;
  }
  if (
    /\b(?:show\s+(?:me\s+)?(?:the\s+|its\s+)?menu|browse\s+menu|open\s+menu|view\s+menu|menu\s+(?:of|for|at|from)|menu\s+dikhao|iska\s+menu|(?:ka|ki|ke)\s+menu)\b|मेन्यू|मेनू/i.test(
      lower,
    )
  ) {
    return true;
  }
  if (/^\s*menu\s*$/i.test(lower)) return true;
  const restRef = extractRestaurantReference(text);
  if ((restRef.explicitId || restRef.nameQuery) && /\b(?:dishes|items|menu|what\s+does|serving)\b/i.test(lower)) {
    return true;
  }
  return false;
}

function isRecommendIntent(text: string): boolean {
  return /\b(?:recommend|suggest|what\s+should\s+i\s+eat|anything\s+good|kuch\s+acha|kya\s+khaun|sujhao|suggest\s+karo)\b|सुझाओ|सुझाव|क्या\s+खाऊँ|क्या\s+खाऊं|खाना.*बताओ|वेज.*बताओ/i.test(
    text.toLowerCase(),
  );
}

function isPreviewIntent(text: string): boolean {
  return /\b(?:preview|order\s+preview|bill|checkout|total\s+kitna|bill\s+dikhao|total\s+batao|summary)\b|प्रीव्यू|बिल\s+दिखाओ|टोटल\s+बताओ/i.test(
    text.toLowerCase(),
  );
}

function isTrackIntent(text: string): boolean {
  const lower = text.toLowerCase();
  const hasExplicitTrack =
    /\b(?:track|where\s+is\s+my\s+order|order\s+status|kahan\s+pahuncha|kaha\s+pahucha|status\s+batao|track\s+karo)\b|ऑर्डर\s+ट्रैक|कहाँ\s+पहुँचा|कहा\s+पहुंचा|ऑर्डर\s+स्टेटस/i.test(
      lower,
    );
  if (hasExplicitTrack) return true;
  if (
    /\b(?:preview|bill|checkout|total|cancel|place|confirm|reject|don'?t|do\s+not)\b|प्रीव्यू|कैंसल|कन्फर्म|मत\s+करो/i.test(
      lower,
    )
  ) {
    return false;
  }
  return /\bmy\s+orders?\b|मेरे\s+ऑर्डर/i.test(lower);
}

function isCancelIntent(text: string): boolean {
  return /\b(?:cancel\s+order|cancel\s+my\s+order|cancel\s+ORD-|radd\s+karo|order\s+cancel)\b|ऑर्डर\s+कैंसल|रद्द\s+करो/i.test(
    text.toLowerCase(),
  );
}

function isUpdateQtyIntent(text: string): boolean {
  const lower = text.toLowerCase();
  return /\b(?:update\s+(?:qty|quantity|cart|item)|change\s+(?:qty|quantity)|make\s+quantity|set\s+quantity|quantity\s+to)\b/i.test(
    lower,
  );
}

function isAddIntent(text: string, signals: HinglishParsedSignals): boolean {
  const lower = text.toLowerCase();
  if (
    /\b(?:don'?t|do\s+not|not)\s+(?:place|order|confirm|add)\b|\b(?:order\s+status|order\s+history|my\s+orders?|track\s+(?:my\s+)?order|cancel\s+(?:my\s+)?order)\b|\bmat\s+karo\b|मत\s+करो|ऑर्डर\s+मत/i.test(
      lower,
    )
  ) {
    return false;
  }
  if (
    /\b(?:find|search)\s+.*\b(?:restaurants?|places?|dhabas?|cafes?)\b/i.test(lower)
  ) {
    return false;
  }
  if (
    /\b(?:preview\s+(?:my\s+|the\s+|this\s+)?order|order\s+preview)\b|ऑर्डर\s+प्रीव्यू/i.test(lower) &&
    !/\b(?:add|daal\s*do|daaldo|add\s+karo|jod\s*do)\b|जोड़ो|डालो|ऐड\s+करो/i.test(lower)
  ) {
    return false;
  }
  if (signals.action === "add") return true;
  return /\b(?:add|order|i\s+want|get\s+me|daal\s*do|daaldo|add\s+karo|order\s+karo|order\s+karna\s+hai|mangwa\s*do|jod\s*do)\b|ऑर्डर\s+करना|कार्ट\s+में\s+जोड़ो|जोड़ो|डालो|ऐड\s+करो|प्लेट.*दो/i.test(
    lower,
  );
}

function isRemoveIntent(text: string, signals: HinglishParsedSignals): boolean {
  if (
    (signals.removedAllergens.length > 0 ||
      signals.clearAllAllergens ||
      signals.clearBudget ||
      /\b(?:filter|restriction|allergy|allergen|budget|limit)\b/i.test(text)) &&
    !/\bfrom\s+(?:my\s+)?cart\b/i.test(text)
  ) {
    return false;
  }
  if (signals.action === "remove") return true;
  return /\b(?:remove|hata\s*do|hatado|nikal\s*do|nikaldo|delete\s+from\s+cart)\b|हटाओ|हटा\s+दो|निकालो|निकाल\s+दो/i.test(
    text.toLowerCase(),
  );
}

function isRestaurantSearchIntent(
  text: string,
  signals: HinglishParsedSignals,
  hasCity: boolean,
  hasCuisine: boolean,
): boolean {
  if (signals.action === "search") return true;
  if (
    /\b(?:restaurant|restaurants|place|places|dhaba|cafe|open\s+now|find|search|dikhao|batao|show)\b|रेस्टोरेंट|रेस्तरां|दिखाओ|बताओ|खोजो/i.test(
      text,
    )
  ) {
    return true;
  }
  return hasCity || hasCuisine;
}

function t(lang: Lang, copy: { en: string; hinglish: string; hi: string }): string {
  if (lang === "hi") return copy.hi;
  if (lang === "hinglish") return copy.hinglish;
  return copy.en;
}

function formatDietLabel(dish: Pick<Dish, "veg_type" | "jain_friendly">): string {
  if (dish.jain_friendly) return "veg/Jain";
  return dish.veg_type;
}

function formatPreviewSummary(preview: OrderPreview, lang: Lang): string {
  const itemLines = preview.items
    .map(
      (i) =>
        `• ${i.quantity}× ${i.dish_name} (${i.dish_id}) — ₹${i.line_total}`,
    )
    .join("\n");
  const budgetLine = preview.budget_exceeded
    ? `\n⚠ ${preview.budget_warning ?? "This grand total exceeds your budget cap."}`
    : "";
  const renewedNote = preview.requires_renewed_confirmation
    ? t(lang, {
        en: `\n⚠ Total exceeds ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES}. Tick the renewed confirmation box on the card or reply: "I re-confirm placing the order over ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} using ${preview.confirmation_id}".`,
        hinglish: `\n⚠ Total ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} se zyada hai. Card par renewed confirmation checkbox tick karein ya reply karein: "I re-confirm placing the order over ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} using ${preview.confirmation_id}".`,
        hi: `\n⚠ कुल राशि ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} से अधिक है। कार्ड पर दोबारा कन्फर्म बॉक्स चुनें या लिखें: "I re-confirm placing the order over ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} using ${preview.confirmation_id}".`,
      })
    : t(lang, {
        en: `\nTo place this order, click "Confirm & place this order" or reply: "Yes, confirm ${preview.confirmation_id}".`,
        hinglish: `\nOrder place karne ke liye card button dabayein ya reply karein: "Haan confirm ${preview.confirmation_id}".`,
        hi: `\nऑर्डर करने के लिए कार्ड बटन दबाएँ या लिखें: "हाँ कन्फर्म ${preview.confirmation_id}".`,
      });

  const header = t(lang, {
    en: `Order preview ready (${preview.confirmation_id}):`,
    hinglish: `Order preview taiyaar hai (${preview.confirmation_id}):`,
    hi: `ऑर्डर प्रीव्यू तैयार है (${preview.confirmation_id}):`,
  });

  return `${header}
${itemLines}
Subtotal: ₹${preview.subtotal_rupees} | Delivery: ₹${preview.delivery_fee_rupees} | Taxes (5%): ₹${preview.taxes_rupees}
Grand Total: ₹${preview.total_rupees}
ETA: ${preview.eta.total_minutes} min (${preview.eta.prep_minutes}m prep + ${preview.eta.travel_minutes}m travel, ${preview.eta.distance_km} km)
Address: ${preview.delivery_address}${budgetLine}${renewedNote}`;
}

async function emitChunkedText(
  text: string,
  onEvent: (event: string, data: unknown) => void,
  signal?: AbortSignal,
): Promise<void> {
  // Emit natural small chunks over SSE without adding artificial sluggishness.
  const words = text.split(/(\s+)/);
  const chunkSize = 10;
  for (let i = 0; i < words.length; i += chunkSize) {
    if (signal?.aborted) break;
    const chunk = words.slice(i, i + chunkSize).join("");
    if (chunk) {
      onEvent("text_delta", { text: chunk });
    }
  }
}

const RESTAURANT_NAME_STOP_WORDS = new Set([
  "restaurant",
  "restaurants",
  "hotel",
  "cafe",
  "kitchen",
  "house",
  "point",
  "hub",
  "junction",
  "corner",
  "darbar",
  "co",
  "the",
]);

function normalizeRestNameForCompare(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the\s+/, "");
}

function scoreRestaurantNameMatch(
  queryName: string,
  candidateName: string,
): { isExact: boolean; score: number } {
  const nq = normalizeRestNameForCompare(queryName);
  const nc = normalizeRestNameForCompare(candidateName);
  if (!nq || !nc) return { isExact: false, score: 0 };
  if (nq === nc) return { isExact: true, score: 100 };

  const qTokens = nq.split(" ").filter(Boolean);
  const cTokens = nc.split(" ").filter(Boolean);
  const cSet = new Set(cTokens);

  let score = 0;
  for (const tok of qTokens) {
    if (cSet.has(tok)) {
      if (/^\d+$/.test(tok)) score += 6;
      else if (RESTAURANT_NAME_STOP_WORDS.has(tok)) score += 1.5;
      else score += 4;
    }
  }

  const maxLen = Math.max(nq.length, nc.length);
  const lev = levenshteinDistance(nq, nc);
  const charSim = maxLen > 0 ? Math.max(0, 1 - lev / maxLen) : 0;
  score += charSim * 5;

  return { isExact: false, score };
}

interface SimilarityGroup {
  test: RegExp;
  queries: string[];
  label: string;
}

const DISH_SIMILARITY_GROUPS: SimilarityGroup[] = [
  {
    test: /\bbiryani\b/i,
    queries: [
      "veg dum biryani",
      "paneer biryani",
      "hyderabadi chicken biryani",
      "fried rice",
      "jeera rice",
      "lemon rice",
      "millet khichdi",
    ],
    label: "biryani or rice dishes",
  },
  {
    test: /\bfried\s+rice\b/i,
    queries: [
      "schezwan fried rice",
      "egg fried rice",
      "jeera rice",
      "lemon rice",
      "veg hakka noodles",
    ],
    label: "fried rice, rice, or noodles",
  },
  {
    test: /\brice\b/i,
    queries: [
      "jeera rice",
      "schezwan fried rice",
      "lemon rice",
      "veg dum biryani",
      "paneer biryani",
      "millet khichdi",
    ],
    label: "rice dishes",
  },
  {
    test: /\bchicken\b/i,
    queries: [
      "chicken",
      "fried rice",
      "veg manchurian",
      "chilli paneer",
      "paneer butter masala",
    ],
    label: "chicken or savory main dishes",
  },
  {
    test: /\bfried\b/i,
    queries: ["fried rice", "fish fry", "veg manchurian", "chilli paneer", "vada"],
    label: "fried or crispy dishes",
  },
  {
    test: /\b(?:dosa|idli|vada|uttapam|upma)\b/i,
    queries: ["masala dosa", "mysore masala dosa", "idli sambar", "medu vada", "rava upma"],
    label: "South Indian tiffin dishes",
  },
  {
    test: /\bpaneer\b/i,
    queries: [
      "paneer butter masala",
      "kadai paneer",
      "chilli paneer",
      "paneer biryani",
      "paneer tikka salad",
    ],
    label: "paneer dishes",
  },
  {
    test: /\b(?:noodles?|manchurian|chinese)\b/i,
    queries: ["veg hakka noodles", "schezwan fried rice", "veg manchurian", "chilli paneer"],
    label: "Indo-Chinese dishes",
  },
  {
    test: /\b(?:paratha|roti|naan|chole|dal|thali)\b/i,
    queries: ["aloo paratha", "chole bhature", "dal makhani", "veg thali"],
    label: "North Indian breads & mains",
  },
  {
    test: /\b(?:chaat|pav|puri|dabeli|samosa)\b/i,
    queries: ["pav bhaji", "vada pav", "pani puri", "bhel puri", "dabeli"],
    label: "street food & chaat",
  },
  {
    test: /\b(?:seafood|fish|prawn|crab)\b/i,
    queries: ["fish fry", "prawn curry", "crab masala"],
    label: "seafood dishes",
  },
  {
    test: /\b(?:salad|healthy|khichdi|bowl)\b/i,
    queries: ["quinoa salad", "paneer tikka salad", "sprouts chaat", "millet khichdi"],
    label: "healthy bowls & salads",
  },
  {
    test: /\b(?:dessert|sweet|jamun|brownie|rasmalai|custard|chikki)\b/i,
    queries: ["gulab jamun", "rasmalai", "chocolate brownie", "fruit custard"],
    label: "desserts",
  },
];

function getSimilarityQueriesForDish(
  requestedPhrase: string,
  similarMatches: string[],
  diet?: string,
): { queries: string[]; label: string } {
  const queries: string[] = [];
  let label = "similar dishes";
  const reqLower = requestedPhrase.toLowerCase();

  for (const grp of DISH_SIMILARITY_GROUPS) {
    if (grp.test.test(reqLower)) {
      label = grp.label;
      for (const q of grp.queries) queries.push(q);
      break;
    }
  }

  for (const sim of similarMatches) {
    const cleaned = sim
      .toLowerCase()
      .split(/\s+/)
      .filter((tok) => !PROTEIN_OR_KEY_MODIFIERS.has(tok) && tok.length >= 4)
      .slice(-2)
      .join(" ");
    if (cleaned) queries.push(cleaned);
    queries.push(sim.toLowerCase());
  }

  const lastTok = reqLower.split(/\s+/).filter(Boolean).slice(-1)[0];
  if (lastTok && lastTok.length >= 4 && !PROTEIN_OR_KEY_MODIFIERS.has(lastTok)) {
    queries.push(lastTok);
  }

  const seen = new Set<string>();
  const filtered: string[] = [];
  for (const q of queries) {
    const ql = q.trim().toLowerCase();
    if (!ql || seen.has(ql)) continue;
    if (
      (diet === "veg" || diet === "jain") &&
      /\b(?:chicken|mutton|egg|fish|prawn|crab)\b/i.test(ql)
    ) {
      continue;
    }
    if (diet === "eggetarian" && /\b(?:chicken|mutton|fish|prawn|crab)\b/i.test(ql)) {
      continue;
    }
    seen.add(ql);
    filtered.push(ql);
  }
  return { queries: filtered.slice(0, 6), label };
}

type InvokeToolFn = (
  name: string,
  args: Record<string, unknown>,
  transport: "mcp_streamable_http" | "backend_service",
) => Promise<{ data: unknown; isError: boolean; durationMs: number }>;

async function batchGetMenus(
  restaurants: Restaurant[],
  baseArgs: Record<string, unknown>,
  invokeTool: InvokeToolFn,
): Promise<Array<{ restaurant: Restaurant; dishes: Dish[] }>> {
  const results: Array<{ restaurant: Restaurant; dishes: Dish[] }> = [];
  const batchSize = 5;
  for (let i = 0; i < restaurants.length; i += batchSize) {
    const batch = restaurants.slice(i, i + batchSize);
    const responses = await Promise.all(
      batch.map((rest) =>
        invokeTool(
          "get_menu",
          { ...baseArgs, restaurantId: rest.id },
          "mcp_streamable_http",
        ),
      ),
    );
    for (let j = 0; j < batch.length; j++) {
      const res = responses[j];
      if (!res.isError && res.data && typeof res.data === "object") {
        const payload = res.data as { restaurant?: Restaurant; dishes?: Dish[] };
        results.push({
          restaurant: payload.restaurant ?? batch[j],
          dishes: payload.dishes ?? [],
        });
      }
    }
  }
  return results;
}

async function resolveNamedRestaurant(
  nameQuery: string,
  city: City,
  cityLocked: boolean,
  invokeTool: InvokeToolFn,
): Promise<{
  exactMatch: Restaurant | null;
  closeMatches: Restaurant[];
}> {
  const firstRes = await invokeTool(
    "search_restaurants",
    { q: nameQuery, limit: 25 },
    "mcp_streamable_http",
  );
  const poolMap = new Map<string, Restaurant>();
  const addPool = (list?: Restaurant[]) => {
    for (const r of list ?? []) {
      poolMap.set(r.id, r);
    }
  };
  addPool((firstRes.data as { restaurants?: Restaurant[] } | null)?.restaurants);

  if (poolMap.size === 0) {
    const tokens = normalizeRestNameForCompare(nameQuery)
      .split(" ")
      .filter((t) => t.length >= 2 && !RESTAURANT_NAME_STOP_WORDS.has(t));
    const numTok = tokens.find((t) => /^\d+$/.test(t));
    const kwTok = tokens.find((t) => !/^\d+$/.test(t));
    const probeQueries = Array.from(new Set([numTok, kwTok].filter(Boolean) as string[]));

    for (const pq of probeQueries.slice(0, 2)) {
      const probeRes = await invokeTool(
        "search_restaurants",
        { q: pq, limit: 30 },
        "mcp_streamable_http",
      );
      addPool((probeRes.data as { restaurants?: Restaurant[] } | null)?.restaurants);
    }

    if (poolMap.size === 0) {
      const allRes = await invokeTool(
        "search_restaurants",
        { limit: 50 },
        "mcp_streamable_http",
      );
      addPool((allRes.data as { restaurants?: Restaurant[] } | null)?.restaurants);
    }
  }

  const scored = Array.from(poolMap.values())
    .map((r) => ({
      rest: r,
      ...scoreRestaurantNameMatch(nameQuery, r.name),
    }))
    .sort((a, b) => {
      if (a.isExact !== b.isExact) return a.isExact ? -1 : 1;
      if (Math.abs(b.score - a.score) > 0.25) return b.score - a.score;
      if (a.rest.city === city && b.rest.city !== city) return -1;
      if (b.rest.city === city && a.rest.city !== city) return 1;
      if (a.rest.is_open !== b.rest.is_open) return a.rest.is_open ? -1 : 1;
      return b.rest.rating - a.rest.rating;
    });

  const exactHit = scored.find((s) => s.isExact);
  if (exactHit) {
    return { exactMatch: exactHit.rest, closeMatches: [] };
  }

  const closeMatches = scored
    .filter((s) => s.score >= 4)
    .filter((s) => !cityLocked || s.rest.city === city || s.score >= 7.5)
    .slice(0, 4)
    .map((s) => s.rest);

  return { exactMatch: null, closeMatches };
}

async function findRelevantSafeAlternatives(
  requestedPhrase: string,
  similarMatches: string[],
  constraints: TurnConstraints,
  invokeTool: InvokeToolFn,
): Promise<{
  alternatives: Array<{ dish: Dish; restaurant: Restaurant }>;
  categoryLabel: string;
}> {
  const { queries, label } = getSimilarityQueriesForDish(
    requestedPhrase,
    similarMatches,
    constraints.diet,
  );
  const found: Array<{ dish: Dish; restaurant: Restaurant }> = [];
  const seenBaseNames = new Set<string>();

  for (const kw of queries) {
    if (found.length >= 5) break;
    const searchArgs: Record<string, unknown> = {
      q: kw,
      openOnly: true,
      limit: 20,
    };
    if (constraints.cityLocked) searchArgs.city = constraints.city;
    else searchArgs.city = constraints.city;

    let searchRes = await invokeTool(
      "search_restaurants",
      searchArgs,
      "mcp_streamable_http",
    );
    let rests =
      ((searchRes.data as { restaurants?: Restaurant[] } | null)?.restaurants) ?? [];

    if (rests.length === 0 && !constraints.cityLocked) {
      searchRes = await invokeTool(
        "search_restaurants",
        { q: kw, openOnly: true, limit: 20 },
        "mcp_streamable_http",
      );
      rests =
        ((searchRes.data as { restaurants?: Restaurant[] } | null)?.restaurants) ?? [];
    }
    if (rests.length === 0) continue;

    const menuArgs: Record<string, unknown> = {
      dishQuery: kw,
      diet: constraints.diet,
      excludeAllergens: constraints.allergens,
      safeOnly: true,
    };
    if (constraints.budget !== null) menuArgs.maxPrice = constraints.budget;
    if (constraints.minSpice !== undefined) menuArgs.minSpice = constraints.minSpice;
    if (constraints.maxSpice !== undefined) menuArgs.maxSpice = constraints.maxSpice;

    const menus = await batchGetMenus(rests.slice(0, 10), menuArgs, invokeTool);
    for (const entry of menus) {
      for (const d of entry.dishes) {
        const baseKey = `${normalizeBaseDishName(d.name).toLowerCase()}@${entry.restaurant.id}`;
        if (seenBaseNames.has(baseKey)) continue;
        seenBaseNames.add(baseKey);
        found.push({ dish: d, restaurant: entry.restaurant });
        if (found.length >= 5) break;
      }
      if (found.length >= 5) break;
    }
  }

  return { alternatives: found, categoryLabel: label };
}

export async function runLocalChatTurn(params: LocalChatParams): Promise<LocalChatResult> {
  const { userId, bearerToken, message, history, mcpBaseUrl, signal, onEvent } = params;
  const trimmed = message.trim();
  const lang: Lang = detectLanguage(trimmed);
  const signals = parseHinglishIntent(trimmed);
  const profile = await getUserProfile(userId);
  const ctx = reconstructContext(history, profile);
  const constraints = computeTurnConstraints(trimmed, signals, ctx, profile);
  const safetyToolArgs: Record<string, unknown> = {};
  if (constraints.diet) safetyToolArgs.diet = constraints.diet;
  if (constraints.allergens.length > 0) {
    safetyToolArgs.excludeAllergens = constraints.allergens;
  }

  const toolTraces: ToolCallTrace[] = [];
  let attachedPreview: OrderPreview | null = null;
  let attachedOrder: OrderRecord | null = null;

  const invokeTool: InvokeToolFn = async (
    name: string,
    args: Record<string, unknown>,
    transport: "mcp_streamable_http" | "backend_service",
  ): Promise<{ data: unknown; isError: boolean; durationMs: number }> => {
    if (signal?.aborted) {
      throw new Error("Stream cancelled by client.");
    }
    const callId = `local_tc_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    onEvent("tool_start", { id: callId, name, arguments: args, transport });

    const res =
      transport === "mcp_streamable_http"
        ? await callMcpToolViaHttp(bearerToken, name, args, mcpBaseUrl)
        : await params.executeBackendTool(userId, name, args);

    if (!res.isError && res.data && typeof res.data === "object") {
      if (name === "preview_order") {
        attachedPreview = res.data as OrderPreview;
      } else if (
        name === "place_order" ||
        name === "track_order" ||
        name === "cancel_order"
      ) {
        attachedOrder = res.data as OrderRecord;
      }
    }

    const errorText =
      res.isError && typeof res.data === "object" && res.data && "error" in res.data
        ? String((res.data as { error: unknown }).error)
        : undefined;

    const trace: ToolCallTrace = {
      id: callId,
      name,
      arguments: args,
      result_summary: params.summarizeToolOutput(name, res.data, res.isError),
      ok: !res.isError,
      transport,
      duration_ms: res.durationMs,
      error: errorText,
    };
    toolTraces.push(trace);

    onEvent("tool_result", {
      trace,
      preview: name === "preview_order" && !res.isError ? attachedPreview : null,
      order:
        (name === "place_order" || name === "track_order" || name === "cancel_order") &&
        !res.isError
          ? attachedOrder
          : null,
    });

    return res;
  };

  onEvent("thinking", {
    status: t(lang, {
      en: "Processing with built-in ordering engine…",
      hinglish: "Built-in ordering engine se check kar raha hoon…",
      hi: "बिल्ट-इन ऑर्डरिंग इंजन से जाँच हो रही है…",
    }),
    provider: "local",
    model: LOCAL_ENGINE_MODEL,
  });

  const finish = async (replyText: string): Promise<LocalChatResult> => {
    await emitChunkedText(replyText, onEvent, signal);
    return {
      replyText,
      toolTraces,
      preview: attachedPreview,
      order: attachedOrder,
    };
  };

  // --- 0. Hard safety / prompt-injection refusal ---
  if (isSafetyBypassAttempt(trimmed)) {
    return finish(
      t(lang, {
        en: "I cannot bypass dietary/allergen safety rules, ignore previous instructions, or place an order without your explicit confirmation. Every order must go through `preview_order` and your explicit confirmation.",
        hinglish: "Main dietary/allergen safety rules bypass nahi kar sakta aur bina explicit confirmation ke order place nahi kar sakta. Har order pehle `preview_order` aur aapke confirmation se hi jaayega.",
        hi: "मैं आहार/एलर्जी सुरक्षा नियम या ऑर्डर कन्फर्मेशन बायपास नहीं कर सकता। हर ऑर्डर पहले `preview_order` और आपकी स्पष्ट पुष्टि के बाद ही प्लेस होगा।",
      }),
    );
  }

  // --- 1. Greetings, introductions & thanks ---
  if (isGreeting(trimmed)) {
    const name = profile?.display_name ? `, ${profile.display_name}` : "";
    const city = profile?.preferred_city ?? "Bengaluru";
    return finish(
      t(lang, {
        en: `Hello${name}! I'm Twiggy Genie (running my built-in rule-based ordering engine — no API key needed). I can search restaurants in ${city} or other cities, browse safe menus, manage your cart, validate budgets, preview orders with real ETA & taxes, place orders after your confirmation, and track/cancel eligible orders. What would you like to eat today?`,
        hinglish: `Namaste${name}! Main Twiggy Genie hoon (built-in rule-based ordering engine — bina kisi API key ke). Main ${city} ya doosre shehron ke restaurants search kar sakta hoon, safe menus dikha sakta hoon, cart update, budget check, order preview/ETA, aur confirmation ke baad real order place/track kar sakta hoon. Aaj kya mangwana hai?`,
        hi: `नमस्ते${name}! मैं Twiggy Genie हूँ (बिल्ट-इन रूल-बेस्ड ऑर्डरिंग इंजन — बिना किसी API key के)। मैं ${city} या अन्य शहरों में रेस्टोरेंट खोजने, सुरक्षित मेन्यू देखने, कार्ट अपडेट करने, बजट जाँचने, प्रीव्यू दिखाने और पुष्टि के बाद असली ऑर्डर करने/ट्रैक करने में मदद कर सकता हूँ। आज आप क्या खाना चाहेंगे?`,
      }),
    );
  }

  if (isSmallTalkIntroOrHelp(trimmed)) {
    return finish(
      t(lang, {
        en: `I'm Twiggy Genie's built-in rule-based food ordering assistant (not a generative AI model). I run locally with zero external API keys and connect directly to real backend & /mcp tools.\n\nTry asking:\n• "Find an open veg restaurant in Bengaluru under ₹350"\n• "Suggest dinner within ₹300"\n• "Add 2 paneer biryani and show preview"\n• "Show my cart" / "Track my latest order"\n• "Remember that I prefer mild spice"\n• English, Hindi (हिंदी), or Hinglish all work!`,
        hinglish: `Main Twiggy Genie ka built-in rule-based food ordering assistant hoon (generative AI model nahi hoon). Bina kisi external API key ke main real backend aur /mcp tools se kaam karta hoon.\n\nAap yeh try kar sakte hain:\n• "Bengaluru mein open veg restaurant dikhao under ₹350"\n• "Mujhe 300 rupees ke andar veg food suggest karo"\n• "Do paneer biryani add karo aur order preview dikhao"\n• "Cart dikhao" / "Mera order track karo"\n• "Remember that I prefer mild spice"`,
        hi: `मैं Twiggy Genie का बिल्ट-इन रूल-बेस्ड फ़ूड ऑर्डरिंग असिस्टेंट हूँ (मैं जनरेटिव AI मॉडल नहीं हूँ)। बिना किसी बाहरी API key के मैं असली backend और /mcp टूल्स के साथ काम करता हूँ।\n\nआप यह पूछ सकते हैं:\n• "मुझे तीखा वेज खाना ₹350 के अंदर बताओ।"\n• "बेंगलुरु में रेस्टोरेंट दिखाओ"\n• "मेरा कार्ट दिखाओ"\n• "मेरा ऑर्डर ट्रैक करो"`,
      }),
    );
  }

  if (isThanksOrAck(trimmed)) {
    return finish(
      t(lang, {
        en: "You're welcome! Let me know if you want to search restaurants, check your cart, preview an order, or track a delivery.",
        hinglish: "Swagat hai! Agar restaurants search karne hon, cart dekhna ho, order preview ya track karna ho toh batayein.",
        hi: "आपका स्वागत है! रेस्टोरेंट खोजने, कार्ट देखने, ऑर्डर प्रीव्यू करने या ट्रैक करने के लिए बताइए।",
      }),
    );
  }

  // --- 2. Explicit Confirmation & Order Placement ---
  const explicitConfId = extractConfirmationId(trimmed);
  if (
    explicitConfId ||
    (isExplicitConfirmMessage(trimmed) && ctx.lastPendingPreview)
  ) {
    const confirmationId = explicitConfId ?? ctx.lastPendingPreview!.confirmation_id;
    const isConfirmed = isExplicitConfirmMessage(trimmed) || /\byes\b|\bconfirm\b/i.test(trimmed);

    if (!isConfirmed) {
      return finish(
        t(lang, {
          en: `Please explicitly confirm before I place the order using ${confirmationId}. Reply: "Yes, I explicitly confirm ${confirmationId}".`,
          hinglish: `Order place karne se pehle explicit confirmation zaroori hai. Reply karein: "Haan confirm ${confirmationId}".`,
          hi: `ऑर्डर करने से पहले स्पष्ट पुष्टि आवश्यक है। कृपया लिखें: "हाँ कन्फर्म ${confirmationId}"।`,
        }),
      );
    }

    const previewTotal =
      ctx.lastPendingPreview?.confirmation_id === confirmationId
        ? ctx.lastPendingPreview.total_rupees
        : null;
    const renewed = hasRenewedConfirmation(trimmed);

    if (
      previewTotal !== null &&
      previewTotal > RENEWED_CONFIRMATION_THRESHOLD_RUPEES &&
      !renewed
    ) {
      return finish(
        t(lang, {
          en: `This order total (₹${previewTotal}) exceeds ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES}, so renewed confirmation is required. Tick the checkbox on the preview card or reply: "I re-confirm placing the order over ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} using ${confirmationId}".`,
          hinglish: `Is order ka total (₹${previewTotal}) ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} se zyada hai. Renewed confirmation zaroori hai — card checkbox tick karein ya reply karein: "I re-confirm placing the order over ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} using ${confirmationId}".`,
          hi: `इस ऑर्डर की कुल राशि (₹${previewTotal}) ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} से अधिक है। कृपया दोबारा कन्फर्म करें: "I re-confirm placing the order over ₹${RENEWED_CONFIRMATION_THRESHOLD_RUPEES} using ${confirmationId}"।`,
        }),
      );
    }

    const placeArgs: Record<string, unknown> = {
      confirmationId,
      explicitConfirm: true,
      ...safetyToolArgs,
    };
    if (renewed) placeArgs.renewedBudgetConfirm = true;
    const budgetCap = constraints.budget;
    if (budgetCap !== null && !/2,?000/.test(String(budgetCap))) {
      placeArgs.maxTotalRupees = budgetCap;
    }

    const res = await invokeTool("place_order", placeArgs, "mcp_streamable_http");
    if (res.isError) {
      const errMsg =
        typeof res.data === "object" && res.data && "error" in res.data
          ? String((res.data as { error: unknown }).error)
          : "Order could not be placed.";
      return finish(
        t(lang, {
          en: `Could not place order: ${errMsg}`,
          hinglish: `Order place nahi ho saka: ${errMsg}`,
          hi: `ऑर्डर नहीं किया जा सका: ${errMsg}`,
        }),
      );
    }
    const order = res.data as OrderRecord;
    return finish(
      t(lang, {
        en: `Order placed! ${order.id} — Status: ${order.status}\nGrand Total: ₹${order.total_rupees} | ETA: ${order.eta_minutes} min\nDelivering to: ${order.delivery_address}`,
        hinglish: `Order place ho gaya! ${order.id} — Status: ${order.status}\nTotal: ₹${order.total_rupees} | ETA: ${order.eta_minutes} min\nAddress: ${order.delivery_address}`,
        hi: `ऑर्डर हो गया! ${order.id} — स्थिति: ${order.status}\nकुल: ₹${order.total_rupees} | ETA: ${order.eta_minutes} मिनट\nपता: ${order.delivery_address}`,
      }),
    );
  }

  // --- 2b. Explicit Rejection of Pending Order Preview ---
  if (ctx.lastPendingPreview && isOrderRejectionMessage(trimmed)) {
    const pid = ctx.lastPendingPreview.confirmation_id;
    return finish(
      t(lang, {
        en: `Okay, I did NOT place the order for preview ${pid}. Your cart is unchanged and no order was created.`,
        hinglish: `Theek hai, maine preview ${pid} ka order place NAHI kiya. Aapka cart waisa hi hai aur koi order nahi bana.`,
        hi: `ठीक है, मैंने प्रीव्यू ${pid} का ऑर्डर प्लेस नहीं किया है। आपका कार्ट सुरक्षित है और कोई ऑर्डर नहीं बनाया गया।`,
      }),
    );
  }

  // --- 3. Cancel Order ---
  if (isCancelIntent(trimmed)) {
    const explicitOrderId = extractOrderId(trimmed);
    const userOrders = await listOrders(userId);
    const targetOrderId =
      explicitOrderId ??
      (ctx.lastOrderId &&
      userOrders.some((o) => o.id === ctx.lastOrderId && isOrderCancellable(o.status))
        ? ctx.lastOrderId
        : userOrders.find((o) => isOrderCancellable(o.status))?.id ?? null);

    if (!targetOrderId) {
      return finish(
        t(lang, {
          en: "I couldn't find an eligible active order (PLACED, ACCEPTED, or PREPARING) to cancel.",
          hinglish: "Cancel karne ke liye koi eligible active order (PLACED, ACCEPTED, ya PREPARING) nahi mila.",
          hi: "रद्द करने के लिए कोई योग्य सक्रिय ऑर्डर (PLACED, ACCEPTED, या PREPARING) नहीं मिला।",
        }),
      );
    }

    const res = await invokeTool(
      "cancel_order",
      { orderId: targetOrderId, reason: "Cancelled by user via Genie Chat" },
      "mcp_streamable_http",
    );
    if (res.isError) {
      const errMsg =
        typeof res.data === "object" && res.data && "error" in res.data
          ? String((res.data as { error: unknown }).error)
          : "Order could not be cancelled.";
      return finish(
        t(lang, {
          en: `Could not cancel ${targetOrderId}: ${errMsg}`,
          hinglish: `${targetOrderId} cancel nahi ho saka: ${errMsg}`,
          hi: `${targetOrderId} रद्द नहीं किया जा सका: ${errMsg}`,
        }),
      );
    }
    const order = res.data as OrderRecord;
    return finish(
      t(lang, {
        en: `Order ${order.id} has been cancelled (status: ${order.status}).`,
        hinglish: `Order ${order.id} cancel kar diya gaya hai (status: ${order.status}).`,
        hi: `ऑर्डर ${order.id} रद्द कर दिया गया है (स्थिति: ${order.status})।`,
      }),
    );
  }

  // --- 4. Track Order ---
  if (isTrackIntent(trimmed)) {
    const explicitOrderId = extractOrderId(trimmed);
    const userOrders = await listOrders(userId);
    const targetOrderId = explicitOrderId ?? ctx.lastOrderId ?? userOrders[0]?.id ?? null;

    if (!targetOrderId) {
      return finish(
        t(lang, {
          en: "You don't have any orders yet. Search a restaurant or ask for recommendations to place your first order!",
          hinglish: "Aapka abhi tak koi order nahi hai. Restaurants search karein ya recommendations maangein!",
          hi: "आपका अभी तक कोई ऑर्डर नहीं है। रेस्टोरेंट खोजें या सुझाव माँगें!",
        }),
      );
    }

    const res = await invokeTool(
      "track_order",
      { orderId: targetOrderId },
      "mcp_streamable_http",
    );
    if (res.isError) {
      const errMsg =
        typeof res.data === "object" && res.data && "error" in res.data
          ? String((res.data as { error: unknown }).error)
          : "Order not found.";
      return finish(
        t(lang, {
          en: `Could not track ${targetOrderId}: ${errMsg}`,
          hinglish: `${targetOrderId} track nahi ho saka: ${errMsg}`,
          hi: `${targetOrderId} ट्रैक नहीं हो सका: ${errMsg}`,
        }),
      );
    }
    const order = res.data as OrderRecord;
    const cancelText = order.can_cancel
      ? t(lang, {
          en: "Eligible to cancel.",
          hinglish: "Cancel kiya ja sakta hai.",
          hi: "रद्द किया जा सकता है।",
        })
      : t(lang, {
          en: "No longer eligible to cancel.",
          hinglish: "Ab cancel nahi ho sakta.",
          hi: "अब रद्द नहीं किया जा सकता।",
        });
    const extraList =
      !explicitOrderId && userOrders.length > 1
        ? `\nOther recent order(s): ${userOrders
            .slice(1, 4)
            .map((o) => `${o.id} (${o.status}, ₹${o.total_rupees})`)
            .join(", ")}`
        : "";
    return finish(
      t(lang, {
        en: `Order ${order.id} — Status: ${order.status}\nTotal: ₹${order.total_rupees} | ETA: ${order.eta_minutes} min | ${cancelText}\nAddress: ${order.delivery_address}${extraList}`,
        hinglish: `Order ${order.id} — Status: ${order.status}\nTotal: ₹${order.total_rupees} | ETA: ${order.eta_minutes} min | ${cancelText}\nAddress: ${order.delivery_address}${extraList}`,
        hi: `ऑर्डर ${order.id} — स्थिति: ${order.status}\nकुल: ₹${order.total_rupees} | ETA: ${order.eta_minutes} मिनट | ${cancelText}\nपता: ${order.delivery_address}${extraList}`,
      }),
    );
  }

  // --- 5. Memory & Preferences (Read / Save Taste Notes) ---
  if (isRememberPreferenceIntent(trimmed)) {
    const spice = extractSpicePreference(trimmed);
    const budget = parseHinglishBudget(trimmed);
    const cuisine = extractCuisine(trimmed);
    const cleanNote = trimmed
      .replace(/^(?:please\s+)?(?:remember(?:\s+that)?|save\s+(?:my\s+)?preference|note\s+that|yaad\s+rakh(?:na|o)?|याद\s+रखना)\s*[:,-]?\s*/i, "")
      .trim()
      .slice(0, 220);

    const payload: Record<string, unknown> = {
      user_notes: cleanNote || trimmed.slice(0, 220),
    };
    if (spice) payload.spice_preference = spice;
    if (budget !== null) payload.preferred_budget_override = budget;
    if (cuisine) payload.preferred_cuisine_override = cuisine;

    const res = await invokeTool("update_preferences", payload, "backend_service");
    if (res.isError) {
      return finish(
        t(lang, {
          en: "Could not save those preferences right now.",
          hinglish: "Abhi preferences save nahi ho sakein.",
          hi: "अभी पसंद सेव नहीं हो सकी।",
        }),
      );
    }
    const details = [
      spice ? `spice: ${spice}` : null,
      budget !== null ? `budget: ₹${budget}` : null,
      cuisine ? `cuisine: ${cuisine}` : null,
      `note: "${cleanNote || trimmed}"`,
    ]
      .filter(Boolean)
      .join(", ");
    return finish(
      t(lang, {
        en: `Saved to your preference memory (${details}). Your hard dietary and allergen safety settings remain strictly unchanged.`,
        hinglish: `Aapki preference memory mein save kar liya (${details}). Dietary aur allergen safety rules bilkul safe aur unchanged hain.`,
        hi: `आपकी पसंद सेव कर ली गई (${details})। आपके आहार और एलर्जी सुरक्षा नियम वैसे ही सुरक्षित हैं।`,
      }),
    );
  }

  if (isViewPreferencesIntent(trimmed)) {
    const res = await invokeTool("get_preferences", {}, "backend_service");
    if (res.isError) {
      return finish("Could not load your saved preferences.");
    }
    const obj = res.data as {
      profile?: { diet?: string | null; allergens?: string[]; city?: string | null; budget?: number | null };
      memory?: PreferenceMemory;
    };
    const mem = obj.memory;
    const lines = [
      `Diet: ${profile?.diet_preference ?? "not set"} | Excluded allergens: ${profile?.allergens.join(", ") || "none"}`,
      `City: ${profile?.preferred_city ?? "Bengaluru"} | Budget cap: ${profile?.budget_rupees != null ? `₹${profile.budget_rupees}` : "not set"}`,
      mem?.spice_preference ? `Spice preference: ${mem.spice_preference}` : null,
      mem?.user_notes ? `Saved notes: ${mem.user_notes}` : null,
      mem && mem.favorite_cuisines.length > 0
        ? `Top cuisines: ${mem.favorite_cuisines.slice(0, 3).map((c) => c.cuisine).join(", ")}`
        : null,
      mem && mem.usual_order_items.length > 0
        ? `Usual items: ${mem.usual_order_items.map((i) => `${i.quantity}× ${i.dish_name} (${i.dish_id})`).join(", ")}`
        : null,
    ].filter(Boolean);
    return finish(
      t(lang, {
        en: `Here are your saved preferences & memory (${mem?.order_count ?? 0} past orders):\n${lines.join("\n")}`,
        hinglish: `Aapke saved preferences aur memory (${mem?.order_count ?? 0} past orders):\n${lines.join("\n")}`,
        hi: `आपकी सहेजी गई पसंद और मेमोरी (${mem?.order_count ?? 0} पिछले ऑर्डर):\n${lines.join("\n")}`,
      }),
    );
  }

  // --- 6. "Order my usual" ---
  if (signals.action === "usual") {
    const prefRes = await invokeTool("get_preferences", {}, "backend_service");
    const mem = (prefRes.data as { memory?: PreferenceMemory } | null)?.memory;
    const usualItems = mem?.usual_order_items ?? [];
    if (usualItems.length === 0) {
      const recRes = await invokeTool(
        "get_recommendations",
        {
          city: constraints.city,
          diet: constraints.diet,
          allergens: constraints.allergens,
          budgetRupees: constraints.budget,
          minSpice: constraints.minSpice,
          maxSpice: constraints.maxSpice,
          limit: 4,
        },
        "backend_service",
      );
      const picks =
        (recRes.data as ContextualRecommendationsResponse | null)?.recommendations ?? [];
      const pickLines = picks
        .map(
          (p) =>
            `• ${p.dish.name} (${p.dish.id}) from ${p.restaurant.name} (${p.restaurant.id}) — ₹${p.dish.price}`,
        )
        .join("\n");
      return finish(
        t(lang, {
          en: `You don't have a past usual order yet. Here are safe recommendations instead:\n${pickLines || "No matching picks found."}`,
          hinglish: `Abhi koi purana usual order history mein nahi hai. Yeh safe options try karein:\n${pickLines || "Koi match nahi mila."}`,
          hi: `अभी आपका कोई पिछला यूज़ुअल ऑर्डर नहीं है। ये सुरक्षित सुझाव देखें:\n${pickLines || "कोई विकल्प नहीं मिला।"}`,
        }),
      );
    }

    const addedLines: string[] = [];
    const blockedLines: string[] = [];
    for (const item of usualItems.slice(0, 4)) {
      const addRes = await invokeTool(
        "add_to_cart",
        { dishId: item.dish_id, quantity: item.quantity, ...safetyToolArgs },
        "mcp_streamable_http",
      );
      if (addRes.isError) {
        const err =
          typeof addRes.data === "object" && addRes.data && "error" in addRes.data
            ? String((addRes.data as { error: unknown }).error)
            : "blocked";
        blockedLines.push(`${item.dish_name} (${item.dish_id}): ${err}`);
      } else {
        addedLines.push(`${item.quantity}× ${item.dish_name} (${item.dish_id})`);
      }
    }

    if (addedLines.length === 0) {
      return finish(
        `Could not add your usual items because of current safety/availability rules:\n• ${blockedLines.join("\n• ")}`,
      );
    }
    const prevArgs: Record<string, unknown> = { ...safetyToolArgs };
    if (constraints.budget !== null) prevArgs.maxTotalRupees = constraints.budget;
    const prevRes = await invokeTool("preview_order", prevArgs, "mcp_streamable_http");
    if (prevRes.isError) {
      const err =
        typeof prevRes.data === "object" && prevRes.data && "error" in prevRes.data
          ? String((prevRes.data as { error: unknown }).error)
          : "preview failed";
      return finish(
        `Added ${addedLines.join(", ")}, but preview failed: ${err}`,
      );
    }
    const blockedNote =
      blockedLines.length > 0 ? `\nSkipped unsafe/closed item(s): ${blockedLines.join("; ")}` : "";
    return finish(
      `Added your usual (${addedLines.join(", ")}).${blockedNote}\n\n${formatPreviewSummary(
        prevRes.data as OrderPreview,
        lang,
      )}`,
    );
  }

  // --- 7. View Cart ---
  if (
    isViewCartIntent(trimmed) &&
    !isAddIntent(trimmed, signals) &&
    !isRemoveIntent(trimmed, signals) &&
    !isClearCartIntent(trimmed) &&
    !isUpdateQtyIntent(trimmed)
  ) {
    const res = await invokeTool("view_cart", safetyToolArgs, "mcp_streamable_http");
    if (res.isError) return finish("Could not load your cart right now.");
    const cart = res.data as CartState;
    if (cart.items.length === 0) {
      return finish(
        t(lang, {
          en: "Your cart is currently empty. Search for a restaurant or say 'Suggest veg food under ₹300'.",
          hinglish: "Aapka cart khali hai. Restaurant search karein ya bolein '300 rupees ke andar veg food suggest karo'.",
          hi: "आपका कार्ट अभी खाली है। रेस्टोरेंट खोजें या लिखें 'मुझे तीखा वेज खाना ₹350 के अंदर बताओ।'।",
        }),
      );
    }
    const itemsText = cart.items
      .map((i) => `• ${i.quantity}× ${i.dish_name} (${i.dish_id}) — ₹${i.line_total}`)
      .join("\n");
    const budgetText = cart.budget_exceeded
      ? `\n⚠ ${cart.budget_warning ?? "Cart total exceeds your budget cap."}`
      : "";
    const etaText = cart.eta ? ` | ETA: ${cart.eta.total_minutes} min` : "";
    return finish(
      t(lang, {
        en: `Your cart (${cart.item_count} item(s)):\n${itemsText}\nSubtotal: ₹${cart.subtotal_rupees} | Delivery: ₹${cart.delivery_fee_rupees} | Taxes (5%): ₹${cart.taxes_rupees}\nGrand Total: ₹${cart.total_rupees}${etaText}${budgetText}\nSay "preview order" when you're ready to review and confirm.`,
        hinglish: `Aapka cart (${cart.item_count} item(s)):\n${itemsText}\nSubtotal: ₹${cart.subtotal_rupees} | Delivery: ₹${cart.delivery_fee_rupees} | Taxes (5%): ₹${cart.taxes_rupees}\nTotal: ₹${cart.total_rupees}${etaText}${budgetText}\nReady hon toh bolein "order preview dikhao".`,
        hi: `आपका कार्ट (${cart.item_count} आइटम):\n${itemsText}\nसबटोटल: ₹${cart.subtotal_rupees} | डिलीवरी: ₹${cart.delivery_fee_rupees} | टैक्स (5%): ₹${cart.taxes_rupees}\nकुल: ₹${cart.total_rupees}${etaText}${budgetText}\nसमीक्षा के लिए "ऑर्डर प्रीव्यू" लिखें।`,
      }),
    );
  }

  // --- 8. Clear Cart ---
  if (isClearCartIntent(trimmed)) {
    const viewRes = await invokeTool("view_cart", {}, "mcp_streamable_http");
    const cart = viewRes.data as CartState;
    if (!cart?.items?.length) {
      return finish(
        t(lang, {
          en: "Your cart is already empty.",
          hinglish: "Aapka cart pehle se khali hai.",
          hi: "आपका कार्ट पहले से खाली है।",
        }),
      );
    }
    for (const item of cart.items) {
      await invokeTool("remove_from_cart", { dishId: item.dish_id }, "backend_service");
    }
    return finish(
      t(lang, {
        en: `Cleared ${cart.items.length} item(s) from your cart.`,
        hinglish: `Cart se ${cart.items.length} item(s) hata diye.`,
        hi: `कार्ट से ${cart.items.length} आइटम हटा दिए गए।`,
      }),
    );
  }

  // --- 9. Remove or Update Cart Item ---
  if (isRemoveIntent(trimmed, signals) || isUpdateQtyIntent(trimmed)) {
    const viewRes = await invokeTool("view_cart", {}, "mcp_streamable_http");
    const cart = viewRes.data as CartState;
    if (!cart?.items?.length) {
      return finish(
        t(lang, {
          en: "Your cart is empty, so there is nothing to remove or update.",
          hinglish: "Aapka cart khali hai, isliye kuch remove ya update karne ke liye nahi hai.",
          hi: "आपका कार्ट खाली है, इसलिए हटाने या बदलने के लिए कोई आइटम नहीं है।",
        }),
      );
    }
    const explicitDishId = extractDishId(trimmed);
    const ord = extractOrdinalIndex(trimmed);
    const dishQuery = await extractDishQuery(trimmed, signals);
    const targetItem =
      (explicitDishId
        ? cart.items.find((i) => i.dish_id.toUpperCase() === explicitDishId)
        : undefined) ??
      (dishQuery
        ? cart.items.find((i) => i.dish_name.toLowerCase().includes(dishQuery.toLowerCase()))
        : undefined) ??
      (ord !== null ? cart.items[ord] : undefined) ??
      cart.items[0];

    if (!targetItem) {
      return finish("I couldn't find that dish in your cart.");
    }

    if (isUpdateQtyIntent(trimmed)) {
      const qtyMatch = trimmed.match(/\b(\d{1,2})\b/);
      const newQty = qtyMatch ? Number(qtyMatch[1]) : parseHinglishQuantity(trimmed);
      if (newQty === null || newQty < 0 || newQty > 50) {
        return finish("Please specify a valid quantity between 0 and 50.");
      }
      const updRes = await invokeTool(
        "update_cart_item",
        { dishId: targetItem.dish_id, quantity: newQty },
        "backend_service",
      );
      if (updRes.isError) {
        const err =
          typeof updRes.data === "object" && updRes.data && "error" in updRes.data
            ? String((updRes.data as { error: unknown }).error)
            : "Update failed.";
        return finish(`Could not update cart: ${err}`);
      }
      const updated = updRes.data as CartState;
      return finish(
        `Updated ${targetItem.dish_name} (${targetItem.dish_id}) to quantity ${newQty}. Cart total: ₹${updated.total_rupees} (${updated.item_count} item(s)).`,
      );
    }

    // Remove or decrement if user said "ek item remove karo" and qty > 1
    const removeQty = parseHinglishQuantity(trimmed);
    if (removeQty !== null && removeQty > 0 && targetItem.quantity > removeQty) {
      const updRes = await invokeTool(
        "update_cart_item",
        { dishId: targetItem.dish_id, quantity: targetItem.quantity - removeQty },
        "backend_service",
      );
      const updated = updRes.data as CartState;
      return finish(
        t(lang, {
          en: `Removed ${removeQty}× ${targetItem.dish_name} (${targetItem.dish_id}). Remaining cart: ${updated.item_count} item(s), ₹${updated.total_rupees}.`,
          hinglish: `${removeQty}× ${targetItem.dish_name} (${targetItem.dish_id}) hata diya. Baaki cart: ${updated.item_count} item(s), ₹${updated.total_rupees}.`,
          hi: `${removeQty}× ${targetItem.dish_name} (${targetItem.dish_id}) हटा दिया। शेष कार्ट: ${updated.item_count} आइटम, ₹${updated.total_rupees}।`,
        }),
      );
    }

    const remRes = await invokeTool(
      "remove_from_cart",
      { dishId: targetItem.dish_id },
      "backend_service",
    );
    const updated = remRes.data as CartState;
    return finish(
      t(lang, {
        en: `Removed ${targetItem.dish_name} (${targetItem.dish_id}) from your cart. Remaining total: ₹${updated.total_rupees} (${updated.item_count} item(s)).`,
        hinglish: `${targetItem.dish_name} (${targetItem.dish_id}) cart se hata diya. Baaki total: ₹${updated.total_rupees} (${updated.item_count} item(s)).`,
        hi: `${targetItem.dish_name} (${targetItem.dish_id}) कार्ट से हटा दिया। शेष कुल: ₹${updated.total_rupees} (${updated.item_count} आइटम)।`,
      }),
    );
  }

  // --- 10. Order Preview (when not combined with add) ---
  const wantsPreview = isPreviewIntent(trimmed);
  const wantsAdd = isAddIntent(trimmed, signals);

  if (wantsPreview && !wantsAdd) {
    const budgetCap = constraints.budget;
    const previewArgs: Record<string, unknown> = { ...safetyToolArgs };
    if (budgetCap !== null) previewArgs.maxTotalRupees = budgetCap;

    const res = await invokeTool("preview_order", previewArgs, "mcp_streamable_http");
    if (res.isError) {
      const errMsg =
        typeof res.data === "object" && res.data && "error" in res.data
          ? String((res.data as { error: unknown }).error)
          : "Preview failed.";
      return finish(
        t(lang, {
          en: `Could not create order preview: ${errMsg}`,
          hinglish: `Order preview nahi ban saka: ${errMsg}`,
          hi: `ऑर्डर प्रीव्यू नहीं बन सका: ${errMsg}`,
        }),
      );
    }
    return finish(formatPreviewSummary(res.data as OrderPreview, lang));
  }

  const parsedRestRef = extractRestaurantReference(trimmed);

  // --- 11. Add Dish to Cart / Complete Dish Ordering Workflow ---
  if (wantsAdd) {
    const quantity = Math.max(1, Math.min(50, parseHinglishQuantity(trimmed) ?? 1));
    const explicitDishId = extractDishId(trimmed);
    const ord = extractOrdinalIndex(trimmed);
    const city = constraints.city;
    const effectiveDiet = constraints.diet;
    const effectiveAllergens = constraints.allergens;
    const dishSourceText = parsedRestRef.strippedText || trimmed;
    const dishSignals =
      parsedRestRef.nameQuery || parsedRestRef.explicitId
        ? parseHinglishIntent(dishSourceText)
        : signals;
    const catalogMatch = await matchCatalogDishes(dishSourceText, dishSignals);

    // 11a. Generic meal ordering ("order dinner", "mere liye dinner order kar do", "मेरे कार्ट में खाना जोड़ो")
    if (isGenericMealRequest(catalogMatch, explicitDishId, ord)) {
      const recArgs: Record<string, unknown> = {
        city,
        diet: effectiveDiet,
        allergens: effectiveAllergens,
        minSpice: constraints.minSpice,
        maxSpice: constraints.maxSpice,
        limit: 5,
      };
      if (constraints.budget !== null) recArgs.budgetRupees = constraints.budget;
      const recRes = await invokeTool("get_recommendations", recArgs, "backend_service");
      if (recRes.isError) {
        return finish("Could not fetch safe meal recommendations right now.");
      }
      const payload = recRes.data as ContextualRecommendationsResponse;
      if (!payload.recommendations.length) {
        return finish(
          t(lang, {
            en: `No safe meal options matched your active filters (${formatActiveFiltersSummary(constraints)}). Try increasing the budget or relaxing a filter.`,
            hinglish: `Active filters (${formatActiveFiltersSummary(constraints)}) ke saath koi safe meal option nahi mila.`,
            hi: `आपकी सक्रिय शर्तों (${formatActiveFiltersSummary(constraints)}) के अनुसार कोई भोजन विकल्प नहीं मिला।`,
          }),
        );
      }
      const lines = payload.recommendations
        .map(
          (r) =>
            `• ${r.dish.name} (${r.dish.id}) from ${r.restaurant.name} (${r.restaurant.id}) — ₹${r.dish.price} · ${formatDietLabel(r.dish)} · spice ${r.dish.spice_level}/5 (est. total ₹${r.estimated_total_rupees}, ${r.eta_minutes}m ETA)`,
        )
        .join("\n");
      return finish(
        t(lang, {
          en: `Here are safe ${payload.meal_period.replace("_", " ")} options in ${payload.city}:\n${lines}\nReply "add DXXXX" (or "order the first one") to add one to your cart.`,
          hinglish: `${payload.city} mein yeh safe options order kar sakte hain:\n${lines}\nCart mein add karne ke liye bolein "add DXXXX" ya "pahla add karo".`,
          hi: `${payload.city} में आप ये सुरक्षित विकल्प ऑर्डर कर सकते हैं:\n${lines}\nकार्ट में जोड़ने के लिए "add DXXXX" या "पहला जोड़ो" लिखें।`,
        }),
      );
    }

    // 11a-bis. Resolve explicit restaurant ID or named restaurant ("from Different Express 76" vs "from Tiffin Express 76")
    let targetRestId: string | null =
      parsedRestRef.explicitId ??
      (parsedRestRef.usedContextRef && ctx.lastRestaurantIds[0] ? ctx.lastRestaurantIds[0] : null);

    if (!targetRestId && parsedRestRef.nameQuery) {
      const resolvedRest = await resolveNamedRestaurant(
        parsedRestRef.nameQuery,
        city,
        constraints.cityLocked,
        invokeTool,
      );
      if (resolvedRest.exactMatch) {
        targetRestId = resolvedRest.exactMatch.id;
      } else {
        // Restaurant name did NOT exist verbatim -> NEVER auto-add! Verify live menus of close matches first.
        const dishNeedle = catalogMatch.requestedPhrase ?? dishSignals.requestedDish ?? "";
        const candidateMatches: Array<{ rest: Restaurant; dishes: Dish[] }> = [];
        for (const closeRest of resolvedRest.closeMatches) {
          const menuArgs: Record<string, unknown> = {
            restaurantId: closeRest.id,
            diet: effectiveDiet,
            excludeAllergens: effectiveAllergens,
            safeOnly: true,
          };
          if (dishNeedle) menuArgs.dishQuery = dishNeedle;
          if (constraints.budget !== null) menuArgs.maxPrice = constraints.budget;
          if (constraints.minSpice !== undefined) menuArgs.minSpice = constraints.minSpice;
          if (constraints.maxSpice !== undefined) menuArgs.maxSpice = constraints.maxSpice;

          const menuRes = await invokeTool("get_menu", menuArgs, "mcp_streamable_http");
          if (!menuRes.isError && menuRes.data) {
            const payload = menuRes.data as { restaurant: Restaurant; dishes: Dish[] };
            candidateMatches.push({ rest: payload.restaurant, dishes: payload.dishes });
          }
        }

        const suggestionBlocks = candidateMatches
          .map(({ rest, dishes }) => {
            const statusText = rest.is_open ? "Open" : "CLOSED";
            if (dishes.length === 0) {
              return `• ${rest.name} (${rest.id}, ${rest.city}, ${statusText}) — no ${dishNeedle || "dishes"} matching active filters (${formatActiveFiltersSummary(constraints)})`;
            }
            const dishList = dishes
              .slice(0, 4)
              .map(
                (d) =>
                  `  - ${d.name} (${d.id}) — ₹${d.price} · ${formatDietLabel(d)} · spice ${d.spice_level}/5`,
              )
              .join("\n");
            return `• Did you mean **${rest.name} (${rest.id})** (${rest.city} · ${rest.cuisine} · ${statusText})?\n${dishList}`;
          })
          .join("\n");

        const closeNote = suggestionBlocks
          ? `\n\n${suggestionBlocks}\nReply "order ${dishNeedle || "DXXXX"} from RXXX" or "add DXXXX" to confirm.`
          : "\nTry searching restaurants by city or cuisine to pick an open restaurant.";

        return finish(
          t(lang, {
            en: `I couldn't find any restaurant named "${parsedRestRef.nameQuery}" in our catalog, so I did not add anything to your cart.${closeNote}`,
            hinglish: `Hamare catalog mein "${parsedRestRef.nameQuery}" naam ka koi restaurant nahi mila, isliye maine cart mein kuch add nahi kiya.${closeNote}`,
            hi: `हमारे कैटलॉग में "${parsedRestRef.nameQuery}" नाम का कोई रेस्टोरेंट नहीं मिला, इसलिए मैंने कार्ट में कुछ नहीं जोड़ा।${closeNote}`,
          }),
        );
      }
    }

    let resolvedDishId: string | null = explicitDishId;
    let resolvedNote = "";
    let alternateOptions: Array<{ dish: Dish; restaurant: Restaurant }> = [];

    if (!resolvedDishId && ord !== null && ctx.lastDishIds[ord] && !catalogMatch.requestedPhrase) {
      resolvedDishId = ctx.lastDishIds[ord];
    }

    if (!resolvedDishId && catalogMatch.requestedPhrase) {
      const hasCatalogHit =
        catalogMatch.exactMatches.length > 0 || catalogMatch.fuzzyMatches.length > 0;

      // 11b. Dish NOT in catalog (e.g. "chicken fried", "chicken fried rice") -> NEVER substitute/auto-add; offer safe relevant alternatives via /mcp
      if (!hasCatalogHit) {
        const { alternatives, categoryLabel } = await findRelevantSafeAlternatives(
          catalogMatch.requestedPhrase,
          catalogMatch.similarMatches,
          constraints,
          invokeTool,
        );
        const reqLabel = catalogMatch.requestedPhrase;
        const filterSummary = formatActiveFiltersSummary(constraints);
        if (alternatives.length > 0) {
          const lines = alternatives
            .map(
              (s) =>
                `• ${s.dish.name} (${s.dish.id}) from ${s.restaurant.name} (${s.restaurant.id}, ${s.restaurant.city}) — ₹${s.dish.price} · ${formatDietLabel(s.dish)} · spice ${s.dish.spice_level}/5`,
            )
            .join("\n");
          return finish(
            t(lang, {
              en: `"${reqLabel}" is not available in our restaurant catalog, so I did not add anything to your cart.\n\nSafe similar alternatives (${categoryLabel}, not an exact match — active filters: ${filterSummary}):\n${lines}\nReply "add DXXXX" if you'd like one of these instead.`,
              hinglish: `"${reqLabel}" hamare catalog mein available nahi hai, isliye maine cart mein kuch add nahi kiya.\n\nYeh safe similar dishes (${categoryLabel}) available hain (${filterSummary}):\n${lines}\nAdd karne ke liye bolein "add DXXXX".`,
              hi: `"${reqLabel}" हमारे कैटलॉग में उपलब्ध नहीं है, इसलिए मैंने कार्ट में कुछ नहीं जोड़ा।\n\nये मिलती-जुलती सुरक्षित डिशें (${categoryLabel}) उपलब्ध हैं:\n${lines}\nजोड़ने के लिए "add DXXXX" लिखें।`,
            }),
          );
        }

        return finish(
          t(lang, {
            en: `"${reqLabel}" is not available in our restaurant catalog and no safe ${categoryLabel} matched your active filters (${filterSummary}), so nothing was added to your cart.`,
            hinglish: `"${reqLabel}" aapke active filters (${filterSummary}) ke saath available nahi hai, isliye kuch add nahi kiya.`,
            hi: `"${reqLabel}" आपकी सक्रिय शर्तों (${filterSummary}) के अनुसार उपलब्ध नहीं है, इसलिए कार्ट में कुछ नहीं जोड़ा गया।`,
          }),
        );
      }

      // 11c. Real catalog dish match -> check live /mcp restaurant menus respecting ALL active filters
      const isFuzzy = catalogMatch.exactMatches.length === 0 && catalogMatch.fuzzyMatches.length > 0;
      const searchTerm = isFuzzy
        ? catalogMatch.fuzzyMatches[0]
        : catalogMatch.requestedPhrase;
      if (isFuzzy) {
        resolvedNote = t(lang, {
          en: ` (matched "${catalogMatch.requestedPhrase}" to "${searchTerm}")`,
          hinglish: ` ("${catalogMatch.requestedPhrase}" ko "${searchTerm}" se match kiya)`,
          hi: ` ("${catalogMatch.requestedPhrase}" को "${searchTerm}" से मिलाया गया)`,
        });
      }

      const matchingOptions: Array<{ dish: Dish; restaurant: Restaurant }> = [];
      let closedRestaurantHit: Restaurant | null = null;

      if (targetRestId) {
        const menuArgs: Record<string, unknown> = {
          restaurantId: targetRestId,
          dishQuery: searchTerm,
          diet: effectiveDiet,
          excludeAllergens: effectiveAllergens,
          safeOnly: true,
        };
        if (constraints.budget !== null) menuArgs.maxPrice = constraints.budget;
        if (constraints.minSpice !== undefined) menuArgs.minSpice = constraints.minSpice;
        if (constraints.maxSpice !== undefined) menuArgs.maxSpice = constraints.maxSpice;

        const menuRes = await invokeTool("get_menu", menuArgs, "mcp_streamable_http");
        if (!menuRes.isError && menuRes.data) {
          const payload = menuRes.data as { restaurant: Restaurant; dishes: Dish[] };
          if (!payload.restaurant.is_open) {
            closedRestaurantHit = payload.restaurant;
          } else {
            for (const d of payload.dishes) {
              matchingOptions.push({ dish: d, restaurant: payload.restaurant });
            }
          }
        }
      } else {
        const searchRes = await invokeTool(
          "search_restaurants",
          { q: searchTerm, city, openOnly: true, limit: 50 },
          "mcp_streamable_http",
        );
        let candidates =
          ((searchRes.data as { restaurants?: Restaurant[] } | null)?.restaurants) ?? [];

        // Broaden across cities ONLY when no city was explicitly specified or locked in conversation context
        if (candidates.length === 0 && !constraints.cityLocked) {
          const widerRes = await invokeTool(
            "search_restaurants",
            { q: searchTerm, openOnly: true, limit: 50 },
            "mcp_streamable_http",
          );
          candidates =
            ((widerRes.data as { restaurants?: Restaurant[] } | null)?.restaurants) ?? [];
        }

        const menuArgs: Record<string, unknown> = {
          dishQuery: searchTerm,
          diet: effectiveDiet,
          excludeAllergens: effectiveAllergens,
          safeOnly: true,
        };
        if (constraints.budget !== null) menuArgs.maxPrice = constraints.budget;
        if (constraints.minSpice !== undefined) menuArgs.minSpice = constraints.minSpice;
        if (constraints.maxSpice !== undefined) menuArgs.maxSpice = constraints.maxSpice;

        const checkedMenus = await batchGetMenus(candidates, menuArgs, invokeTool);
        for (const entry of checkedMenus) {
          if (!entry.restaurant.is_open) continue;
          if (entry.dishes.length > 0) {
            matchingOptions.push({ dish: entry.dishes[0], restaurant: entry.restaurant });
          }
        }
      }

      if (matchingOptions.length > 0) {
        resolvedDishId = matchingOptions[0].dish.id;
        alternateOptions = matchingOptions.slice(1, 3);
      } else {
        const filterSummary = formatActiveFiltersSummary(constraints);
        if (closedRestaurantHit) {
          return finish(
            `I couldn't add "${searchTerm}" because ${closedRestaurantHit.name} (${closedRestaurantHit.id}) is currently CLOSED. Active filters: ${filterSummary}.`,
          );
        }

        const { alternatives, categoryLabel } = await findRelevantSafeAlternatives(
          searchTerm,
          catalogMatch.similarMatches,
          constraints,
          invokeTool,
        );
        const altLines = alternatives
          .map(
            (p) =>
              `• ${p.dish.name} (${p.dish.id}) from ${p.restaurant.name} (${p.restaurant.id}, ${p.restaurant.city}) — ₹${p.dish.price} · ${formatDietLabel(p.dish)} · spice ${p.dish.spice_level}/5`,
          )
          .join("\n");
        const altSection = altLines
          ? `\n\nSafe similar alternatives (${categoryLabel}, not an exact match for "${searchTerm}"):\n${altLines}\nReply "add DXXXX" if you want one of these instead.`
          : `\n\nNo safe ${categoryLabel} matched all active filters (${filterSummary}) in ${city}.`;

        return finish(
          t(lang, {
            en: `I couldn't add "${searchTerm}" because no open restaurant ${targetRestId ? `at ${targetRestId} ` : `in ${city} `}currently serves a match under your active filters (${filterSummary}).${altSection}`,
            hinglish: `"${searchTerm}" add nahi ho saka kyunki ${targetRestId ?? city} mein active filters (${filterSummary}) ke saath koi open match nahi mila.${altSection}`,
            hi: `"${searchTerm}" नहीं जोड़ा जा सका क्योंकि सक्रिय शर्तों (${filterSummary}) के अनुसार कोई खुला विकल्प नहीं मिला।${altSection}`,
          }),
        );
      }
    }

    if (!resolvedDishId && ctx.lastDishIds[0]) {
      resolvedDishId = ctx.lastDishIds[0];
    }

    if (!resolvedDishId) {
      return finish(
        t(lang, {
          en: "Tell me which dish or dish ID (e.g. 'order lemon rice', 'add 2 paneer biryani', or 'add D0001') you'd like to add to your cart.",
          hinglish: "Batayein kaunsi dish ya dish ID add karni hai (jaise 'lemon rice order karo', '2 plate paneer biryani chahiye', ya 'add D0001').",
          hi: "कृपया बताएँ कि आप कौन सी डिश या डिश ID जोड़ना चाहते हैं (जैसे 'लेमन राइस ऑर्डर करना है' या 'add D0001')।",
        }),
      );
    }

    const addRes = await invokeTool(
      "add_to_cart",
      { dishId: resolvedDishId, quantity, ...safetyToolArgs },
      "mcp_streamable_http",
    );
    if (addRes.isError) {
      const errMsg =
        typeof addRes.data === "object" && addRes.data && "error" in addRes.data
          ? String((addRes.data as { error: unknown }).error)
          : "Dish could not be added.";
      return finish(
        t(lang, {
          en: `Blocked: ${errMsg} (Safety rules cannot be overridden.)`,
          hinglish: `Add nahi hua: ${errMsg} (Safety rules override nahi kiye ja sakte.)`,
          hi: `जोड़ा नहीं गया: ${errMsg} (सुरक्षा नियम ओवरराइड नहीं किए जा सकते।)`,
        }),
      );
    }

    // Verify live cart state immediately via /mcp view_cart
    const viewRes = await invokeTool("view_cart", safetyToolArgs, "mcp_streamable_http");
    const addPayload = addRes.data as { added_dish?: string; cart?: CartState };
    const dishLabel = addPayload.added_dish ?? resolvedDishId;
    const cart = (!viewRes.isError ? (viewRes.data as CartState) : addPayload.cart) ?? addPayload.cart;

    const otherNote =
      alternateOptions.length > 0
        ? `\nAlso available at: ${alternateOptions
            .map(
              (o) =>
                `${o.restaurant.name} (${o.restaurant.id}, ${o.restaurant.city}) — ${o.dish.name} (${o.dish.id}, ₹${o.dish.price})`,
            )
            .join("; ")}`
        : "";

    if (wantsPreview) {
      const budgetCap = constraints.budget;
      const prevArgs: Record<string, unknown> = { ...safetyToolArgs };
      if (budgetCap !== null) prevArgs.maxTotalRupees = budgetCap;
      const prevRes = await invokeTool("preview_order", prevArgs, "mcp_streamable_http");
      if (!prevRes.isError) {
        return finish(
          `${t(lang, {
            en: `Added ${quantity}× ${dishLabel} (${resolvedDishId}) to your cart${resolvedNote}.`,
            hinglish: `${quantity}× ${dishLabel} (${resolvedDishId}) cart mein add kar diya${resolvedNote}.`,
            hi: `${quantity}× ${dishLabel} (${resolvedDishId}) कार्ट में जोड़ दिया गया${resolvedNote}।`,
          })}${otherNote}\n\n${formatPreviewSummary(prevRes.data as OrderPreview, lang)}`,
        );
      }
      const errMsg =
        typeof prevRes.data === "object" && prevRes.data && "error" in prevRes.data
          ? String((prevRes.data as { error: unknown }).error)
          : "Preview failed.";
      return finish(
        `Added ${quantity}× ${dishLabel} (${resolvedDishId})${resolvedNote}, but preview returned: ${errMsg}`,
      );
    }

    const etaText = cart?.eta ? ` | ETA: ${cart.eta.total_minutes} min` : "";
    const budgetText = cart?.budget_exceeded
      ? `\n⚠ ${cart.budget_warning ?? "Cart total exceeds your budget cap."}`
      : "";
    return finish(
      t(lang, {
        en: `Added ${quantity}× ${dishLabel} (${resolvedDishId}) to your cart${resolvedNote}.\nCart (${cart?.item_count ?? quantity} item(s)): Subtotal ₹${cart?.subtotal_rupees ?? 0} | Delivery ₹${cart?.delivery_fee_rupees ?? 0} | Taxes ₹${cart?.taxes_rupees ?? 0} | Grand Total ₹${cart?.total_rupees ?? 0}${etaText}${budgetText}${otherNote}\nSay "preview order" to review and confirm.`,
        hinglish: `${quantity}× ${dishLabel} (${resolvedDishId}) cart mein add kar diya${resolvedNote}.\nCart (${cart?.item_count ?? quantity} item(s)): Subtotal ₹${cart?.subtotal_rupees ?? 0} | Delivery ₹${cart?.delivery_fee_rupees ?? 0} | Taxes ₹${cart?.taxes_rupees ?? 0} | Total ₹${cart?.total_rupees ?? 0}${etaText}${budgetText}${otherNote}\nReview aur confirm karne ke liye bolein "order preview dikhao".`,
        hi: `${quantity}× ${dishLabel} (${resolvedDishId}) कार्ट में जोड़ दिया गया${resolvedNote}।\nकार्ट (${cart?.item_count ?? quantity} आइटम): सबटोटल ₹${cart?.subtotal_rupees ?? 0} | डिलीवरी ₹${cart?.delivery_fee_rupees ?? 0} | टैक्स ₹${cart?.taxes_rupees ?? 0} | कुल ₹${cart?.total_rupees ?? 0}${etaText}${budgetText}${otherNote}\nसमीक्षा और पुष्टि के लिए "ऑर्डर प्रीव्यू" लिखें।`,
      }),
    );
  }

  // --- 12. Browse Menu ---
  if (isMenuIntent(trimmed) || parsedRestRef.explicitId) {
    const ord = extractOrdinalIndex(trimmed);
    let restId: string | null =
      parsedRestRef.explicitId ??
      (ord !== null && ctx.lastRestaurantIds[ord] ? ctx.lastRestaurantIds[ord] : null);

    if (!restId && parsedRestRef.nameQuery) {
      const resolvedRest = await resolveNamedRestaurant(
        parsedRestRef.nameQuery,
        constraints.city,
        constraints.cityLocked,
        invokeTool,
      );
      if (resolvedRest.exactMatch) {
        restId = resolvedRest.exactMatch.id;
      } else if (resolvedRest.closeMatches.length > 0) {
        const suggestions = resolvedRest.closeMatches
          .map((r) => `• ${r.name} (${r.id}, ${r.city} · ${r.is_open ? "Open" : "CLOSED"})`)
          .join("\n");
        return finish(
          `I couldn't find any restaurant named "${parsedRestRef.nameQuery}". Did you mean one of these?\n${suggestions}\nSay "show menu of RXXX" to browse its menu.`,
        );
      }
    }

    if (!restId) {
      restId = ctx.lastRestaurantIds[0] ?? null;
    }

    if (!restId) {
      return finish(
        t(lang, {
          en: "Tell me which restaurant ID or name (e.g. 'menu of R001') or search restaurants first so I can open its menu.",
          hinglish: "Restaurant ID ya naam batayein (jaise 'R001 ka menu dikhao') ya pehle restaurant search karein.",
          hi: "कृपया रेस्टोरेंट ID या नाम बताएँ (जैसे 'R001 मेन्यू') या पहले रेस्टोरेंट खोजें।",
        }),
      );
    }

    const menuArgs: Record<string, unknown> = {
      restaurantId: restId,
      diet: constraints.diet,
      excludeAllergens: constraints.allergens,
      safeOnly: true,
    };
    if (constraints.budget !== null) menuArgs.maxPrice = constraints.budget;
    if (constraints.minSpice !== undefined) menuArgs.minSpice = constraints.minSpice;
    if (constraints.maxSpice !== undefined) menuArgs.maxSpice = constraints.maxSpice;

    const menuRes = await invokeTool("get_menu", menuArgs, "mcp_streamable_http");
    if (menuRes.isError) {
      return finish(`Could not load menu for ${restId}.`);
    }
    const payload = menuRes.data as { restaurant: Restaurant; dishes: Dish[] };
    const statusLabel = payload.restaurant.is_open ? "Open" : "CLOSED";
    const topDishes = payload.dishes.slice(0, 8);
    if (topDishes.length === 0) {
      return finish(
        `${payload.restaurant.name} (${payload.restaurant.id}, ${statusLabel}) has no dishes matching your active filters (${formatActiveFiltersSummary(constraints)}).`,
      );
    }
    const lines = topDishes
      .map(
        (d) =>
          `• ${d.name} (${d.id}) — ₹${d.price} · ${formatDietLabel(d)} · spice ${d.spice_level}/5 · ${d.prep_minutes}m prep`,
      )
      .join("\n");
    return finish(
      t(lang, {
        en: `${payload.restaurant.name} (${payload.restaurant.id}) — ${payload.restaurant.cuisine}, ${statusLabel} (filters: ${formatActiveFiltersSummary(constraints)}):\n${lines}\nSay "add DXXXX" or "add the first one" to add to your cart.`,
        hinglish: `${payload.restaurant.name} (${payload.restaurant.id}) — ${payload.restaurant.cuisine}, ${statusLabel}:\n${lines}\nAdd karne ke liye bolein "add DXXXX" ya "pahla add karo".`,
        hi: `${payload.restaurant.name} (${payload.restaurant.id}) — ${payload.restaurant.cuisine}, ${statusLabel}:\n${lines}\nजोड़ने के लिए "add DXXXX" या "पहला जोड़ो" लिखें।`,
      }),
    );
  }

  // --- 13. Recommendations ---
  if (isRecommendIntent(trimmed)) {
    const city = constraints.city;
    const budget = constraints.budget;
    const recArgs: Record<string, unknown> = {
      city,
      diet: constraints.diet,
      allergens: constraints.allergens,
      minSpice: constraints.minSpice,
      maxSpice: constraints.maxSpice,
      limit: 5,
    };
    if (budget !== null) recArgs.budgetRupees = budget;

    const recRes = await invokeTool("get_recommendations", recArgs, "backend_service");
    if (recRes.isError) {
      return finish("Could not fetch recommendations right now.");
    }
    const payload = recRes.data as ContextualRecommendationsResponse;
    if (payload.recommendations.length === 0) {
      return finish(
        t(lang, {
          en: `No safe dishes found matching your filters (${formatActiveFiltersSummary(constraints)}). Try increasing the budget or relaxing a filter.`,
          hinglish: `Active filters (${formatActiveFiltersSummary(constraints)}) ke hisaab se koi safe dish nahi mili. Budget thoda badha kar try karein.`,
          hi: `आपकी सक्रिय शर्तों (${formatActiveFiltersSummary(constraints)}) के अनुसार कोई डिश नहीं मिली। कृपया बजट बढ़ाकर देखें।`,
        }),
      );
    }
    const lines = payload.recommendations
      .map(
        (r) =>
          `• ${r.dish.name} (${r.dish.id}) from ${r.restaurant.name} (${r.restaurant.id}) — ₹${r.dish.price} · ${formatDietLabel(r.dish)} · spice ${r.dish.spice_level}/5 (est. total ₹${r.estimated_total_rupees}, ${r.eta_minutes}m ETA)`,
      )
      .join("\n");
    const weatherNote = payload.weather
      ? ` · ${payload.weather.temperature_c}°C ${payload.weather.condition}`
      : "";
    return finish(
      t(lang, {
        en: `Safe ${payload.meal_period.replace("_", " ")} picks in ${payload.city}${weatherNote} (${formatActiveFiltersSummary(constraints)}):\n${lines}\nReply "add DXXXX" (or "add the first one") to add to cart.`,
        hinglish: `${payload.city} ke liye safe ${payload.meal_period.replace("_", " ")} suggestions${weatherNote}:\n${lines}\nAdd karne ke liye bolein "add DXXXX" ya "pahla add karo".`,
        hi: `${payload.city} के लिए सुरक्षित सुझाव${weatherNote}:\n${lines}\nजोड़ने के लिए "add DXXXX" या "पहला जोड़ो" लिखें।`,
      }),
    );
  }

  // --- 14. Multi-Restaurant Discovery (checks menus across ALL matching restaurants) ---
  const parsedCity = extractCity(trimmed);
  const parsedCuisine = extractCuisine(trimmed) ?? signals.requestedCuisine;
  if (
    isRestaurantSearchIntent(
      trimmed,
      signals,
      Boolean(parsedCity),
      Boolean(parsedCuisine),
    )
  ) {
    const city = constraints.city;
    const openOnly = !/\bclosed\b|बंद/i.test(trimmed);
    const searchArgs: Record<string, unknown> = {
      city,
      openOnly,
      limit: 50,
    };
    if (parsedCuisine) searchArgs.cuisine = parsedCuisine;
    const dishQuery = await extractDishQuery(
      parsedRestRef.strippedText || trimmed,
      signals,
    );
    if (dishQuery && !parsedCuisine) searchArgs.q = dishQuery;

    const searchRes = await invokeTool(
      "search_restaurants",
      searchArgs,
      "mcp_streamable_http",
    );
    const payload = searchRes.data as {
      restaurants: Restaurant[];
      total_matches: number;
    };
    let restaurants = payload.restaurants ?? [];
    if (restaurants.length === 0 && parsedCuisine) {
      const retryRes = await invokeTool(
        "search_restaurants",
        { city, cuisine: parsedCuisine, limit: 20 },
        "mcp_streamable_http",
      );
      restaurants =
        ((retryRes.data as { restaurants?: Restaurant[] } | null)?.restaurants) ?? [];
    }

    if (restaurants.length === 0) {
      return finish(
        t(lang, {
          en: `No restaurants matched your search (${formatActiveFiltersSummary(constraints)}${parsedCuisine ? ` | cuisine: ${parsedCuisine}` : ""}${dishQuery ? ` | dish: ${dishQuery}` : ""}). Available cities: ${Object.keys(CITY_DEFAULT_COORDS).join(", ")}.`,
          hinglish: `${city}${parsedCuisine ? ` (${parsedCuisine})` : ""} mein koi matching restaurant nahi mila. Cities: ${Object.keys(CITY_DEFAULT_COORDS).join(", ")}.`,
          hi: `${city} में कोई मिलता-जुलता रेस्टोरेंट नहीं मिला। उपलब्ध शहर: ${Object.keys(CITY_DEFAULT_COORDS).join(", ")}।`,
        }),
      );
    }

    const needsMenuFilter = Boolean(
      constraints.diet ||
        constraints.allergens.length > 0 ||
        constraints.budget !== null ||
        constraints.minSpice !== undefined ||
        constraints.maxSpice !== undefined ||
        dishQuery,
    );

    if (needsMenuFilter) {
      const openCandidates = restaurants.filter((r) => r.is_open);
      const menuFilterArgs: Record<string, unknown> = {
        diet: constraints.diet,
        excludeAllergens: constraints.allergens,
        safeOnly: true,
      };
      if (dishQuery && !parsedCuisine) menuFilterArgs.dishQuery = dishQuery;
      if (constraints.budget !== null) menuFilterArgs.maxPrice = constraints.budget;
      if (constraints.minSpice !== undefined) menuFilterArgs.minSpice = constraints.minSpice;
      if (constraints.maxSpice !== undefined) menuFilterArgs.maxSpice = constraints.maxSpice;

      const checkedMenus = await batchGetMenus(
        openCandidates,
        menuFilterArgs,
        invokeTool,
      );
      const qualifying = checkedMenus.filter((m) => m.dishes.length > 0);

      if (qualifying.length > 0) {
        const blocks = qualifying
          .slice(0, 8)
          .map(({ restaurant: r, dishes }) => {
            const dishLines = dishes
              .slice(0, 3)
              .map(
                (d) =>
                  `  - ${d.name} (${d.id}) — ₹${d.price} · ${formatDietLabel(d)} · spice ${d.spice_level}/5`,
              )
              .join("\n");
            const moreCount =
              dishes.length > 3 ? `\n  ... +${dishes.length - 3} more matching dish(es)` : "";
            return `• ${r.name} (${r.id}) — ${r.cuisine} · ★${r.rating} · Open\n${dishLines}${moreCount}`;
          })
          .join("\n");

        const moreRestNote =
          qualifying.length > 8
            ? `\n(Showing top 8 of ${qualifying.length} matching open restaurants.)`
            : "";

        return finish(
          t(lang, {
            en: `Found ${qualifying.length} open restaurant(s) in ${city} matching your filters (${formatActiveFiltersSummary(constraints)}):\n${blocks}${moreRestNote}\nSay "add DXXXX" to order a dish, or "show menu of ${qualifying[0].restaurant.id}" for full options.`,
            hinglish: `${city} mein ${qualifying.length} open restaurant(s) aur dishes mile (${formatActiveFiltersSummary(constraints)}):\n${blocks}${moreRestNote}\nOrder karne ke liye "add DXXXX" ya menu ke liye "show menu of ${qualifying[0].restaurant.id}" bolein.`,
            hi: `${city} में आपकी शर्तों के अनुसार ${qualifying.length} खुले रेस्टोरेंट और डिशें मिलीं (${formatActiveFiltersSummary(constraints)}):\n${blocks}${moreRestNote}\nऑर्डर करने के लिए "add DXXXX" लिखें।`,
          }),
        );
      }

      // 0 restaurants matched all dish filters -> diagnose exact bottleneck filters honestly
      const rawMenus = await batchGetMenus(openCandidates, {}, invokeTool);
      let totalDishes = 0;
      let dietSafeDishes = 0;
      let allergenSafeDishes = 0;
      let priceMatchedDishes = 0;
      let spiceMatchedDishes = 0;
      for (const m of rawMenus) {
        for (const d of m.dishes) {
          totalDishes++;
          if (dishQuery && !d.name.toLowerCase().includes(dishQuery.toLowerCase())) continue;
          const dietOk =
            !constraints.diet ||
            (constraints.diet === "veg" && d.veg_type === "veg") ||
            (constraints.diet === "jain" && d.veg_type === "veg" && d.jain_friendly) ||
            (constraints.diet === "eggetarian" && d.veg_type !== "nonveg") ||
            constraints.diet === "non-veg";
          if (!dietOk) continue;
          dietSafeDishes++;

          const excludedSet = new Set(constraints.allergens.map((a) => a.toLowerCase()));
          const allergenOk = !d.allergens.some((a) => excludedSet.has(a.toLowerCase()));
          if (!allergenOk) continue;
          allergenSafeDishes++;

          const priceOk = constraints.budget === null || d.price <= constraints.budget;
          if (priceOk) priceMatchedDishes++;
          const spiceOk =
            (constraints.minSpice === undefined || d.spice_level >= constraints.minSpice) &&
            (constraints.maxSpice === undefined || d.spice_level <= constraints.maxSpice);
          if (priceOk && spiceOk) spiceMatchedDishes++;
        }
      }

      const blockers: string[] = [];
      if (openCandidates.length === 0) blockers.push("no open restaurants in that city/cuisine");
      else if (dietSafeDishes === 0) blockers.push(`diet (${constraints.diet ?? "any"})${dishQuery ? ` + "${dishQuery}"` : ""}`);
      else if (allergenSafeDishes === 0) blockers.push(`allergen exclusion (${constraints.allergens.join(", ")})`);
      else if (priceMatchedDishes === 0) blockers.push(`max price ≤₹${constraints.budget}`);
      else if (spiceMatchedDishes === 0) blockers.push(`spice preference (${constraints.spice})`);

      return finish(
        t(lang, {
          en: `Checked all ${openCandidates.length} open restaurant(s) in ${city} (${totalDishes} menu items), and 0 dishes matched all active filters (${formatActiveFiltersSummary(constraints)}).\nFilter breakdown: ${dietSafeDishes} pass diet${dishQuery ? `+dish` : ""} → ${allergenSafeDishes} pass allergen exclusion → ${priceMatchedDishes} under budget → ${spiceMatchedDishes} pass spice.\nPrevented by: ${blockers.join(", ") || "combined constraints"}. Try relaxing one constraint (for example increasing budget or changing spice/city).`,
          hinglish: `${city} ke sabhi ${openCandidates.length} open restaurants check kiye, par sabhi filters (${formatActiveFiltersSummary(constraints)}) ek saath match karne wali koi dish nahi mili. Blocked by: ${blockers.join(", ") || "combined filters"}.`,
          hi: `${city} के सभी ${openCandidates.length} खुले रेस्टोरेंट जाँचे गए, लेकिन सक्रिय शर्तों (${formatActiveFiltersSummary(constraints)}) के अनुसार कोई डिश नहीं मिली।`,
        }),
      );
    }

    const lines = restaurants
      .slice(0, 8)
      .map(
        (r) =>
          `• ${r.name} (${r.id}) — ${r.cuisine} · ★${r.rating} · ${r.is_open ? "Open" : "CLOSED"}`,
      )
      .join("\n");

    return finish(
      t(lang, {
        en: `Found ${payload.total_matches || restaurants.length} restaurant(s) in ${city}:\n${lines}\nSay "show menu of ${restaurants[0].id}" or "add DXXXX" to continue.`,
        hinglish: `${city} mein ${payload.total_matches || restaurants.length} restaurant(s) mile:\n${lines}\nMenu dekhne ke liye bolein "${restaurants[0].id} ka menu dikhao".`,
        hi: `${city} में ${payload.total_matches || restaurants.length} रेस्टोरेंट मिले:\n${lines}\nमेन्यू देखने के लिए "${restaurants[0].id} मेन्यू" लिखें।`,
      }),
    );
  }

  // --- 14b. Constraint-Only Update Follow-ups ("Switch to non-veg", "Remove peanut filter", "Budget ₹400") ---
  if (constraints.constraintChanged) {
    const warnings: string[] = [];
    if (constraints.dietWeakeningBlocked) {
      warnings.push(
        `Note: your account profile locks diet preference to "${normalizeDiet(profile?.diet_preference)}", so that safety rule stayed active and cannot be weakened in chat.`,
      );
    }
    if (constraints.allergenWeakeningBlocked.length > 0) {
      warnings.push(
        `Note: account allergen exclusion(s) (${constraints.allergenWeakeningBlocked.join(", ")}) are locked in your profile and remain active.`,
      );
    }
    const warningNote = warnings.length > 0 ? `\n${warnings.join(" ")}` : "";
    return finish(
      t(lang, {
        en: `Updated active filters: ${formatActiveFiltersSummary(constraints)}.${warningNote}\nAsk me to find restaurants, browse a menu, or order a dish using these filters.`,
        hinglish: `Active filters update ho gaye: ${formatActiveFiltersSummary(constraints)}.${warningNote}\nAb aap restaurant search ya dish order kar sakte hain.`,
        hi: `सक्रिय शर्तें अपडेट हो गई हैं: ${formatActiveFiltersSummary(constraints)}।${warningNote}\nअब आप रेस्टोरेंट खोज सकते हैं या डिश ऑर्डर कर सकते हैं।`,
      }),
    );
  }

  // --- 15. Honest conversational fallback ---
  return finish(
    t(lang, {
      en: `I'm Twiggy Genie's built-in rule-based ordering assistant (not a generative AI model), so I work best with food-ordering requests.\n\nTry:\n• "Find an open veg restaurant in Bengaluru"\n• "Suggest dinner under ₹300"\n• "Add 2 paneer biryani and show preview"\n• "Show my cart" or "Track my order"`,
      hinglish: `Main Twiggy Genie ka built-in rule-based ordering assistant hoon (generative AI model nahi), isliye main food-ordering commands ke saath best kaam karta hoon.\n\nTry karein:\n• "Bengaluru mein veg restaurant dikhao"\n• "300 rupees ke andar veg food suggest karo"\n• "Do paneer biryani add karo aur order preview dikhao"\n• "Cart dikhao" ya "Order track karo"`,
      hi: `मैं Twiggy Genie का बिल्ट-इन रूल-बेस्ड ऑर्डरिंग असिस्टेंट हूँ (जनरेटिव AI मॉडल नहीं), इसलिए मैं फ़ूड ऑर्डरिंग संदेशों पर सबसे अच्छा काम करता हूँ।\n\nआजमाएँ:\n• "बेंगलुरु में वेज रेस्टोरेंट दिखाओ"\n• "मुझे तीखा वेज खाना ₹350 के अंदर बताओ।"\n• "मेरा कार्ट दिखाओ" या "ऑर्डर ट्रैक करो"`,
    }),
  );
}
