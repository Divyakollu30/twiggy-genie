import { useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./lib/auth-context";
import {
  subscribeOrderStream,
  type LiveGroupEventPayload,
  type LiveOrderEventPayload,
  type RealtimeStatus,
} from "./lib/realtime";
import { Header, type AppTab } from "./components/Header";
import { DiscoverView } from "./components/DiscoverView";
import { GenieChatView } from "./components/GenieChatView";
import { CartOrdersView } from "./components/CartOrdersView";
import { GroupOrderView } from "./components/GroupOrderView";
import { McpEvalView } from "./components/McpEvalView";
import { AuthProfileView } from "./components/AuthProfileView";

export interface OrderChatNotification {
  id: string;
  orderId: string;
  status: string;
  message: string;
  timestamp: number;
}

function AppContent() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<AppTab>("discover");
  const [chatPrompt, setChatPrompt] = useState<string | null>(null);
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>("closed");
  const [latestOrderEvent, setLatestOrderEvent] =
    useState<LiveOrderEventPayload | null>(null);
  const [latestGroupEvent, setLatestGroupEvent] =
    useState<LiveGroupEventPayload | null>(null);
  const [orderNotifications, setOrderNotifications] = useState<
    OrderChatNotification[]
  >([]);

  useEffect(() => {
    const hash = window.location.hash;
    if (hash.startsWith("#chat")) setActiveTab("chat");
    else if (hash.startsWith("#orders")) setActiveTab("orders");
    else if (hash.startsWith("#groups")) setActiveTab("groups");
    else if (hash.startsWith("#mcp")) setActiveTab("mcp");
    else if (hash.startsWith("#profile")) setActiveTab("profile");
  }, []);

  // Single authenticated SSE stream shared across Orders, Group, and Genie Chat
  useEffect(() => {
    if (!user) {
      setRealtimeStatus("closed");
      setOrderNotifications([]);
      return;
    }

    const unsubscribe = subscribeOrderStream({
      onStatusChange: (status) => setRealtimeStatus(status),
      onOrderEvent: (payload) => {
        setLatestOrderEvent(payload);
        const label = payload.status.replace(/_/g, " ");
        const note: OrderChatNotification = {
          id: `${payload.order_id}_${payload.status}_${Date.now()}`,
          orderId: payload.order_id,
          status: payload.status,
          message: `Order ${payload.order_id} is now ${label} (ETA ~${payload.eta_minutes ?? payload.order.eta_minutes}m).`,
          timestamp: Date.now(),
        };
        setOrderNotifications((prev) => [note, ...prev].slice(0, 6));
      },
      onGroupEvent: (payload) => {
        setLatestGroupEvent(payload);
      },
    });

    return () => unsubscribe();
  }, [user?.id]);

  const handleTabChange = (tab: AppTab) => {
    setActiveTab(tab);
    window.history.replaceState(null, "", tab === "discover" ? "#" : `#${tab}`);
  };

  const openChatWithPrompt = (prompt?: string) => {
    if (prompt) setChatPrompt(prompt);
    handleTabChange("chat");
  };

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)]">
      <Header activeTab={activeTab} onTabChange={handleTabChange} />
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {activeTab === "discover" && (
          <DiscoverView
            onOpenChat={openChatWithPrompt}
            onRequireAuth={() => handleTabChange("profile")}
          />
        )}
        {activeTab === "chat" && (
          <GenieChatView
            initialPrompt={chatPrompt}
            onConsumePrompt={() => setChatPrompt(null)}
            onRequireAuth={() => handleTabChange("profile")}
            onOrderPlaced={() => handleTabChange("orders")}
            orderNotifications={orderNotifications}
            onDismissNotifications={() => setOrderNotifications([])}
          />
        )}
        {activeTab === "orders" && (
          <CartOrdersView
            onRequireAuth={() => handleTabChange("profile")}
            onExplore={() => handleTabChange("discover")}
            realtimeStatus={realtimeStatus}
            latestOrderEvent={latestOrderEvent}
          />
        )}
        {activeTab === "groups" && (
          <GroupOrderView
            onRequireAuth={() => handleTabChange("profile")}
            onOrderPlaced={() => handleTabChange("orders")}
            latestGroupEvent={latestGroupEvent}
          />
        )}
        {activeTab === "mcp" && (
          <McpEvalView onRequireAuth={() => handleTabChange("profile")} />
        )}
        {activeTab === "profile" && (
          <AuthProfileView onOrderUsual={() => openChatWithPrompt("Order my usual.")} />
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
