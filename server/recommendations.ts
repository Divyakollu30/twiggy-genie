import { getDb, isPostgresActive } from "./db.ts";
import { getMenu, searchRestaurants } from "./commerce.ts";
import {
  CITY_DEFAULT_COORDS,
  calculateDeliveryFee,
  calculateDistanceEta,
  calculateTaxes,
  isDishAllowed,
} from "../src/shared/ordering.ts";
import type {
  City,
  ContextualRecommendation,
  ContextualRecommendationsResponse,
  MealPeriod,
  WeatherInfo,
} from "../src/shared/types.ts";

const WEATHER_CODE_LABELS: Record<number, { label: string; rainy: boolean }> = {
  0: { label: "Clear sky", rainy: false },
  1: { label: "Mainly clear", rainy: false },
  2: { label: "Partly cloudy", rainy: false },
  3: { label: "Overcast", rainy: false },
  45: { label: "Foggy", rainy: false },
  48: { label: "Misty fog", rainy: false },
  51: { label: "Light drizzle", rainy: true },
  53: { label: "Moderate drizzle", rainy: true },
  55: { label: "Dense drizzle", rainy: true },
  61: { label: "Light rain", rainy: true },
  63: { label: "Moderate rain", rainy: true },
  65: { label: "Heavy rain", rainy: true },
  80: { label: "Rain showers", rainy: true },
  81: { label: "Moderate showers", rainy: true },
  82: { label: "Heavy showers", rainy: true },
  95: { label: "Thunderstorm", rainy: true },
  96: { label: "Thunderstorm with hail", rainy: true },
};

// Simple in-memory cache (10 min TTL) so repeated page loads don't hammer weather API
const weatherCache = new Map<
  string,
  { expiresAt: number; value: WeatherInfo | null; status: "live" | "unavailable"; note: string }
>();

export function getMealPeriod(hour: number): MealPeriod {
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "snack";
  if (hour >= 19 && hour < 23) return "dinner";
  return "late_night";
}

function getIndiaLocalHour(now: Date): { hour: number; iso: string } {
  // Compute Asia/Kolkata (UTC+05:30) reliably regardless of server container timezone
  const formatter = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    hour12: false,
  });
  const hourStr = formatter.format(now);
  const hour = Number(hourStr) % 24;
  return { hour: Number.isFinite(hour) ? hour : now.getHours(), iso: now.toISOString() };
}

/**
 * Fetches genuine live weather from OpenWeather (if OPENWEATHER_API_KEY is set)
 * or Open-Meteo (free, no key required). NEVER invents weather data on failure.
 */
