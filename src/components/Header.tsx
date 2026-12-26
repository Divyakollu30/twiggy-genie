import {
  Leaf,
  MessageSquareText,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  UserRound,
} from "lucide-react";
import { useAuth } from "../lib/auth-context";

export type AppTab = "discover" | "chat" | "orders" | "groups" | "mcp" | "profile";

interface HeaderProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
}

export function Header({ activeTab, onTabChange }: HeaderProps) {
  const { user, cart } = useAuth();
  const itemCount = cart?.item_count ?? 0;

  const navItems: Array<{ id: AppTab; label: string; icon?: typeof Sparkles }> = [
    { id: "discover", label: "Discover" },
    { id: "chat", label: "Genie Chat", icon: MessageSquareText },
    { id: "orders", label: "Orders" },
    { id: "groups", label: "Group" },
    { id: "mcp", label: "MCP & Eval", icon: ShieldCheck },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--background)]/92 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <button
          type="button"
          onClick={() => onTabChange("discover")}
          className="inline-flex cursor-pointer items-center gap-2.5 text-left"
          aria-label="Twiggy Genie home"
        >
          <span className="grid h-9 w-9 place-items-center rounded-[12px_12px_12px_4px] bg-[var(--brand)] text-[var(--primary-foreground)]">
            <Leaf className="h-4 w-4" strokeWidth={2.2} />
          </span>
          <span className="font-display text-xl font-semibold tracking-tight text-[var(--foreground)]">
            twiggy <em className="font-normal text-[var(--primary)]">genie</em>
          </span>
        </button>

        <nav
          className="hidden items-center gap-1 md:flex"
          aria-label="Main navigation"
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={`cursor-pointer rounded-full px-3.5 py-2 text-sm font-semibold transition-colors ${
                  active
                    ? "bg-[var(--brand-soft)] text-[var(--primary)]"
                    : "text-[var(--foreground)]/80 hover:bg-[var(--secondary)]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onTabChange("profile")}
            className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-2 text-sm font-semibold transition-colors ${
              activeTab === "profile"
                ? "border-[var(--primary)] bg-[var(--brand-soft)] text-[var(--primary)]"
                : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--accent)]"
            }`}
          >
            <UserRound className="h-4 w-4" />
            <span className="hidden sm:inline">
              {user ? user.display_name || "Profile" : "Sign in"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onTabChange("orders")}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]"
            aria-label={`Your basket, ${itemCount} items`}
          >
            <ShoppingBag className="h-4 w-4" />
            <span className="hidden sm:inline">Basket</span>
            <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[var(--primary)] px-1.5 text-xs font-bold text-[var(--primary-foreground)]">
              {itemCount}
            </span>
          </button>
        </div>
      </div>

      {/* Mobile nav strip */}
      <div className="flex items-center gap-1 overflow-x-auto border-t border-[var(--border)]/60 px-4 py-2 md:hidden">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold ${
                active
                  ? "bg-[var(--brand-soft)] text-[var(--primary)]"
                  : "text-[var(--foreground)]/80"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    </header>
  );
}
