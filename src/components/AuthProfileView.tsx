import { useEffect, useState } from "react";
import {
  AlertTriangle,
  LogOut,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import {
  ALLERGEN_OPTIONS,
  CITY_OPTIONS,
  DIET_OPTIONS,
} from "../shared/profile";
import type {
  Allergen,
  CartRevalidationResult,
  City,
  DietPreference,
  PreferenceMemory,
} from "../shared/types";

interface AuthProfileViewProps {
  onOrderUsual?: () => void;
}

export function AuthProfileView({ onOrderUsual }: AuthProfileViewProps) {
  const {
    user,
    login,
    loginWithGoogle,
    register,
    logout,
    setUser,
    setCart,
    refreshCart,
  } = useAuth();

  // Auth state
  const [mode, setMode] = useState<"login" | "register">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState<City>("Bengaluru");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Profile form state
  const [displayName, setDisplayName] = useState("");
  const [diet, setDiet] = useState<DietPreference | "">("");
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [preferredCity, setPreferredCity] = useState<City>("Bengaluru");
  const [budget, setBudget] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryLat, setDeliveryLat] = useState("");
  const [deliveryLng, setDeliveryLng] = useState("");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [revalidation, setRevalidation] =
    useState<CartRevalidationResult | null>(null);
  const [memory, setMemory] = useState<PreferenceMemory | null>(null);
  const [memCuisine, setMemCuisine] = useState("");
  const [memBudget, setMemBudget] = useState("");
  const [memSpice, setMemSpice] = useState<"" | "mild" | "medium" | "spicy">("");
  const [memNotes, setMemNotes] = useState("");
  const [memBusy, setMemBusy] = useState(false);

  const syncMemoryFields = (m: PreferenceMemory | null) => {
    setMemory(m);
    setMemCuisine(m?.preferred_cuisine_override ?? "");
    setMemBudget(
      m?.preferred_budget_override != null
        ? String(m.preferred_budget_override)
        : "",
    );
    setMemSpice(m?.spice_preference ?? "");
    setMemNotes(m?.user_notes ?? "");
  };

  useEffect(() => {
    if (user) {
      setDisplayName(user.display_name ?? "");
      setDiet(user.diet_preference ?? "");
      setAllergens(user.allergens ?? []);
      setPreferredCity(user.preferred_city ?? "Bengaluru");
      setBudget(user.budget_rupees != null ? String(user.budget_rupees) : "");
      setDeliveryAddress(user.delivery_address ?? "");
      setDeliveryLat(user.delivery_lat != null ? String(user.delivery_lat) : "");
      setDeliveryLng(user.delivery_lng != null ? String(user.delivery_lng) : "");
      void api
        .getPreferenceMemory()
        .then(syncMemoryFields)
        .catch(() => syncMemoryFields(null));
    } else {
      syncMemoryFields(null);
      setRevalidation(null);
    }
  }, [user]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      if (mode === "login") {
        await login(email, password);
      } else {
        await register({
          email,
          password,
          display_name: name,
          preferred_city: city,
        });
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Google sign-in failed.",
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const toggleAllergen = (value: Allergen) => {
    setAllergens((prev) =>
      prev.includes(value) ? prev.filter((a) => a !== value) : [...prev, value],
    );
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const res = await api.updateProfile({
        display_name: displayName.trim() || null,
        diet_preference: diet ? (diet as DietPreference) : null,
        allergens,
        preferred_city: preferredCity,
        budget_rupees: budget.trim() ? Number(budget) : null,
        delivery_address: deliveryAddress.trim() || null,
        delivery_lat: deliveryLat.trim() ? Number(deliveryLat) : null,
        delivery_lng: deliveryLng.trim() ? Number(deliveryLng) : null,
      });
      setUser(res.user);
      setRevalidation(res.cart_revalidation);
      await refreshCart();
      setSaveMessage(
        res.cart_revalidation.safe
          ? "Profile saved. Genie AI and MCP tools now enforce these dietary, allergen, city, and budget preferences."
          : "Profile saved. Some existing cart items conflict with your updated rules — review or remove them below.",
      );
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Could not save profile.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveUnsafeItems = async () => {
    try {
      const res = await api.removeUnsafeCartItems();
      setCart(res.cart);
      setRevalidation(res.revalidation);
      setSaveMessage("Removed conflicting items from your basket.");
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Could not remove unsafe items.",
      );
    }
  };

  const handleSaveMemory = async () => {
    setMemBusy(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const updated = await api.updatePreferenceMemory({
        preferred_cuisine_override: memCuisine.trim() || null,
        preferred_budget_override: memBudget.trim() ? Number(memBudget) : null,
        spice_preference: memSpice || null,
        user_notes: memNotes.trim() || null,
      });
      syncMemoryFields(updated);
      setSaveMessage("Taste memory updated. Explicit dietary & allergen rules still take strict priority.");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not update taste memory.");
    } finally {
      setMemBusy(false);
    }
  };

  const handleClearMemory = async () => {
    setMemBusy(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const cleared = await api.clearPreferenceMemory();
      syncMemoryFields(cleared);
      setSaveMessage("Taste memory cleared. Past orders will no longer steer suggestions.");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not clear taste memory.");
    } finally {
      setMemBusy(false);
    }
  };

  if (!user) {
    return (
      <section className="tg-surface mx-auto max-w-md rounded-3xl p-8">
        <h1 className="font-display text-3xl font-semibold">
          {mode === "login" ? "Welcome back" : "Create your account"}
        </h1>
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">
          Passwords are hashed with scrypt and sessions are signed with HS256
          JWTs. Your carts, orders, and chats stay strictly private.
        </p>

        <div className="mt-5 grid grid-cols-2 rounded-full bg-[var(--secondary)] p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setAuthError(null);
            }}
            className={`cursor-pointer rounded-full py-2 ${
              mode === "register"
                ? "bg-[var(--card)] text-[var(--primary)] shadow-xs"
                : "text-[var(--muted-foreground)]"
            }`}
          >
            Create account
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setAuthError(null);
            }}
            className={`cursor-pointer rounded-full py-2 ${
              mode === "login"
                ? "bg-[var(--card)] text-[var(--primary)] shadow-xs"
                : "text-[var(--muted-foreground)]"
            }`}
          >
            Sign in
          </button>
        </div>

        <form onSubmit={handleAuthSubmit} className="mt-5 space-y-3">
          {mode === "register" && (
            <>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Display name"
                className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
              <select
                value={city}
                onChange={(e) => setCity(e.target.value as City)}
                className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              >
                {CITY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    Default city: {c}
                  </option>
                ))}
              </select>
            </>
          )}
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
          />
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 6 characters)"
            className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
          />

          {authError && (
            <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900">
              {authError}
            </div>
          )}

          <button
            type="submit"
            disabled={authBusy}
            className="tg-primary-btn w-full cursor-pointer rounded-full py-2.5 text-sm font-semibold"
          >
            {authBusy
              ? "Please wait…"
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <div className="my-4 flex items-center gap-3 text-xs text-[var(--muted-foreground)]">
          <span className="h-px flex-1 bg-[var(--border)]" />
          <span>or</span>
          <span className="h-px flex-1 bg-[var(--border)]" />
        </div>

        <button
          type="button"
          disabled={authBusy}
          onClick={() => void handleGoogleSignIn()}
          className="tg-soft-btn w-full cursor-pointer rounded-full py-2.5 text-sm font-semibold"
        >
          Continue with Google
        </button>
      </section>
    );
  }

  return (
    <section className="tg-surface mx-auto max-w-2xl space-y-6 rounded-3xl p-6 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold">Your Profile</h1>
          <p className="text-sm text-[var(--muted-foreground)]">{user.email}</p>
        </div>
        <button
          type="button"
          onClick={logout}
          className="tg-soft-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </div>

      {saveMessage && (
        <div className="rounded-2xl border border-[var(--primary)]/30 bg-[var(--brand-soft)] px-4 py-3 text-xs font-medium text-[var(--primary)]">
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-900">
          {saveError}
        </div>
      )}
      {revalidation && !revalidation.safe && revalidation.blocked_items.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <p className="inline-flex items-center gap-1.5 font-bold">
            <AlertTriangle className="h-4 w-4 text-amber-700" />
            Basket items conflict with your updated profile
          </p>
          <ul className="list-disc space-y-0.5 pl-4">
            {revalidation.blocked_items.map((item) => (
              <li key={item.dish_id}>
                <strong>{item.dish_name}</strong>: {item.issues.join(" ")}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => void handleRemoveUnsafeItems()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-amber-800 px-3.5 py-1.5 font-semibold text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove unsafe items
          </button>
        </div>
      )}

      <form onSubmit={handleSaveProfile} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-semibold">
            <span>Display name</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm font-normal outline-none focus:border-[var(--primary)]"
            />
          </label>
          <label className="space-y-1 text-xs font-semibold">
            <span>Preferred city</span>
            <select
              value={preferredCity}
              onChange={(e) => setPreferredCity(e.target.value as City)}
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm font-normal outline-none focus:border-[var(--primary)]"
            >
              {CITY_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-semibold">
            <span>Diet preference</span>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as DietPreference | "")}
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm font-normal outline-none focus:border-[var(--primary)]"
            >
              <option value="">No restriction</option>
              {DIET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-semibold">
            <span>Default budget (₹)</span>
            <input
              type="number"
              min={0}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="e.g. 500"
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm font-normal outline-none focus:border-[var(--primary)]"
            />
          </label>
        </div>

        <div className="space-y-2">
          <span className="text-xs font-semibold">Excluded allergens</span>
          <div className="flex flex-wrap gap-2">
            {ALLERGEN_OPTIONS.map((opt) => {
              const selected = allergens.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => toggleAllergen(opt.value)}
                  className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                    selected
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <label className="space-y-1 text-xs font-semibold">
            <span>Default delivery address</span>
            <input
              type="text"
              value={deliveryAddress}
              onChange={(e) => setDeliveryAddress(e.target.value)}
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm font-normal outline-none focus:border-[var(--primary)]"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs font-semibold">
              <span>Latitude</span>
              <input
                type="number"
                step="0.0001"
                value={deliveryLat}
                onChange={(e) => setDeliveryLat(e.target.value)}
                className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-xs font-normal outline-none focus:border-[var(--primary)]"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold">
              <span>Longitude</span>
              <input
                type="number"
                step="0.0001"
                value={deliveryLng}
                onChange={(e) => setDeliveryLng(e.target.value)}
                className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-xs font-normal outline-none focus:border-[var(--primary)]"
              />
            </label>
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="tg-primary-btn inline-flex cursor-pointer items-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold"
        >
          <Save className="h-4 w-4" />
          {saving ? "Saving…" : "Save preferences"}
        </button>
      </form>

      {/* Preference Memory (derived from real past orders) */}
      <div className="space-y-4 border-t border-[var(--border)] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="inline-flex items-center gap-2 font-display text-2xl font-semibold">
              <Sparkles className="h-5 w-5 text-[var(--primary)]" />
              Your Taste Memory
            </h2>
            <p className="text-xs text-[var(--muted-foreground)]">
              Derived automatically from your real past orders and re-checked
              against your current diet & allergen profile.
            </p>
          </div>
        <div className="flex flex-wrap items-center gap-2">
          {memory && memory.order_count > 0 && onOrderUsual && (
            <button
              type="button"
              onClick={onOrderUsual}
              className="tg-soft-btn cursor-pointer rounded-full px-4 py-2 text-xs font-semibold"
            >
              Order my usual
            </button>
          )}
          <button
            type="button"
            disabled={memBusy}
            onClick={() => void handleClearMemory()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 text-xs font-semibold text-[var(--muted-foreground)] hover:text-red-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear memory
          </button>
        </div>
        </div>

        {/* User-editable taste preferences (never override dietary/allergen safety) */}
        <div className="grid gap-3 rounded-2xl border border-[var(--border)] bg-[var(--background)] p-4 text-xs sm:grid-cols-3">
          <label className="space-y-1 font-semibold">
            <span>Preferred cuisine</span>
            <input
              type="text"
              value={memCuisine}
              onChange={(e) => setMemCuisine(e.target.value)}
              placeholder="e.g. South Indian"
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--card)] px-3 py-1.5 font-normal outline-none focus:border-[var(--primary)]"
            />
          </label>
          <label className="space-y-1 font-semibold">
            <span>Usual budget (₹)</span>
            <input
              type="number"
              min={0}
              value={memBudget}
              onChange={(e) => setMemBudget(e.target.value)}
              placeholder="e.g. 400"
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--card)] px-3 py-1.5 font-normal outline-none focus:border-[var(--primary)]"
            />
          </label>
          <label className="space-y-1 font-semibold">
            <span>Spice preference</span>
            <select
              value={memSpice}
              onChange={(e) =>
                setMemSpice(e.target.value as "" | "mild" | "medium" | "spicy")
              }
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--card)] px-3 py-1.5 font-normal outline-none focus:border-[var(--primary)]"
            >
              <option value="">No preference</option>
              <option value="mild">Mild</option>
              <option value="medium">Medium</option>
              <option value="spicy">Spicy</option>
            </select>
          </label>
          <label className="space-y-1 font-semibold sm:col-span-3">
            <span>Personal taste note</span>
            <input
              type="text"
              value={memNotes}
              onChange={(e) => setMemNotes(e.target.value)}
              placeholder="e.g. Prefer lighter dinners on weekdays"
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--card)] px-3 py-1.5 font-normal outline-none focus:border-[var(--primary)]"
            />
          </label>
          <div className="sm:col-span-3 flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--muted-foreground)]">
              Notes guide suggestions only and never override diet or allergen rules.
            </span>
            <button
              type="button"
              disabled={memBusy}
              onClick={() => void handleSaveMemory()}
              className="tg-soft-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold"
            >
              <Save className="h-3.5 w-3.5" />
              Save memory
            </button>
          </div>
        </div>

        {!memory || memory.order_count === 0 ? (
          <p className="rounded-2xl bg-[var(--secondary)]/60 p-4 text-xs text-[var(--muted-foreground)]">
            No learned order history yet. Place an order and Genie will remember your
            favorite restaurants, cuisines, dishes, and typical budget.
          </p>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-2xl bg-[var(--secondary)]/70 p-3">
                <p className="text-[var(--muted-foreground)]">Orders learned</p>
                <p className="font-display text-xl font-semibold">
                  {memory.order_count}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--secondary)]/70 p-3">
                <p className="text-[var(--muted-foreground)]">Typical budget</p>
                <p className="font-display text-xl font-semibold">
                  {memory.typical_budget_rupees != null
                    ? `₹${memory.typical_budget_rupees}`
                    : "—"}
                </p>
              </div>
              <div className="rounded-2xl bg-[var(--secondary)]/70 p-3">
                <p className="text-[var(--muted-foreground)]">Top cuisine</p>
                <p className="font-display text-xl font-semibold">
                  {memory.preferred_cuisine_override ??
                    memory.favorite_cuisines[0]?.cuisine ??
                    "—"}
                </p>
              </div>
            </div>

            {memory.frequent_dishes.length > 0 && (
              <div className="space-y-1.5">
                <p className="font-semibold text-[var(--foreground)]">
                  Frequent dishes
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {memory.frequent_dishes.slice(0, 6).map((d) => (
                    <div
                      key={d.dish_id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{d.dish_name}</p>
                        <p className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {d.restaurant_name} · ordered {d.total_quantity}×
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          d.safe_for_current_profile
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-red-100 text-red-900"
                        }`}
                      >
                        {d.safe_for_current_profile ? "Safe" : "Blocked now"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