async function fetchLiveWeather(city: City): Promise<{
  weather: WeatherInfo | null;
  status: "live" | "unavailable" | "disabled";
  note: string;
}> {
  if (process.env.WEATHER_DISABLED?.trim().toLowerCase() === "true") {
    return {
      weather: null,
      status: "disabled",
      note: "Live weather fetch is disabled via WEATHER_DISABLED=true. Showing time-based recommendations only.",
    };
  }

  const cached = weatherCache.get(city);
  if (cached && cached.expiresAt > Date.now()) {
    return { weather: cached.value, status: cached.status, note: cached.note };
  }

  const coords = CITY_DEFAULT_COORDS[city] ?? CITY_DEFAULT_COORDS.Bengaluru;
  const openWeatherKey = process.env.OPENWEATHER_API_KEY?.trim();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);

    try {
      if (openWeatherKey) {
        const url = new URL("https://api.openweathermap.org/data/2.5/weather");
        url.searchParams.set("lat", String(coords.lat));
        url.searchParams.set("lon", String(coords.lng));
        url.searchParams.set("units", "metric");
        url.searchParams.set("appid", openWeatherKey);

        const res = await fetch(url.toString(), { signal: controller.signal });
        if (!res.ok) throw new Error(`OpenWeather HTTP ${res.status}`);
        const data = (await res.json()) as {
          main?: { temp?: number; humidity?: number };
          wind?: { speed?: number };
          weather?: Array<{ id?: number; description?: string }>;
        };
        const temp = Number(data.main?.temp);
        if (!Number.isFinite(temp)) throw new Error("Missing temperature");
        const wId = data.weather?.[0]?.id ?? 800;
        const isRainy = wId >= 200 && wId < 700;
        const weather: WeatherInfo = {
          temperature_c: Math.round(temp * 10) / 10,
          condition: data.weather?.[0]?.description ?? "Live condition",
          weather_code: wId,
          is_rainy: isRainy,
          humidity_pct:
            typeof data.main?.humidity === "number" ? data.main.humidity : null,
          wind_kmh:
            typeof data.wind?.speed === "number"
              ? Math.round(data.wind.speed * 3.6 * 10) / 10
              : null,
          source: "openweather",
          observed_at: new Date().toISOString(),
        };
        weatherCache.set(city, {
          expiresAt: Date.now() + 10 * 60 * 1000,
          value: weather,
          status: "live",
          note: `Live weather via OpenWeather for ${city}.`,
        });
        return {
          weather,
          status: "live",
          note: `Live weather via OpenWeather for ${city}.`,
        };
      }

      // Open-Meteo (real live API, no API key required)
      const url = new URL("https://api.open-meteo.com/v1/forecast");
      url.searchParams.set("latitude", String(coords.lat));
      url.searchParams.set("longitude", String(coords.lng));
      url.searchParams.set(
        "current",
        "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m",
      );
      url.searchParams.set("timezone", "Asia/Kolkata");

      const res = await fetch(url.toString(), { signal: controller.signal });
      if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
      const data = (await res.json()) as {
        current?: {
          time?: string;
          temperature_2m?: number;
          relative_humidity_2m?: number;
          weather_code?: number;
          wind_speed_10m?: number;
        };
      };
      const cur = data.current;
      if (!cur || typeof cur.temperature_2m !== "number") {
        throw new Error("Missing Open-Meteo current reading");
      }
      const code = Number(cur.weather_code ?? 0);
      const mapped = WEATHER_CODE_LABELS[code] ?? {
        label: "Live weather",
        rainy: code >= 51 && code <= 99,
      };
      const weather: WeatherInfo = {
        temperature_c: Math.round(cur.temperature_2m * 10) / 10,
        condition: mapped.label,
        weather_code: code,
        is_rainy: mapped.rainy,
        humidity_pct:
          typeof cur.relative_humidity_2m === "number"
            ? cur.relative_humidity_2m
            : null,
        wind_kmh:
          typeof cur.wind_speed_10m === "number" ? cur.wind_speed_10m : null,
        source: "open-meteo",
        observed_at: cur.time ?? new Date().toISOString(),
      };
      weatherCache.set(city, {
        expiresAt: Date.now() + 10 * 60 * 1000,
        value: weather,
        status: "live",
        note: `Live weather via Open-Meteo for ${city}.`,
      });
      return {
        weather,
        status: "live",
        note: `Live weather via Open-Meteo for ${city}.`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const note = `Live weather unavailable (${err instanceof Error ? err.message : "network error"}). Showing time-based recommendations without weather assumptions.`;
    weatherCache.set(city, {
      expiresAt: Date.now() + 2 * 60 * 1000,
      value: null,
      status: "unavailable",
      note,
    });
    return { weather: null, status: "unavailable", note };
  }
}

function getPreferredCuisines(
  mealPeriod: MealPeriod,
  weather: WeatherInfo | null,
): string[] {
  const list: string[] = [];
  if (weather?.is_rainy) {
    list.push("Street Food", "South Indian", "Chinese", "North Indian");
  } else if (weather && weather.temperature_c >= 33) {
    list.push("Healthy", "Desserts", "South Indian");
  } else if (weather && weather.temperature_c <= 20) {
    list.push("North Indian", "Biryani", "Chinese");
  }

  if (mealPeriod === "breakfast") {
    list.push("South Indian", "Healthy");
  } else if (mealPeriod === "lunch") {
    list.push("North Indian", "Biryani", "South Indian", "Healthy");
  } else if (mealPeriod === "snack") {
    list.push("Street Food", "Desserts", "Chinese");
  } else if (mealPeriod === "dinner") {
    list.push("North Indian", "Biryani", "Chinese", "Seafood");
  } else {
    list.push("Biryani", "Chinese", "Street Food", "Desserts");
  }

  return Array.from(new Set(list));
}

function buildReason(
  mealPeriod: MealPeriod,
  cuisine: string,
  weather: WeatherInfo | null,
): string {
  const mealLabel =
    mealPeriod === "late_night" ? "late-night craving" : mealPeriod;
  if (weather?.is_rainy) {
    return `Warm ${cuisine} pick for rainy weather (${weather.temperature_c}°C, ${weather.condition.toLowerCase()}) & ${mealLabel}`;
  }
  if (weather && weather.temperature_c >= 33) {
    return `Light ${cuisine} pick for warm weather (${weather.temperature_c}°C) & ${mealLabel}`;
  }
  if (weather && weather.temperature_c <= 20) {
    return `Comforting ${cuisine} pick for cool weather (${weather.temperature_c}°C) & ${mealLabel}`;
  }
  if (weather) {
    return `Top-rated ${cuisine} ${mealLabel} pick (${weather.temperature_c}°C, ${weather.condition.toLowerCase()})`;
  }
  return `Top-rated ${cuisine} ${mealLabel} pick`;
}

