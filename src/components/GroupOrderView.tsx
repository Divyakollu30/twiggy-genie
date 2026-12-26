import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlock,
  Users,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import type { LiveGroupEventPayload } from "../lib/realtime";
import { CITY_OPTIONS } from "../shared/profile";
import type {
  City,
  Dish,
  GroupOrderDetail,
  OrderPreview,
  Restaurant,
} from "../shared/types";

interface GroupOrderViewProps {
  onRequireAuth: () => void;
  onOrderPlaced?: () => void;
  latestGroupEvent?: LiveGroupEventPayload | null;
}

export function GroupOrderView({
  onRequireAuth,
  onOrderPlaced,
  latestGroupEvent,
}: GroupOrderViewProps) {
  const { user } = useAuth();
  const [groups, setGroups] = useState<GroupOrderDetail[]>([]);
  const [activeGroup, setActiveGroup] = useState<GroupOrderDetail | null>(null);
  const [loading, setLoading] = useState(false);

  const [newGroupName, setNewGroupName] = useState("Friday Team Lunch");
  const [newGroupCity, setNewGroupCity] = useState<City>(
    user?.preferred_city ?? "Bengaluru",
  );
  const [newGroupBudget, setNewGroupBudget] = useState("");
  const [inviteInput, setInviteInput] = useState("");

  // Dish picker state
  const [searchQ, setSearchQ] = useState("");
  const [searchRests, setSearchRests] = useState<Restaurant[]>([]);
  const [selectedRest, setSelectedRest] = useState<Restaurant | null>(null);
  const [menuDishes, setMenuDishes] = useState<Dish[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);

  // Organizer checkout state
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [renewedConfirm, setRenewedConfirm] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadGroups = async (selectId?: string) => {
    if (!user) return;
    setLoading(true);
    try {
      const res = await api.listGroups();
      setGroups(res.groups);
      if (selectId) {
        const found = res.groups.find((g) => g.id === selectId);
        if (found) setActiveGroup(found);
      } else if (activeGroup) {
        const found = res.groups.find((g) => g.id === activeGroup.id);
        if (found) setActiveGroup(found);
      } else if (res.groups[0]) {
        setActiveGroup(res.groups[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load groups.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user) {
      setNewGroupCity(user.preferred_city ?? "Bengaluru");
      void loadGroups();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Apply live SSE group updates immediately
  useEffect(() => {
    if (!latestGroupEvent) return;
    const updated = latestGroupEvent.group;
    setGroups((prev) => {
      const exists = prev.some((g) => g.id === updated.id);
      return exists
        ? prev.map((g) => (g.id === updated.id ? updated : g))
        : [updated, ...prev];
    });
    setActiveGroup((prev) => (prev && prev.id === updated.id ? updated : prev));
  }, [latestGroupEvent]);

  // Search open restaurants in the active group's city
  useEffect(() => {
    if (!activeGroup || activeGroup.status !== "OPEN") return;
    const t = setTimeout(() => {
      void api
        .searchRestaurants({
          q: searchQ.trim() || undefined,
          city: activeGroup.city,
          openOnly: true,
        })
        .then((r) => setSearchRests(r.restaurants.slice(0, 6)))
        .catch(() => {});
    }, 180);
    return () => clearTimeout(t);
  }, [activeGroup?.id, activeGroup?.city, activeGroup?.status, searchQ]);

  if (!user) {
    return (
      <section className="tg-surface mx-auto max-w-lg rounded-3xl p-8 text-center">
        <Users className="mx-auto h-10 w-10 text-[var(--primary)]" />
        <h1 className="mt-4 font-display text-3xl font-semibold">
          Sign in for Group Ordering
        </h1>
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">
          Create a shared basket with an invite code, track each participant&apos;s
          subtotal, and enforce everyone&apos;s dietary and allergen rules on the
          backend.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="tg-primary-btn mt-6 cursor-pointer rounded-full px-6 py-2.5 text-sm font-semibold"
        >
          Sign in / Create account
        </button>
      </section>
    );
  }

  const isOrganizer =
    activeGroup !== null && activeGroup.organizer_user_id === user.id;

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setBusy(true);
    try {
      const created = await api.createGroup({
        name: newGroupName.trim() || "Team Lunch",
        city: newGroupCity,
        budgetRupees: newGroupBudget.trim() ? Number(newGroupBudget) : null,
      });
      setNewGroupBudget("");
      setGroups((prev) => [created, ...prev]);
      setActiveGroup(created);
      setPreview(null);
      setFeedback(
        `Group "${created.name}" created. Share invite code ${created.invite_code} (expires in 24h).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create group.");
    } finally {
      setBusy(false);
    }
  };

  const handleJoinGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteInput.trim()) return;
    setError(null);
    setFeedback(null);
    setBusy(true);
    try {
      const joined = await api.joinGroup(inviteInput.trim().toUpperCase());
      setInviteInput("");
      setGroups((prev) => {
        const exists = prev.some((g) => g.id === joined.id);
        return exists
          ? prev.map((g) => (g.id === joined.id ? joined : g))
          : [joined, ...prev];
      });
      setActiveGroup(joined);
      setPreview(null);
      setFeedback(`Joined "${joined.name}" (${joined.invite_code}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join group.");
    } finally {
      setBusy(false);
    }
  };

  const handleOpenMenu = async (rest: Restaurant) => {
    setSelectedRest(rest);
    setMenuLoading(true);
    try {
      const res = await api.getMenu(rest.id);
      setMenuDishes(res.dishes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load menu.");
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAddItem = async (dish: Dish) => {
    if (!activeGroup) return;
    setError(null);
    setFeedback(null);
    setPreview(null);
    try {
      const updated = await api.addGroupItem(activeGroup.id, {
        dishId: dish.id,
        quantity: 1,
      });
      setActiveGroup(updated);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      setFeedback(`Added ${dish.name} to "${updated.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add dish.");
    }
  };

  const handleUpdateQty = async (itemId: string, nextQty: number) => {
    if (!activeGroup) return;
    setError(null);
    setPreview(null);
    try {
      const updated = await api.updateGroupItem(activeGroup.id, itemId, nextQty);
      setActiveGroup(updated);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update item.");
    }
  };

  const handleToggleLock = async () => {
    if (!activeGroup) return;
    setError(null);
    setFeedback(null);
    setPreview(null);
    try {
      const locked = activeGroup.status === "OPEN";
      const updated = await api.lockGroup(activeGroup.id, locked);
      setActiveGroup(updated);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      setFeedback(
        locked
          ? "Group cart locked. Ready for organizer preview and placement."
          : "Group cart unlocked so participants can edit items.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not toggle lock.");
    }
  };

  const handlePreview = async () => {
    if (!activeGroup) return;
    setBusy(true);
    setError(null);
    setRenewedConfirm(false);
    try {
      const p = await api.previewGroupOrder(activeGroup.id);
      setPreview(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed.");
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async () => {
    if (!activeGroup || !preview) return;
    if (preview.requires_renewed_confirmation && !renewedConfirm) {
      setError(
        "Group total exceeds ₹2,000. Check the renewed confirmation box before placing.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.placeGroupOrder(activeGroup.id, {
        confirmationId: preview.confirmation_id,
        explicitConfirm: true,
        renewedBudgetConfirm: preview.requires_renewed_confirmation
          ? renewedConfirm
          : false,
      });
      setActiveGroup(res.group);
      setGroups((prev) =>
        prev.map((g) => (g.id === res.group.id ? res.group : g)),
      );
      setPreview(null);
      setRenewedConfirm(false);
      setFeedback(
        `Group order ${res.order.id} placed! Total ₹${res.order.total_rupees}, ETA ${res.order.eta_minutes}m.`,
      );
      onOrderPlaced?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Placement failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInvite = (code: string) => {
    void navigator.clipboard.writeText(code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1600);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold sm:text-4xl">
            Group Ordering
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Shared baskets with invite codes, per-participant dietary/allergen
            enforcement, live SSE updates, and organizer-controlled checkout.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadGroups()}
          className="tg-soft-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {feedback && (
        <div className="rounded-2xl border border-[var(--primary)]/30 bg-[var(--brand-soft)] px-4 py-3 text-sm font-medium text-[var(--primary)]">
          {feedback}
        </div>
      )}
      {error && (
        <div className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
          {error}
        </div>
      )}

      {/* Create or Join */}
      <div className="grid gap-4 md:grid-cols-2">
        <form
          onSubmit={handleCreateGroup}
          className="tg-surface space-y-3 rounded-3xl p-5"
        >
          <h2 className="font-display text-xl font-semibold">
            Start a new group order
          </h2>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="Group name"
              className="min-w-44 flex-1 rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
            />
            <select
              value={newGroupCity}
              onChange={(e) => setNewGroupCity(e.target.value as City)}
              className="rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
            >
              {CITY_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              value={newGroupBudget}
              onChange={(e) => setNewGroupBudget(e.target.value)}
              placeholder="Budget ₹ (opt)"
              className="w-32 rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
            />
            <button
              type="submit"
              disabled={busy}
              className="tg-primary-btn cursor-pointer rounded-full px-4 py-2 text-xs font-semibold"
            >
              Create group
            </button>
          </div>
        </form>

        <form
          onSubmit={handleJoinGroup}
          className="tg-surface space-y-3 rounded-3xl p-5"
        >
          <h2 className="font-display text-xl font-semibold">
            Join with an invite code
          </h2>
          <div className="flex gap-2">
            <input
              type="text"
              value={inviteInput}
              onChange={(e) => setInviteInput(e.target.value)}
              placeholder="e.g. TG-AB12CD"
              className="flex-1 rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 font-mono text-sm uppercase outline-none focus:border-[var(--primary)]"
            />
            <button
              type="submit"
              disabled={busy || !inviteInput.trim()}
              className="tg-soft-btn cursor-pointer rounded-full px-4 py-2 text-xs font-semibold"
            >
              Join
            </button>
          </div>
        </form>
      </div>

      {/* Group Selector + Active Group Detail */}
      <div className="grid gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="tg-surface space-y-2 rounded-3xl p-4">
          <p className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
            Your groups ({groups.length})
          </p>
          {groups.length === 0 ? (
            <p className="px-1 py-4 text-xs text-[var(--muted-foreground)]">
              No group orders yet. Create one or enter an invite code above.
            </p>
          ) : (
            groups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => {
                  setActiveGroup(g);
                  setPreview(null);
                  setSelectedRest(null);
                  setMenuDishes([]);
                }}
                className={`w-full cursor-pointer rounded-2xl p-3 text-left transition-colors ${
                  activeGroup?.id === g.id
                    ? "bg-[var(--brand-soft)] text-[var(--primary)]"
                    : "hover:bg-[var(--secondary)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold">{g.name}</span>
                  <span className="rounded-full bg-white/70 px-2 py-0.5 text-[10px] font-bold">
                    {g.status}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[11px] text-[var(--muted-foreground)]">
                  {g.invite_code} · ₹{g.total_rupees}
                </p>
              </button>
            ))
          )}
        </aside>

        {activeGroup && (
          <div className="space-y-5">
            {/* Active Header & Participants */}
            <section className="tg-surface space-y-4 rounded-3xl p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                    <span className="font-mono font-bold text-[var(--primary)]">
                      {activeGroup.invite_code}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyInvite(activeGroup.invite_code)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--secondary)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--foreground)]"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedCode ? "Copied" : "Copy"}
                    </button>
                    <span>·</span>
                    <span>{activeGroup.city}</span>
                    <span>·</span>
                    <span>
                      {activeGroup.invite_expired
                        ? "Invite expired"
                        : `Expires ${new Date(activeGroup.invite_expires_at).toLocaleString("en-IN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}
                    </span>
                  </div>
                  <h2 className="mt-1 font-display text-2xl font-semibold">
                    {activeGroup.name}
                  </h2>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Delivering to {activeGroup.delivery_address}
                    {activeGroup.budget_rupees != null
                      ? ` · Organizer budget cap: ₹${activeGroup.budget_rupees}`
                      : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-bold ${
                      activeGroup.status === "ORDERED"
                        ? "bg-emerald-100 text-emerald-900"
                        : activeGroup.status === "LOCKED"
                          ? "bg-amber-100 text-amber-900"
                          : "bg-[var(--brand-soft)] text-[var(--primary)]"
                    }`}
                  >
                    {activeGroup.status}
                  </span>
                  {isOrganizer &&
                    (activeGroup.status === "OPEN" ||
                      activeGroup.status === "LOCKED") && (
                      <button
                        type="button"
                        onClick={() => void handleToggleLock()}
                        className="tg-soft-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold"
                      >
                        {activeGroup.status === "OPEN" ? (
                          <>
                            <Lock className="h-3.5 w-3.5" />
                            Lock cart
                          </>
                        ) : (
                          <>
                            <Unlock className="h-3.5 w-3.5" />
                            Unlock cart
                          </>
                        )}
                      </button>
                    )}
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {activeGroup.members.map((m) => (
                  <div
                    key={m.user_id}
                    className="rounded-2xl border border-[var(--border)] bg-[var(--background)] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{m.display_name}</span>
                      <span className="text-[10px] font-bold uppercase text-[var(--primary)]">
                        {m.role}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                      Diet: {m.diet_preference ?? "any"} · Allergens:{" "}
                      {m.allergens.length > 0 ? m.allergens.join(", ") : "none"}
                    </p>
                    <p className="mt-1 font-semibold">
                      {m.item_count} item(s) · ₹{m.subtotal_rupees}
                    </p>
                  </div>
                ))}
              </div>

              {activeGroup.dietary_warnings.length > 0 && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <p className="inline-flex items-center gap-1 font-bold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Participant safety checks
                  </p>
                  <ul className="mt-1 list-disc pl-4">
                    {activeGroup.dietary_warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {activeGroup.linked_order_id && (
                <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-3 text-xs font-semibold text-emerald-950">
                  <CheckCircle2 className="mr-1 inline h-4 w-4 text-emerald-700" />
                  Placed as order {activeGroup.linked_order_id}. Track it live in
                  the Orders tab.
                </div>
              )}
            </section>

            {/* Shared Cart + Organizer Checkout */}
            <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
              <section className="tg-surface space-y-3 rounded-3xl p-5">
                <h3 className="font-display text-xl font-semibold">
                  Shared cart ({activeGroup.items.length} line item(s))
                </h3>
                {activeGroup.items.length === 0 ? (
                  <p className="py-4 text-xs text-[var(--muted-foreground)]">
                    No dishes added yet. Use the menu picker below to add your
                    items — your personal diet and allergen rules are strictly
                    enforced.
                  </p>
                ) : (
                  activeGroup.items.map((item) => {
                    const canEdit =
                      activeGroup.status === "OPEN" &&
                      (item.user_id === user.id || isOrganizer);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--background)] p-3 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="font-semibold">
                            {item.dish_name}{" "}
                            <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                              ({item.dish_id})
                            </span>
                          </p>
                          <p className="text-[var(--muted-foreground)]">
                            Added by <strong>{item.member_name}</strong> ·{" "}
                            {item.restaurant_name} · ₹{item.unit_price} each
                          </p>
                          {item.dietary_issues.length > 0 && (
                            <p className="font-semibold text-red-700">
                              {item.dietary_issues.join(" ")}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {canEdit ? (
                            <div className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--card)]">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleUpdateQty(item.id, item.quantity - 1)
                                }
                                className="cursor-pointer p-1.5"
                                aria-label="Decrease"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <span className="min-w-5 text-center font-bold">
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleUpdateQty(item.id, item.quantity + 1)
                                }
                                className="cursor-pointer p-1.5"
                                aria-label="Increase"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            </div>
                          ) : (
                            <span className="font-semibold">
                              ×{item.quantity}
                            </span>
                          )}
                          <span className="min-w-12 text-right font-bold">
                            ₹{item.line_total}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </section>

              <aside className="tg-surface h-fit space-y-3 rounded-3xl p-5 text-sm">
                <h3 className="font-display text-xl font-semibold">
                  Combined total
                </h3>
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[var(--muted-foreground)]">Subtotal</span>
                    <span>₹{activeGroup.subtotal_rupees}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--muted-foreground)]">
                      Delivery fee
                    </span>
                    <span>
                      {activeGroup.delivery_fee_rupees === 0
                        ? "Free"
                        : `₹${activeGroup.delivery_fee_rupees}`}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--muted-foreground)]">
                      Taxes (5%)
                    </span>
                    <span>₹{activeGroup.taxes_rupees}</span>
                  </div>
                  <div className="flex justify-between border-t border-[var(--border)] pt-2 text-base font-bold">
                    <span>Total</span>
                    <span>₹{activeGroup.total_rupees}</span>
                  </div>
                </div>

                {activeGroup.eta && (
                  <p className="inline-flex items-center gap-1 text-xs font-medium text-[var(--primary)]">
                    <Clock className="h-3.5 w-3.5" />
                    ETA {activeGroup.eta.total_minutes}m (
                    {activeGroup.eta.distance_km} km Haversine)
                  </p>
                )}

                {activeGroup.budget_warning && (
                  <p className="rounded-xl border border-red-200 bg-red-50 p-2.5 text-xs font-medium text-red-900">
                    {activeGroup.budget_warning}
                  </p>
                )}

                {activeGroup.requires_renewed_confirmation && (
                  <p className="rounded-xl bg-amber-50 p-2.5 text-xs font-medium text-amber-950">
                    Exceeds ₹2,000 — renewed explicit confirmation required.
                  </p>
                )}

                {isOrganizer &&
                  activeGroup.status !== "ORDERED" &&
                  activeGroup.status !== "CANCELLED" &&
                  activeGroup.items.length > 0 && (
                    <div className="pt-1">
                      {!preview ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handlePreview()}
                          className="tg-primary-btn w-full cursor-pointer rounded-full px-4 py-2.5 text-xs font-semibold"
                        >
                          {busy ? "Preparing preview…" : "Preview group order"}
                        </button>
                      ) : (
                        <div className="space-y-2.5 rounded-2xl border border-[var(--primary)]/35 bg-[var(--brand-soft)]/50 p-3 text-xs">
                          <p className="font-mono font-bold text-[var(--primary)]">
                            {preview.confirmation_id} · ₹{preview.total_rupees}
                          </p>
                          {preview.requires_renewed_confirmation && (
                            <label className="flex cursor-pointer items-start gap-2 font-semibold text-amber-950">
                              <input
                                type="checkbox"
                                checked={renewedConfirm}
                                onChange={(e) =>
                                  setRenewedConfirm(e.target.checked)
                                }
                                className="mt-0.5 accent-[var(--primary)]"
                              />
                              I explicitly re-confirm placing this group order
                              over ₹2,000.
                            </label>
                          )}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handlePlace()}
                              className="tg-primary-btn flex-1 cursor-pointer rounded-full px-3 py-2 font-semibold"
                            >
                              {busy ? "Placing…" : "Confirm & Place"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setPreview(null)}
                              className="tg-soft-btn cursor-pointer rounded-full px-3 py-2 font-semibold"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                {!isOrganizer && activeGroup.status !== "ORDERED" && (
                  <p className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--primary)]" />
                    Only the organizer can lock and place the final group order.
                  </p>
                )}
              </aside>
            </div>

            {/* Menu Picker for Active Open Group */}
            {activeGroup.status === "OPEN" && (
              <section className="tg-surface space-y-4 rounded-3xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="font-display text-xl font-semibold">
                    Add dishes from open {activeGroup.city} restaurants
                  </h3>
                  <div className="relative w-full max-w-xs">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
                    <input
                      type="text"
                      value={searchQ}
                      onChange={(e) => setSearchQ(e.target.value)}
                      placeholder="Search restaurant or dish…"
                      className="w-full rounded-full border border-[var(--input)] bg-[var(--background)] py-1.5 pr-3 pl-8 text-xs outline-none focus:border-[var(--primary)]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {searchRests.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => void handleOpenMenu(r)}
                      className={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        selectedRest?.id === r.id
                          ? "border-[var(--primary)] bg-[var(--brand-soft)] text-[var(--primary)]"
                          : "border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]"
                      }`}
                    >
                      {r.name} ({r.cuisine})
                    </button>
                  ))}
                </div>

                {menuLoading && (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Loading menu…
                  </p>
                )}
                {!menuLoading && selectedRest && (
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {menuDishes.slice(0, 9).map((d) => {
                      const blocked = (d.dietary_issues?.length ?? 0) > 0;
                      return (
                        <div
                          key={d.id}
                          className="flex flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--background)] p-3 text-xs"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold">{d.name}</span>
                              <span className="font-bold">₹{d.price}</span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                              {d.jain_friendly ? "Jain Veg" : d.veg_type} ·{" "}
                              {d.allergens.length > 0
                                ? `Allergens: ${d.allergens.join(", ")}`
                                : "No listed allergens"}
                            </p>
                            {blocked && (
                              <p className="mt-1 text-[11px] font-semibold text-red-700">
                                Blocked for your profile
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={blocked}
                            onClick={() => void handleAddItem(d)}
                            className={`mt-2.5 inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-full py-1.5 text-[11px] font-semibold ${
                              blocked
                                ? "cursor-not-allowed bg-[var(--muted)] text-[var(--muted-foreground)]"
                                : "tg-primary-btn"
                            }`}
                          >
                            <Plus className="h-3 w-3" />
                            {blocked ? "Safety blocked" : "Add to group"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
