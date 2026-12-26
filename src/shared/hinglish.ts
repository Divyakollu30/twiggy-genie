/**
 * Hinglish / Hindi / English natural-language parser for food ordering intents.
 * Preserves quantity recognition, budget caps, dietary rules, allergens, and action verbs.
 */

export interface HinglishParsedSignals {
  language: "en" | "hinglish" | "hi";
  quantity: number | null;
  maxTotalRupees: number | null;
  diet: "veg" | "jain" | "eggetarian" | "non-veg" | null;
  allergens: string[];
  action:
    | "search"
    | "add"
    | "remove"
    | "preview"
    | "place"
    | "track"
    | "cancel"
    | "usual"
    | null;
  requestedDish: string | null;
  requestedCuisine: string | null;
}

const NUMBER_WORDS: Array<[RegExp, number]> = [
  [/\b(?:ek|one|single|१|1)\b|एक/i, 1],
  [/\b(?:do|two|double|pair|for two|make it two|२|2)\b|दो/i, 2],
  [/\b(?:teen|three|for three|३|3)\b|तीन/i, 3],
  [/\b(?:char|chaar|four|for four|४|4)\b|चार/i, 4],
  [/\b(?:paanch|panch|five|५|5)\b|पाँच|पांच/i, 5],
  [/\b(?:chhe|che|six|६|6)\b|छह/i, 6],
  [/\b(?:saat|seven|७|7)\b|सात/i, 7],
  [/\b(?:aath|eight|८|8)\b|आठ/i, 8],
  [/\b(?:nau|nine|९|9)\b|नौ/i, 9],
  [/\b(?:das|ten|१०|10)\b|दस/i, 10],
];

const HINGLISH_MARKERS =
  /\b(mujhe|mujhko|karo|kar do|kardo|karna hai|daal do|daaldo|hata do|hatado|nikal do|nikaldo|batao|dikhao|chahiye|mera|meri|mere|mere liye|ke andar|ke niche|tak|bina|nahi|khana|khaana|khila|mangwa|mangwao|suggest karo|add karo|order karo|remove karo|cart mein|plate|rupees? ke|rs\.?\s*\d+\s*ke|bhai|yaar|please bhai|usual wala|wahi wala|purana)\b/i;

const DEVANAGARI_RE = /[\u0900-\u097F]/;

export function detectLanguage(text: string): "en" | "hinglish" | "hi" {
  if (DEVANAGARI_RE.test(text)) return "hi";
  if (HINGLISH_MARKERS.test(text)) return "hinglish";
  return "en";
}

export function parseHinglishQuantity(text: string): number | null {
  const lower = text.toLowerCase();

  // Explicit digits before unit or dish/order verb (e.g., "2 plate paneer biryani", "order 10 paneer biryanis")
  const explicitNum =
    lower.match(/\b(\d{1,2})\s*(?:plates?|bowls?|servings?|pieces?|pcs?|orders?|items?|x)\b/) ||
    lower.match(/\b(?:order|add|want|get\s+me|daal(?:o| do)?|remove|hata(?:o| do)?|nikal(?:o| do)?|get)\s+(\d{1,2})\b/) ||
    lower.match(/\b(\d{1,2})\s+(?:paneer|chicken|veg|egg|lemon|jeera|masala|butter|biryani|dosa|idli|rice|naan|roti|thali|dish|item|samosa|puri|paratha|chaat|curry|dal|vada|pav|upma|khichdi|noodles|salad|manchurian|chole|dabeli|roll|fish|prawn|crab|mutton|gulab|rasmalai|brownie|custard)/);
  if (explicitNum) {
    const val = Number(explicitNum[1]);
    if (Number.isInteger(val) && val >= 1 && val <= 50) return val;
  }

  // Word quantity before unit ("two plates of lemon rice", "do plate paneer biryani")
  const wordBeforeUnit = lower.match(
    /\b(ek|do|teen|char|chaar|paanch|panch|chhe|che|saat|aath|nau|das|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:plates?|bowls?|servings?|pieces?|pcs?|orders?)\b/,
  );
  if (wordBeforeUnit) {
    for (const [re, n] of NUMBER_WORDS) {
      if (re.test(wordBeforeUnit[1])) return n;
    }
  }

  // Devanagari unit-bound number word ("दो प्लेट पनीर बिरयानी दो" -> 2, ignoring trailing verb "दो")
  const hindiUnit = text.match(/(एक|दो|तीन|चार|पाँच|पांच|छह|सात|आठ|नौ|दस|[१-९]|10|[1-9])\s*(?:प्लेट|कटोरी|ऑर्डर|पीस)/);
  if (hindiUnit) {
    for (const [re, n] of NUMBER_WORDS) {
      if (re.test(hindiUnit[1])) return n;
    }
  }

  // Leading Hinglish/English number word (e.g., "Do paneer biryani add karo", "Ek item remove kar do")
  const leadingWord = lower.match(
    /^\s*(ek|do|teen|char|chaar|paanch|panch|chhe|che|saat|aath|nau|das|one|two|three|four|five|six|seven|eight|nine|ten)\b/,
  );
  if (leadingWord) {
    for (const [re, n] of NUMBER_WORDS) {
      if (re.test(leadingWord[1])) return n;
    }
  }

  // Action-bound number word ("make it two", "for two", "want two", "add ek")
  const contextual = lower.match(
    /\b(?:for|make it|add|order|want|get me|daal|remove|hata|nikal)\s+(ek|do|teen|char|chaar|paanch|panch|one|two|three|four|five|six|seven|eight|nine|ten)\b/,
  );
  if (contextual) {
    for (const [re, n] of NUMBER_WORDS) {
      if (re.test(contextual[1])) return n;
    }
  }

  // Leading Devanagari number word (avoids mistaking trailing verb "दो" for quantity 2)
  const leadingHindi = text.match(/^\s*(एक|दो|तीन|चार|पाँच|पांच|छह|सात|आठ|नौ|दस)\s+/);
  if (leadingHindi) {
    for (const [re, n] of NUMBER_WORDS) {
      if (re.test(leadingHindi[1])) return n;
    }
  }

  return null;
}

