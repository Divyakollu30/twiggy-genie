import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  MapPin,
  Minus,
  Plus,
  Radio,
  RefreshCw,
  ShoppingBag,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import type { LiveOrderEventPayload, RealtimeStatus } from "../lib/realtime";
import { CITY_DEFAULT_COORDS } from "../shared/ordering";
import type { City, OrderPreview, OrderRecord } from "../shared/types";

interface CartOrdersViewProps {
  onRequireAuth: () => void;
  onExplore: () => void;
  realtimeStatus?: RealtimeStatus;
  latestOrderEvent?: LiveOrderEventPayload | null;
}

const PROGRESS_LABELS = [
  "Placed",
  "Accepted",
  "Preparing",
  "Out for delivery",
  "Delivered",
];

export function CartOrdersView({
  onRequireAuth,
  onExplore,
  realtimeStatus = "closed",
  latestOrderEvent,
}: CartOrdersViewProps) {
  const { user, cart, setCart, refreshCart } = useAuth();
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);

  const [address, setAddress] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [renewedConfirm, setRenewedConfirm] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (cart) {
      setAddress(cart.delivery_address);
      setLat(String(cart.delivery_lat));
      setLng(String(cart.delivery_lng));
    }
  }, [cart]);

  const loadOrders = async () => {
    if (!user) return;
    setOrdersLoading(true);
    try {
      const res = await api.listOrders();
      setOrders(res.orders);
    } catch {
      // handled silently if empty
    } finally {
      setOrdersLoading(false);
    }
  };

  useEffect(() => {
    void loadOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Live SSE updates patch order list immediately with zero polling
  useEffect(() => {
    if (!latestOrderEvent) return;
    const incoming = latestOrderEvent.order;
    setOrders((prev) => {
      const idx = prev.findIndex((o) => o.id === incoming.id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, [latestOrderEvent]);

  if (!user) {
    return (
      <section className="tg-surface mx-auto max-w-lg rounded-3xl p-8 text-center">
        <ShoppingBag className="mx-auto h-10 w-10 text-[var(--primary)]" />
        <h1 className="mt-4 font-display text-3xl font-semibold">
          Sign in to view your basket & orders
        </h1>
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">
          Carts, previews, and live SSE order tracking are stored persistently
          and isolated strictly to your account.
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

  const handleQty = async (dishId: string, nextQty: number) => {
    setError(null);
    setPreview(null);
    try {
      const next = await api.updateCartItem(dishId, nextQty);
      setCart(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update quantity.");
    }
  };

  const handleRemoveUnsafe = async () => {
    setError(null);
    setPreview(null);
    try {
      const res = await api.removeUnsafeCartItems();
      setCart(res.cart);
      setFeedback(
        res.revalidation.removed_items.length > 0
          ? `Removed ${res.revalidation.removed_items.length} conflicting item(s) from your basket.`
          : "All items in your basket match your current preferences.",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not remove unsafe items.",
      );
    }
  };

  const handleSaveAddress = async () => {
    setError(null);
    setFeedback(null);
    setPreview(null);
    try {
      const next = await api.setCartAddress({
        address,
        lat: Number(lat),
        lng: Number(lng),
      });
      setCart(next);
      setFeedback("Delivery location updated. Distance-based ETA recalculated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid address.");
    }
  };

  const handleCityQuickFill = async (city: City) => {
    const def = CITY_DEFAULT_COORDS[city];
    setAddress(def.address);
    setLat(String(def.lat));
    setLng(String(def.lng));
    setPreview(null);
    try {
      const next = await api.setCartAddress({
        address: def.address,
        lat: def.lat,
        lng: def.lng,
        city,
      });
      setCart(next);
      setFeedback(`ETA recalculated for ${city} coordinates.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update location.");
    }
  };

  const handlePreviewOrder = async () => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    setRenewedConfirm(false);
    try {
      const res = await api.previewOrder({
        deliveryAddress: address,
        deliveryLat: Number(lat),
        deliveryLng: Number(lng),
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create preview.");
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceOrder = async () => {
    if (!preview) return;
    if (preview.requires_renewed_confirmation && !renewedConfirm) {
      setError(
        "Orders over ₹2,000 require checking the renewed confirmation box.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const placed = await api.placeOrder({
        confirmationId: preview.confirmation_id,
        explicitConfirm: true,
        renewedBudgetConfirm: preview.requires_renewed_confirmation
          ? renewedConfirm
          : false,
      });
      setPreview(null);
      setRenewedConfirm(false);
      setFeedback(
        `Order ${placed.id} (${placed.status})! ETA ~${placed.eta_minutes} mins.`,
      );
      await refreshCart();
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Order placement failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceOrder = async (orderId: string) => {
    setError(null);
    try {
      const updated = await api.advanceOrder(orderId);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setFeedback(
        `Order ${orderId} transitioned to ${updated.status.replace(/_/g, " ")}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not advance order.");
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setError(null);
    try {
      await api.cancelOrder(orderId, "Cancelled by user from Orders page");
      setFeedback(`Order ${orderId} has been cancelled.`);
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancellation failed.");
    }
  };

  const items = cart?.items ?? [];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold sm:text-4xl">
            Basket & Orders
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Persistent basket, distance-based ETA, and live 5-state order
            tracking (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY →
            DELIVERED).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${
              realtimeStatus === "connected"
                ? "bg-emerald-100 text-emerald-900"
                : realtimeStatus === "reconnecting" ||
                    realtimeStatus === "connecting"
                  ? "bg-amber-100 text-amber-900"
                  : "bg-[var(--secondary)] text-[var(--muted-foreground)]"
            }`}
          >
            <Radio
              className={`h-3 w-3 ${
                realtimeStatus === "connected" ? "animate-pulse" : ""
              }`}
            />
            {realtimeStatus === "connected"
              ? "Live SSE"
              : realtimeStatus === "reconnecting"
                ? "Reconnecting…"
                : realtimeStatus === "connecting"
                  ? "Connecting…"
                  : "Offline"}
          </span>
          <button
            type="button"
            onClick={() => {
              void refreshCart();
              void loadOrders();
            }}
            className="tg-soft-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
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

      {/* Cart Section */}
      <div className="grid gap-6 lg:grid-cols-[1.45fr_1fr]">
        <section className="space-y-3">
          {items.length === 0 ? (
            <div className="tg-surface rounded-3xl p-8 text-center">
              <ShoppingBag className="mx-auto h-9 w-9 text-[var(--muted-foreground)]" />
              <h2 className="mt-3 font-display text-2xl font-semibold">
                Your basket is empty
              </h2>
              <p className="mt-1 text-sm text-[var(--muted-foreground)]">
                Add dishes from Discover or ask Genie AI to build an order.
              </p>
              <button
                type="button"
                onClick={onExplore}
                className="tg-primary-btn mt-5 cursor-pointer rounded-full px-5 py-2 text-sm font-semibold"
              >
                Explore restaurants
              </button>
            </div>
          ) : (
            items.map((item) => (
              <article
                key={item.dish_id}
                className="tg-surface flex flex-col justify-between gap-4 rounded-2xl p-4 sm:flex-row sm:items-center"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                    <span className="font-mono">{item.dish_id}</span>
                    <span>·</span>
                    <span>
                      {item.restaurant_name} ({item.restaurant_id})
                    </span>
                    {!item.restaurant_is_open && (
                      <span className="rounded-full bg-red-100 px-2 py-0.5 font-bold text-red-800">
                        Closed
                      </span>
                    )}
                  </div>
                  <h3 className="font-display text-lg font-semibold">
                    {item.dish_name}
                  </h3>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    ₹{item.unit_price} each · {item.prep_minutes}m prep
                  </p>
                  {item.dietary_issues.length > 0 && (
                    <p className="text-xs font-semibold text-red-800">
                      {item.dietary_issues.join(" ")}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <div className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--background)]">
                    <button
                      type="button"
                      onClick={() => void handleQty(item.dish_id, item.quantity - 1)}
                      className="cursor-pointer p-2 hover:text-[var(--primary)]"
                      aria-label="Decrease quantity"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-6 text-center text-sm font-semibold">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleQty(item.dish_id, item.quantity + 1)}
                      className="cursor-pointer p-2 hover:text-[var(--primary)]"
                      aria-label="Increase quantity"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <span className="min-w-16 text-right text-sm font-bold">
                    ₹{item.line_total}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleQty(item.dish_id, 0)}
                    className="cursor-pointer p-1.5 text-[var(--muted-foreground)] hover:text-red-700"
                    aria-label="Remove item"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </article>
            ))
          )}
        </section>

        {/* Summary & Distance ETA */}
        <aside className="tg-surface h-fit space-y-5 rounded-3xl p-6">
          <div className="space-y-3">
            <h2 className="font-display text-xl font-semibold">
              Delivery address & ETA
            </h2>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Delivery street address"
              className="w-full rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.0001"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                placeholder="Latitude"
                className="rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-1.5 text-xs outline-none focus:border-[var(--primary)]"
              />
              <input
                type="number"
                step="0.0001"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
                placeholder="Longitude"
                className="rounded-xl border border-[var(--input)] bg-[var(--background)] px-3 py-1.5 text-xs outline-none focus:border-[var(--primary)]"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(CITY_DEFAULT_COORDS) as City[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => void handleCityQuickFill(c)}
                  className="tg-soft-btn cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold"
                >
                  {c}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void handleSaveAddress()}
              className="tg-soft-btn w-full cursor-pointer rounded-full px-4 py-2 text-xs font-semibold"
            >
              Update address & recalculate ETA
            </button>
          </div>

          {cart && cart.items.length > 0 && (
            <>
              <div className="space-y-2 border-t border-[var(--border)] pt-4 text-sm">
                <div className="flex justify-between">
                  <span className="text-[var(--muted-foreground)]">Subtotal</span>
                  <span>₹{cart.subtotal_rupees}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--muted-foreground)]">
                    Delivery fee
                  </span>
                  <span>
                    {cart.delivery_fee_rupees === 0
                      ? "Free"
                      : `₹${cart.delivery_fee_rupees}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--muted-foreground)]">
                    Taxes (5%)
                  </span>
                  <span>₹{cart.taxes_rupees}</span>
                </div>
                <div className="flex justify-between border-t border-[var(--border)] pt-2 text-base font-bold">
                  <span>Total</span>
                  <span>₹{cart.total_rupees}</span>
                </div>
              </div>

              {cart.eta && (
                <div className="rounded-2xl bg-[var(--secondary)] p-3.5 text-xs">
                  <p className="inline-flex items-center gap-1.5 font-bold text-[var(--primary)]">
                    <Clock className="h-3.5 w-3.5" />
                    Estimated delivery: {cart.eta.total_minutes} mins
                  </p>
                  <p className="mt-1 text-[var(--muted-foreground)]">
                    {cart.eta.prep_minutes}m prep + {cart.eta.travel_minutes}m
                    travel ({cart.eta.distance_km} km via Haversine coordinates)
                  </p>
                </div>
              )}

              {cart.dietary_warnings.length > 0 && (
                <div className="space-y-2 rounded-2xl border border-red-300 bg-red-50 p-3 text-xs text-red-950">
                  <p className="inline-flex items-center gap-1 font-bold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Blocked by current diet/allergen profile
                  </p>
                  <ul className="list-disc pl-4">
                    {cart.dietary_warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    onClick={() => void handleRemoveUnsafe()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-red-800 px-3 py-1 font-semibold text-white"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove unsafe items
                  </button>
                </div>
              )}

              {cart.budget_warning && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <p className="inline-flex items-center gap-1 font-bold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Budget exceeded (incl. delivery & tax)
                  </p>
                  <p className="mt-1">{cart.budget_warning}</p>
                </div>
              )}

              {cart.requires_renewed_confirmation && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  Order exceeds ₹2,000. Renewed explicit confirmation will be
                  required after previewing.
                </div>
              )}

              {!preview ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePreviewOrder()}
                  className="tg-primary-btn w-full cursor-pointer rounded-full px-5 py-2.5 text-sm font-semibold"
                >
                  {busy ? "Creating preview…" : "Preview order & lock quote"}
                </button>
              ) : (
                <div className="space-y-3 rounded-2xl border border-[var(--primary)]/40 bg-[var(--brand-soft)]/50 p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-[var(--primary)]">
                    Confirmation ID: {preview.confirmation_id}
                  </p>
                  <p className="text-xs text-[var(--foreground)]">
                    Delivering to {preview.delivery_address}. Total: ₹
                    {preview.total_rupees} · ETA {preview.eta.total_minutes}m.
                  </p>
                  {preview.requires_renewed_confirmation && (
                    <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-amber-950">
                      <input
                        type="checkbox"
                        checked={renewedConfirm}
                        onChange={(e) => setRenewedConfirm(e.target.checked)}
                        className="mt-0.5 accent-[var(--primary)]"
                      />
                      I explicitly re-confirm placing this order over ₹2,000 (₹
                      {preview.total_rupees}).
                    </label>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePlaceOrder()}
                      className="tg-primary-btn flex-1 cursor-pointer rounded-full px-4 py-2 text-xs font-semibold"
                    >
                      {busy ? "Placing…" : "Confirm & Place Order"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreview(null)}
                      className="tg-soft-btn cursor-pointer rounded-full px-3 py-2 text-xs font-semibold"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </aside>
      </div>

      {/* Order History & Live 5-State Tracking */}
      <section className="space-y-4">
        <h2 className="font-display text-2xl font-semibold">
          Order history & live tracking
        </h2>
        {ordersLoading ? (
          <div className="h-28 animate-pulse rounded-2xl bg-[var(--card)]" />
        ) : orders.length === 0 ? (
          <div className="tg-surface rounded-2xl p-6 text-sm text-[var(--muted-foreground)]">
            No orders placed yet.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {orders.map((order) => (
              <article
                key={order.id}
                className="tg-surface space-y-4 rounded-2xl p-5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-bold text-[var(--primary)]">
                      {order.id}
                    </p>
                    <h3 className="font-display text-lg font-semibold">
                      {order.restaurant_names.join(", ")}
                    </h3>
                    <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)]">
                      <MapPin className="h-3 w-3" />
                      {order.delivery_address} ({order.distance_km} km)
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold uppercase ${
                      order.status === "CANCELLED"
                        ? "bg-red-100 text-red-800"
                        : order.status === "DELIVERED"
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-[var(--brand-soft)] text-[var(--primary)]"
                    }`}
                  >
                    {order.status.replace(/_/g, " ")}
                  </span>
                </div>

                {order.status !== "CANCELLED" && (
                  <div className="grid grid-cols-5 gap-1">
                    {PROGRESS_LABELS.map((label, idx) => {
                      const active = (order.progress_step ?? 0) >= idx;
                      return (
                        <div key={label} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full ${
                              active ? "bg-[var(--primary)]" : "bg-[var(--muted)]"
                            }`}
                          />
                          <p className="text-[10px] font-medium leading-tight text-[var(--muted-foreground)]">
                            {label}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                <ul className="space-y-1 border-t border-[var(--border)] pt-3 text-xs">
                  {order.items.map((item) => (
                    <li
                      key={`${order.id}-${item.dish_id}`}
                      className="flex justify-between"
                    >
                      <span>
                        {item.quantity}× {item.dish_name}
                      </span>
                      <span className="font-semibold">₹{item.line_total}</span>
                    </li>
                  ))}
                </ul>

                {order.status_history && order.status_history.length > 0 && (
                  <div className="space-y-1 border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted-foreground)]">
                    <p className="font-semibold text-[var(--foreground)]">
                      Status timeline
                    </p>
                    <ul className="space-y-0.5">
                      {order.status_history.map((ev) => (
                        <li
                          key={ev.id}
                          className="flex items-center justify-between gap-2"
                        >
                          <span>
                            <strong className="font-mono text-[10px] text-[var(--primary)]">
                              {ev.status}
                            </strong>{" "}
                            — {ev.note}
                          </span>
                          <span className="shrink-0">
                            {new Date(ev.created_at).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs">
                  <span className="font-semibold">
                    Total ₹{order.total_rupees} · ETA {order.eta_minutes}m
                  </span>
                  <div className="flex items-center gap-2">
                    {order.status !== "DELIVERED" &&
                      order.status !== "CANCELLED" && (
                        <button
                          type="button"
                          onClick={() => void handleAdvanceOrder(order.id)}
                          className="tg-soft-btn inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 font-semibold"
                        >
                          <ArrowRight className="h-3 w-3" />
                          Advance (demo)
                        </button>
                      )}
                    {order.can_cancel ? (
                      <button
                        type="button"
                        onClick={() => void handleCancelOrder(order.id)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-red-300 bg-red-50 px-3 py-1 font-semibold text-red-800 hover:bg-red-100"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    ) : order.status === "DELIVERED" ? (
                      <span className="inline-flex items-center gap-1 text-emerald-800">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Completed
                      </span>
                    ) : null}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