export async function getContextualRecommendations(params: {
  city?: string | null;
  diet?: string | null;
  allergens?: string[];
  budgetRupees?: number | null;
  minSpice?: number;
  maxSpice?: number;
  limit?: number;
  now?: Date;
}): Promise<ContextualRecommendationsResponse> {
  if (!isPostgresActive()) {
    getDb();
  }

  const rawCity = params.city?.trim();
  const city: City =
    rawCity && rawCity in CITY_DEFAULT_COORDS
      ? (rawCity as City)
      : "Bengaluru";

  const { hour, iso } = getIndiaLocalHour(params.now ?? new Date());
  const mealPeriod = getMealPeriod(hour);
  const weatherRes = await fetchLiveWeather(city);

  const preferredCuisines = getPreferredCuisines(mealPeriod, weatherRes.weather);
  const openRests = (
    await searchRestaurants({
      city,
      openOnly: true,
      limit: 120,
    })
  ).restaurants;

  const center = CITY_DEFAULT_COORDS[city];
  const allergens = params.allergens ?? [];
  const diet = params.diet ?? null;
  const maxTotal =
    typeof params.budgetRupees === "number" &&
    Number.isFinite(params.budgetRupees) &&
    params.budgetRupees > 0
      ? params.budgetRupees
      : null;

  const candidates: Array<{
    rec: ContextualRecommendation;
    cuisineRank: number;
    rating: number;
  }> = [];

  const menus = await Promise.all(
    openRests.map((rest) =>
      getMenu(rest.id, {
        diet,
        allergens,
        minSpice: params.minSpice,
        maxSpice: params.maxSpice,
      }),
    ),
  );

  for (let i = 0; i < openRests.length; i++) {
    const rest = openRests[i];
    const menu = menus[i];
    if (!menu) continue;
    const rankIdx = preferredCuisines.indexOf(rest.cuisine);
    const cuisineRank = rankIdx === -1 ? preferredCuisines.length : rankIdx;

    for (const dish of menu.dishes) {
      if (!isDishAllowed(dish, { diet, allergens })) continue;

      const eta = calculateDistanceEta({
        prepMinutesList: [dish.prep_minutes],
        restaurantCoords: [{ lat: rest.lat, lng: rest.lng, city }],
        deliveryLat: center.lat,
        deliveryLng: center.lng,
      });
      const fee = calculateDeliveryFee(eta.distance_km, dish.price);
      const tax = calculateTaxes(dish.price);
      const grandTotal = dish.price + fee + tax;
      if (maxTotal !== null && grandTotal > maxTotal) continue;

      candidates.push({
        cuisineRank,
        rating: dish.rating * 0.6 + rest.rating * 0.4,
        rec: {
          dish,
          restaurant: rest,
          reason: buildReason(mealPeriod, rest.cuisine, weatherRes.weather),
          eta_minutes: eta.total_minutes,
          distance_km: eta.distance_km,
          estimated_total_rupees: grandTotal,
        },
      });
    }
  }

  // Pick diverse top restaurants
  candidates.sort(
    (a, b) =>
      a.cuisineRank - b.cuisineRank ||
      b.rating - a.rating ||
      a.rec.eta_minutes - b.rec.eta_minutes,
  );

  const chosen: ContextualRecommendation[] = [];
  const usedRestaurants = new Set<string>();
  const targetLimit = Math.max(1, Math.min(params.limit ?? 6, 12));

  for (const c of candidates) {
    if (usedRestaurants.has(c.rec.restaurant.id)) continue;
    usedRestaurants.add(c.rec.restaurant.id);
    chosen.push(c.rec);
    if (chosen.length >= targetLimit) break;
  }

  return {
    city,
    local_time_iso: iso,
    local_hour: hour,
    meal_period: mealPeriod,
    weather: weatherRes.weather,
    weather_status: weatherRes.status,
    weather_note: weatherRes.note,
    active_filters: {
      diet,
      allergens,
      budget_rupees: maxTotal,
    },
    recommendations: chosen,
  };
}