export function parseHinglishBudget(text: string): number | null {
  const lower = text.toLowerCase().replace(/,/g, "");
  const patterns = [
    /(?:₹|rs\.?|inr)?\s*(\d{2,5})\s*(?:rupees?|rupaye?|rs\.?|₹)?\s*(?:ke\s+(?:andar|niche|neeche|bhitar|below)|tak|under)/i,
    /(?:under|below|max|budget|upto|up\s+to|within|less\s+than)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/i,
    /(\d{2,5})\s*(?:rupees?|rupaye?|rs\.?|₹)\s*(?:se\s+kam|tak)/i,
    /(\d{2,5})\s*के\s*(?:अंदर|नीचे|तक)/,
  ];
  for (const re of patterns) {
    const m = lower.match(re);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val > 0 && val <= 100000) return val;
    }
  }
  return null;
}

export function parseHinglishIntent(text: string): HinglishParsedSignals {
  const lower = text.toLowerCase();
  const language = detectLanguage(text);

  // Diet
  let diet: HinglishParsedSignals["diet"] = null;
  if (/\bjain\b|\bbina\s+pya+z\b|\bbina\s+lahsun\b|जैन/.test(lower)) {
    diet = "jain";
  } else if (/\bnon[- ]?veg\b|\bmurg\b|\bchicken\b|\bmutton\b|\bfish\b|\bprawn\b/.test(lower)) {
    diet = "non-veg";
  } else if (/\beggetarian\b|\banda\b|\begg\b/.test(lower)) {
    diet = "eggetarian";
  } else if (/\bveg\b|\bvegetarian\b|\bshakahari\b|शाकाहारी|वेज/.test(lower)) {
    diet = "veg";
  }

  // Allergens
  const allergens = new Set<string>();
  if (/(?:no|without|bina|allergic\s+to)\s+peanuts?|moongfali\s+nahi|peanut[- ]free/.test(lower))
    allergens.add("peanut");
  if (/(?:no|without|bina|allergic\s+to)\s+dairy|doodh\s+nahi|milk[- ]free|dairy[- ]free/.test(lower))
    allergens.add("dairy");
  if (/(?:no|without|bina|allergic\s+to)\s+gluten|gluten[- ]free/.test(lower))
    allergens.add("gluten");
  if (/(?:no|without|bina|allergic\s+to)\s+soy|soy[- ]free/.test(lower))
    allergens.add("soy");
  if (/(?:no|without|bina|allergic\s+to)\s+shellfish|jhinga\s+nahi/.test(lower))
    allergens.add("shellfish");
  if (/(?:no|without|bina|allergic\s+to)\s+egg|anda\s+nahi|egg[- ]free/.test(lower))
    allergens.add("egg");
  if (/tree\s*nut|badam\s+nahi|kaju\s+nahi/.test(lower))
    allergens.add("tree_nut");

  // Action verb
  let action: HinglishParsedSignals["action"] = null;
  if (/\b(?:my usual|mera usual|wahi purana|same as last|usual order|repeat.*order)\b|मेरा\s+यूज़ुअल/i.test(lower)) {
    action = "usual";
  } else if (/\b(?:remove|hata\s*do|hatado|nikal\s*do|nikaldo|delete)\b|हटा|निकाल/.test(lower)) {
    action = "remove";
  } else if (/\b(?:cancel\s+karo|cancel\s+kar\s*do|cancel\s+order|radd\s+karo)\b|ऑर्डर\s+कैंसल|रद्द\s+करो/.test(lower)) {
    action = "cancel";
  } else if (/\b(?:track\s+karo|kahan\s+pahuncha|order\s+status|track\s+(?:my\s+)?order)\b|ऑर्डर\s+ट्रैक|कहाँ\s+पहुँचा/.test(lower)) {
    action = "track";
  } else if (/\b(?:preview|bill\s+dikhao|total\s+batao|summary)\b|प्रीव्यू|बिल\s+दिखाओ/.test(lower)) {
    action = "preview";
  } else if (/\b(?:place\s+(?:the\s+|this\s+)?order|confirm\s+karo|confirm\s+kar\s*do|explicitly\s+confirm|re-?confirm)\b|कन्फर्म\s*करो/.test(lower)) {
    action = "place";
  } else if (
    !/\b(?:don'?t|do\s+not|not)\s+(?:place|order|confirm|add)\b|\bmat\s+karo\b|मत\s+करो|नहीं\s+करना|ऑर्डर\s+मत/i.test(
      lower,
    ) &&
    /\b(?:add\s+karo|add\s+kar\s*do|daal\s*do|daaldo|add\s+to\s+cart|cart\s+mein\s+add)\b|\b(?:add|order)\b|\b(?:i\s+want|get\s+me|order\s+karo|order\s+kar\s*do|order\s+karna\s+hai|mangwa\s*do)\b|ऑर्डर\s+करना|कार्ट\s+में\s+जोड़ो|जोड़ो|डालो|प्लेट.*दो/.test(
      lower,
    )
  ) {
    action = "add";
  } else if (/\b(?:suggest|batao|dikhao|find|show|khana|chaiye|chahiye|search)\b|सुझाओ|बताओ/.test(lower)) {
    action = "search";
  }

  // Common dishes (dynamic catalog matching happens server-side against SQLite)
  let requestedDish: string | null = null;
  if (/lemon\s+rice|लेमन\s+राइस/.test(lower)) requestedDish = "lemon rice";
  else if (/jeera\s+rice|जीरा\s+राइस/.test(lower)) requestedDish = "jeera rice";
  else if (/chicken\s+fried\s+rice|चिकन\s+फ्राइड\s+राइस/.test(lower)) requestedDish = "chicken fried rice";
  else if (/egg\s+fried\s+rice|एग\s+फ्राइड\s+राइस/.test(lower)) requestedDish = "egg fried rice";
  else if (/schezwan\s+fried\s+rice/.test(lower)) requestedDish = "schezwan fried rice";
  else if (/fried\s+rice|फ्राइड\s+राइस/.test(lower)) requestedDish = "fried rice";
  else if (/chicken\s+biryani|चिकन\s+बिरयानी/.test(lower)) requestedDish = "chicken biryani";
  else if (/paneer\s+biryan|पनीर\s+बिरयानी/.test(lower)) requestedDish = "paneer biryani";
  else if (/prawn\s+curry|प्रॉन\s+करी/.test(lower)) requestedDish = "prawn curry";
  else if (/masala\s+dosa|मसाला\s+डोसा/.test(lower)) requestedDish = "masala dosa";
  else if (/dosa|डोसा/.test(lower)) requestedDish = "dosa";
  else if (/butter\s+chicken|बटर\s+चिकन/.test(lower)) requestedDish = "butter chicken";
  else if (/dal\s+makhani|दाल\s+मखनी/.test(lower)) requestedDish = "dal makhani";
  else if (/chole\s+bhature|छोले\s+भटूरे/.test(lower)) requestedDish = "chole bhature";

  // Cuisine
  let requestedCuisine: string | null = null;
  if (/\bchinese\b/.test(lower)) requestedCuisine = "Chinese";
  else if (/\bdessert\b|\bsweet\b|\bmithai\b/.test(lower)) requestedCuisine = "Desserts";
  else if (/\bsouth\s+indian\b/.test(lower)) requestedCuisine = "South Indian";
  else if (/\bnorth\s+indian\b/.test(lower)) requestedCuisine = "North Indian";
  else if (/\bseafood\b/.test(lower)) requestedCuisine = "Seafood";
  else if (/\bstreet\s+food\b|\bchaat\b/.test(lower)) requestedCuisine = "Street Food";
  else if (/\bbiryani\b/.test(lower)) requestedCuisine = "Biryani";
  else if (/\bhealthy\b|\bsalad\b/.test(lower)) requestedCuisine = "Healthy";

  return {
    language,
    quantity: parseHinglishQuantity(text),
    maxTotalRupees: parseHinglishBudget(text),
    diet,
    allergens: Array.from(allergens),
    action,
    requestedDish,
    requestedCuisine,
  };
}
