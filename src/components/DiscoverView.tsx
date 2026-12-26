import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  Clock,
  CloudRain,
  Flame,
  MapPin,
  MessageSquareText,
  Plus,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Star,
  Sun,
  Utensils,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import type {
  ContextualRecommendationsResponse,
  Dish,
  Restaurant,
} from "../shared/types";

interface DiscoverViewProps {
  onOpenChat: (prompt?: string) => void;
  onRequireAuth: () => void;
}

const CUISINE_ACCENTS: Record<string, string> = {
  "South Indian": "bg-[#dce7d8] text-[#284431]",
  "North Indian": "bg-[#f3dfc9] text-[#5e391b]",
  Biryani: "bg-[#f4d8c8] text-[#642b1c]",
  Chinese: "bg-[#e3decb] text-[#453d21]",
  Desserts: "bg-[#f1dce2] text-[#5b2938]",
  Healthy: "bg-[#d6eadf] text-[#1f4734]",
  Seafood: "bg-[#d6e4eb] text-[#1f3d4d]",
  "Street Food": "bg-[#f5e3be] text-[#5b4114]",
};

export function DiscoverView({ onOpenChat, onRequireAuth }: DiscoverViewProps) {
  const { user, setCart } = useAuth();
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [cuisines, setCuisines] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [city, setCity] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [priceBand, setPriceBand] = useState("");
  const [minRating, setMinRating] = useState("");
  const [openOnly, setOpenOnly] = useState(false);

  const [selectedRest, setSelectedRest] = useState<Restaurant | null>(null);
  const [menuDishes, setMenuDishes] = useState<Dish[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuNotice, setMenuNotice] = useState<string | null>(null);
  const [dishFeedback, setDishFeedback] = useState<string | null>(null);
  const [dishError, setDishError] = useState<string | null>(null);
  const [contextual, setContextual] =
    useState<ContextualRecommendationsResponse | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);

  const fetchCatalog = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchRestaurants({
        q: q.trim() || undefined,
        city: city || undefined,
        cuisine: cuisine || undefined,
        priceBand: priceBand || undefined,
        minRating: minRating || undefined,
        openOnly,
      });
      setRestaurants(res.restaurants);
      setCities(res.facets.cities);
      setCuisines(res.facets.cuisines);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load catalog.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchCatalog();
    }, 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, city, cuisine, priceBand, minRating, openOnly]);

  useEffect(() => {
    const activeCity = city || user?.preferred_city || "Bengaluru";
    let cancelled = false;
    void api
      .getRecommendations({ city: activeCity, limit: 4 })
      .then((res) => {
        if (!cancelled) setContextual(res);
      })
      .catch(() => {
        if (!cancelled) setContextual(null);
      });
    return () => {
      cancelled = true;
    };
  }, [city, user?.preferred_city, user?.diet_preference, user?.budget_rupees]);

  const openMenu = async (restaurant: Restaurant) => {
    setSelectedRest(restaurant);
    setMenuLoading(true);
    setDishFeedback(null);
    setDishError(null);
    try {
      const res = await api.getMenu(restaurant.id);
      setSelectedRest(res.restaurant);
      setMenuDishes(res.dishes);
      setMenuNotice(res.untrusted_data_notice);
    } catch (err) {
      setDishError(
        err instanceof Error ? err.message : "Could not load menu.",
      );
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAddDish = async (dish: Dish) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setDishFeedback(null);
    setDishError(null);
    try {
      const res = await api.addToCart({
        dishId: dish.id,
        quantity: 1,
      });
      setCart(res.cart);
      setDishFeedback(`Added ${dish.name} (${dish.id}) to your persistent basket.`);
    } catch (err) {
      setDishError(
        err instanceof Error
          ? err.message
          : "Could not add dish. Dietary and allergen safeguards cannot be bypassed.",
      );
    }
  };

  if (selectedRest) {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={() => setSelectedRest(null)}
          className="tg-soft-btn inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to all restaurants
        </button>

        <section className="tg-surface rounded-3xl p-6 sm:p-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                <span className="font-mono">{selectedRest.id}</span>
                <span>·</span>
                <span>{selectedRest.city}</span>
                <span>·</span>
                <span>{selectedRest.cuisine}</span>
              </div>
              <h1 className="font-display text-3xl font-semibold tracking-tight text-[var(--foreground)] sm:text-4xl">
                {selectedRest.name}
              </h1>
              <p className="max-w-2xl text-sm text-[var(--muted-foreground)]">
                {selectedRest.sanitized_description ?? selectedRest.description}
              </p>
              {selectedRest.prompt_injection_detected && (
                <div className="mt-2 inline-flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Catalog security notice: Untrusted directive text was detected
                    and stripped from this restaurant description. The AI agent
                    treats it strictly as data.
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-col items-start gap-2 sm:items-end">
              <span
                className={`rounded-full px-3 py-1 text-xs font-bold ${
                  selectedRest.is_open
                    ? "bg-[var(--brand-soft)] text-[var(--primary)]"
                    : "bg-red-100 text-red-800"
                }`}
              >
                {selectedRest.is_open ? "Open now" : "Closed — orders blocked"}
              </span>
              <div className="flex items-center gap-3 text-xs font-medium text-[var(--muted-foreground)]">
                <span className="inline-flex items-center gap-1">
                  <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" />
                  {selectedRest.rating.toFixed(1)}
                </span>
                <span>{"₹".repeat(selectedRest.price_band)}</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" />
                  {selectedRest.open_hours}
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  onOpenChat(
                    `Show safe dishes from ${selectedRest.name} (${selectedRest.id}) that match my profile and budget.`,
                  )
                }
                className="tg-soft-btn mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold"
              >
                <MessageSquareText className="h-3.5 w-3.5" />
                Ask Genie about this menu
              </button>
            </div>
          </div>
          {menuNotice && (
            <p className="mt-4 border-t border-[var(--border)] pt-3 text-xs text-[var(--muted-foreground)]">
              {menuNotice}
            </p>
          )}
        </section>

        {dishFeedback && (
          <div className="rounded-2xl border border-[var(--primary)]/30 bg-[var(--brand-soft)] px-4 py-3 text-sm font-medium text-[var(--primary)]">
            {dishFeedback}
          </div>
        )}

        {dishError && (
          <div className="rounded-2xl border border-red-300 bg-red-50 p-4 text-sm text-red-950">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
              <div className="space-y-1">
                <p className="font-semibold">Blocked by backend safety rule</p>
                <p className="text-xs leading-relaxed">{dishError}</p>
              </div>
            </div>
          </div>
        )}

        {menuLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="h-36 animate-pulse rounded-2xl border border-[var(--border)] bg-[var(--card)]"
              />
            ))}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {menuDishes.map((dish) => {
              const hasIssues = (dish.dietary_issues?.length ?? 0) > 0;
              return (
                <article
                  key={dish.id}
                  className="tg-surface flex flex-col justify-between rounded-2xl p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-[var(--muted-foreground)]">
                        {dish.id}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-semibold ${
                          dish.veg_type === "veg"
                            ? "bg-emerald-100 text-emerald-900"
                            : dish.veg_type === "egg"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-rose-100 text-rose-900"
                        }`}
                      >
                        {dish.jain_friendly
                          ? "Jain Veg"
                          : dish.veg_type === "veg"
                            ? "Veg"
                            : dish.veg_type === "egg"
                              ? "Egg"
                              : "Non-veg"}
                      </span>
                    </div>

                    <h3 className="font-display text-lg font-semibold leading-snug text-[var(--foreground)]">
                      {dish.name}
                    </h3>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--muted-foreground)]">
                      <span className="font-semibold text-[var(--foreground)]">
                        ₹{dish.price}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {dish.prep_minutes}m prep
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Flame className="h-3 w-3 text-orange-600" />
                        Spice {dish.spice_level}/5
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                        {dish.rating.toFixed(1)}
                      </span>
                    </div>

                    {dish.allergens.length > 0 && (
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Allergens: {dish.allergens.join(", ")}
                      </p>
                    )}

                    {hasIssues && (
                      <p className="rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900">
                        {dish.dietary_issues!.join(" ")}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!selectedRest.is_open || hasIssues}
                    onClick={() => void handleAddDish(dish)}
                    className={`mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold ${
                      selectedRest.is_open && !hasIssues
                        ? "tg-primary-btn"
                        : "cursor-not-allowed bg-[var(--muted)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {!selectedRest.is_open
                      ? "Restaurant closed"
                      : hasIssues
                        ? "Blocked (diet/allergen)"
                        : "Add to basket"}
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Editorial Hero */}
      <section className="relative overflow-hidden rounded-[28px] border border-[#dce6d5] bg-gradient-to-br from-[#faf1da] via-[#f7f7e6] to-[#e0f1db] px-6 py-9 sm:px-9 sm:py-11 lg:px-14 lg:py-14">
        <div className="flex flex-col items-center gap-8 sm:flex-row sm:items-center sm:justify-between lg:gap-12">
          {/* Left column */}
          <div className="min-w-0 flex-1 space-y-5 lg:space-y-6">
            <h1 className="font-display text-4xl font-bold leading-[1.03] tracking-[-0.025em] text-[#133d25] md:text-[50px] lg:text-6xl">
              Find your next
              <br />
              favorite bite.
            </h1>

            <p className="max-w-md text-[15px] leading-relaxed text-[#4b5b4e] sm:text-[17px]">
              Good food starts with a good question. Explore neighborhood menus
              and let your cravings lead.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchCatalog();
                resultsRef.current?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                });
              }}
              className="flex max-w-lg items-center gap-2 rounded-[18px] border border-[#e6eadf] bg-white p-2 shadow-[0_10px_28px_-14px_rgba(19,61,37,0.18)]"
            >
              <Search className="ml-3 h-5 w-5 shrink-0 text-[#1b462c]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Try biryani, Bengaluru, or something spicy"
                className="min-w-0 flex-1 bg-transparent px-2 py-2 text-sm text-[#173d27] placeholder:text-[#7c887d] outline-none sm:text-[15px]"
              />
              <button
                type="submit"
                className="shrink-0 cursor-pointer rounded-xl bg-[#164228] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#10341f] sm:px-6"
              >
                Find food
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1 text-xs font-medium text-[#3b4e40] sm:text-[13px]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-[#1e4b30]" />
                6 cities
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Utensils className="h-4 w-4 text-[#1e4b30]" />
                120 local kitchens
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-4 w-4 text-[#1e4b30]" />
                Menus ready to explore
              </span>
            </div>
          </div>

          {/* Right column: Tangerine starburst medallion */}
          <div className="relative flex h-[230px] w-[230px] shrink-0 items-center justify-center md:h-[280px] md:w-[280px] lg:mr-2 lg:h-[340px] lg:w-[340px]">
            {/* Concentric orbital rings */}
            <div className="absolute inset-0 rounded-full border border-[#d6cfc0]/60" />
            <div className="absolute inset-4 rounded-full border border-[#d9ceb8]/75 lg:inset-5" />

            {/* Soft tangerine glowing orb */}
            <div className="relative grid h-[156px] w-[156px] place-items-center rounded-full border-[8px] border-[#f6e3d5]/90 bg-[radial-gradient(circle_at_55%_42%,#f8c08a_0%,#f09862_58%,#dc7c4b_100%)] shadow-[0_24px_48px_-16px_rgba(204,109,62,0.38)] md:h-[192px] md:w-[192px] lg:h-[232px] lg:w-[232px] lg:border-[10px]">
              <svg
                viewBox="0 0 100 100"
                className="h-12 w-12 text-[#fde3a7] md:h-16 md:w-16 lg:h-20 lg:w-20"
                fill="none"
                aria-hidden="true"
              >
                <g stroke="currentColor" strokeWidth="3.6" strokeLinecap="round">
                  <line x1="50" y1="14" x2="50" y2="86" />
                  <line x1="14" y1="50" x2="86" y2="50" />
                  <line x1="25" y1="25" x2="75" y2="75" />
                  <line x1="75" y1="25" x2="25" y2="75" />
                </g>
              </svg>
            </div>

            {/* Dark green filled sparkle (top-left) */}
            <svg
              viewBox="0 0 40 40"
              className="absolute top-8 left-4 h-8 w-8 -rotate-12 text-[#164228] md:top-12 md:left-5 md:h-10 md:w-10 lg:top-16 lg:left-7 lg:h-11 lg:w-11"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M20 2 L24.2 15.8 L38 20 L24.2 24.2 L20 38 L15.8 24.2 L2 20 L15.8 15.8 Z" />
            </svg>

            {/* Outlined terracotta sparkle (bottom-right) */}
            <svg
              viewBox="0 0 40 40"
              className="absolute right-2 bottom-9 h-8 w-8 rotate-12 text-[#b86f42] md:right-2 md:bottom-11 md:h-10 md:w-10 lg:right-2 lg:bottom-14 lg:h-12 lg:w-12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <path d="M20 2 L24 16 L38 20 L24 24 L20 38 L16 24 L2 20 L16 16 Z" />
            </svg>

            {/* Floating callout card (top-right) */}
            <button
              type="button"
              onClick={() => onOpenChat("What sounds good right now?")}
              className="absolute top-2 right-0 rotate-[1.5deg] cursor-pointer rounded-xl border border-[#ece9df] bg-white px-3 py-1.5 text-left shadow-[0_12px_28px_-12px_rgba(19,61,37,0.16)] transition-transform hover:-translate-y-0.5 hover:rotate-0 md:top-5 md:rounded-2xl md:px-4 md:py-2.5 lg:top-8 lg:-right-2 lg:px-5 lg:py-3"
            >
              <span className="block text-[10px] font-medium text-[#5a695c] md:text-[11px]">
                made for the
              </span>
              <span className="block text-xs font-bold tracking-tight text-[#143d26] md:text-sm lg:text-[15px]">
                what sounds good?
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Time & Weather Contextual Recommendations */}
      {contextual && contextual.recommendations.length > 0 && (
        <section className="tg-surface space-y-3 rounded-3xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-2xl font-semibold">
                Right now in {contextual.city}
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                Meal period:{" "}
                <strong className="capitalize">
                  {contextual.meal_period.replace(/_/g, " ")}
                </strong>{" "}
                ·{" "}
                {contextual.weather ? (
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--foreground)]">
                    {contextual.weather.is_rainy ? (
                      <CloudRain className="h-3.5 w-3.5 text-sky-700" />
                    ) : (
                      <Sun className="h-3.5 w-3.5 text-amber-600" />
                    )}
                    {Math.round(contextual.weather.temperature_c)}°C{" "}
                    {contextual.weather.condition} ({contextual.weather.source})
                  </span>
                ) : (
                  <span>
                    Weather unavailable — time-based picks ({contextual.weather_status})
                  </span>
                )}
              </p>
            </div>
            <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
              Filtered by your diet, allergens & budget
            </span>
          </div>

          {dishFeedback && (
            <div className="rounded-xl bg-[var(--brand-soft)] px-3 py-2 text-xs font-medium text-[var(--primary)]">
              {dishFeedback}
            </div>
          )}
          {dishError && (
            <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-900">
              {dishError}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {contextual.recommendations.map((rec) => (
              <div
                key={rec.dish.id}
                className="flex flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--background)] p-3.5 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                      {rec.restaurant.id} · {rec.eta_minutes}m
                    </span>
                    <span className="font-bold">₹{rec.dish.price}</span>
                  </div>
                  <h3 className="font-display text-base font-semibold leading-snug">
                    {rec.dish.name}
                  </h3>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    {rec.restaurant.name} · est. total ₹{rec.estimated_total_rupees}
                  </p>
                  <p className="text-[11px] text-[var(--primary)]">{rec.reason}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleAddDish(rec.dish)}
                  className="tg-soft-btn mt-3 inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-full py-1.5 text-[11px] font-semibold"
                >
                  <Plus className="h-3 w-3" />
                  Add
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Places Heading & Filters */}
      <section ref={resultsRef} className="space-y-5 scroll-mt-24 pt-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#245437]">
              The neighborhood table
            </p>
            <h2 className="font-display text-4xl font-bold leading-none tracking-[-0.025em] text-[#142c1e] sm:text-[46px]">
              Places worth a look
            </h2>
          </div>
          <p className="pb-1 text-sm font-medium text-[#5f6b60]">
            {loading
              ? "Loading kitchens…"
              : `${restaurants.length} ${restaurants.length === 1 ? "kitchen" : "kitchens"} to explore`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-[26px] border border-[#e6e0d2] bg-[#fcfaf4] px-4 py-3 sm:px-6 sm:py-3.5">
          <span className="mr-1 inline-flex items-center gap-2 text-sm font-medium text-[#4f5d52]">
            <SlidersHorizontal className="h-4 w-4 text-[#4f5d52]" />
            Filter by
          </span>

          <div className="relative">
            <select
              aria-label="Filter by city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="min-w-[144px] cursor-pointer appearance-none rounded-2xl border border-[#e4dfd3] bg-white py-2.5 pr-9 pl-4 text-sm font-medium text-[#1b3826] shadow-[0_1px_2px_rgba(20,44,30,0.04)] outline-none transition-colors hover:border-[#cfc8b6] focus:border-[#164228]"
            >
              <option value="">All cities</option>
              {cities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[#4f5d52]" />
          </div>

          <div className="relative">
            <select
              aria-label="Filter by cuisine"
              value={cuisine}
              onChange={(e) => setCuisine(e.target.value)}
              className="min-w-[156px] cursor-pointer appearance-none rounded-2xl border border-[#e4dfd3] bg-white py-2.5 pr-9 pl-4 text-sm font-medium text-[#1b3826] shadow-[0_1px_2px_rgba(20,44,30,0.04)] outline-none transition-colors hover:border-[#cfc8b6] focus:border-[#164228]"
            >
              <option value="">All cuisines</option>
              {cuisines.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[#4f5d52]" />
          </div>

          <div className="relative">
            <select
              aria-label="Filter by price"
              value={priceBand}
              onChange={(e) => setPriceBand(e.target.value)}
              className="min-w-[144px] cursor-pointer appearance-none rounded-2xl border border-[#e4dfd3] bg-white py-2.5 pr-9 pl-4 text-sm font-medium text-[#1b3826] shadow-[0_1px_2px_rgba(20,44,30,0.04)] outline-none transition-colors hover:border-[#cfc8b6] focus:border-[#164228]"
            >
              <option value="">Any price</option>
              <option value="1">₹ Budget</option>
              <option value="2">₹₹ Moderate</option>
              <option value="3">₹₹₹ Upscale</option>
              <option value="4">₹₹₹₹ Fine dining</option>
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[#4f5d52]" />
          </div>

          <div className="relative">
            <select
              aria-label="Filter by rating"
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              className="min-w-[144px] cursor-pointer appearance-none rounded-2xl border border-[#e4dfd3] bg-white py-2.5 pr-9 pl-4 text-sm font-medium text-[#1b3826] shadow-[0_1px_2px_rgba(20,44,30,0.04)] outline-none transition-colors hover:border-[#cfc8b6] focus:border-[#164228]"
            >
              <option value="">Any rating</option>
              <option value="3.5">3.5+</option>
              <option value="4">4.0+</option>
              <option value="4.5">4.5+</option>
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[#4f5d52]" />
          </div>

          <button
            type="button"
            aria-pressed={openOnly}
            onClick={() => setOpenOnly((prev) => !prev)}
            className={`cursor-pointer rounded-full border px-5 py-2.5 text-sm font-bold shadow-[0_1px_2px_rgba(20,44,30,0.04)] transition-colors ${
              openOnly
                ? "border-[#164228] bg-[#164228] text-white"
                : "border-[#e4dfd3] bg-white text-[#142c1e] hover:border-[#cfc8b6] hover:bg-[#f6f3ea]"
            }`}
          >
            Open now
          </button>
        </div>

        {error && (
          <div className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
            {error}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {restaurants.map((rest) => {
            const accentClass =
              CUISINE_ACCENTS[rest.cuisine] ?? "bg-[var(--secondary)] text-[var(--foreground)]";
            return (
              <button
                key={rest.id}
                type="button"
                onClick={() => void openMenu(rest)}
                className="tg-surface group flex cursor-pointer flex-col overflow-hidden rounded-2xl text-left transition-transform hover:-translate-y-0.5"
              >
                <div
                  className={`flex h-24 items-end justify-between p-4 ${accentClass}`}
                >
                  <div>
                    <span className="font-mono text-[11px] font-bold opacity-75">
                      {rest.id}
                    </span>
                    <p className="font-display text-lg font-semibold leading-tight">
                      {rest.cuisine}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      rest.is_open
                        ? "bg-white/80 text-emerald-900"
                        : "bg-red-900/85 text-white"
                    }`}
                  >
                    {rest.is_open ? "Open" : "Closed"}
                  </span>
                </div>

                <div className="flex flex-1 flex-col justify-between p-4">
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-display text-lg font-semibold leading-snug text-[var(--foreground)] group-hover:text-[var(--primary)]">
                        {rest.name}
                      </h3>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--secondary)] px-2 py-0.5 text-xs font-bold">
                        <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                        {rest.rating.toFixed(1)}
                      </span>
                    </div>
                    <p className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)]">
                      <MapPin className="h-3 w-3" />
                      {rest.city} · {"₹".repeat(rest.price_band)} · {rest.open_hours}
                    </p>
                    {rest.prompt_injection_detected && (
                      <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800">
                        <ShieldAlert className="h-3 w-3" />
                        Injection directive neutralized
                      </p>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-[var(--border)] pt-3 text-xs font-semibold text-[var(--primary)]">
                    <span>Browse 25 dishes</span>
                    <span>→</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
