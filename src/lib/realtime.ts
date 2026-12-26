import { getStoredToken } from "./api";
import type { GroupOrderDetail, OrderRecord } from "../shared/types";

export type RealtimeStatus = "connecting" | "connected" | "reconnecting" | "closed";

export interface LiveOrderEventPayload {
  event: "order:created" | "order:updated" | "order:cancelled";
  order_id: string;
  status: string;
  progress_step?: number;
  can_cancel?: boolean;
  eta_minutes?: number;
  updated_at?: number;
  order: OrderRecord;
}

export interface LiveGroupEventPayload {
  event: "group:updated";
  group_id: string;
  status: string;
  updated_at?: number;
  group: GroupOrderDetail;
}

export interface RealtimeHandlers {
  onStatusChange?: (status: RealtimeStatus) => void;
  onConnected?: (orders: OrderRecord[]) => void;
  onOrderEvent?: (payload: LiveOrderEventPayload) => void;
  onGroupEvent?: (payload: LiveGroupEventPayload) => void;
}

/**
 * Authenticated fetch-based SSE subscriber for GET /api/orders/stream.
 * Keeps the Bearer JWT strictly in the Authorization header (never in URL query params)
 * and automatically reconnects with exponential backoff when interrupted.
 */
export function subscribeOrderStream(handlers: RealtimeHandlers): () => void {
  let stopped = false;
  let retryDelayMs = 1500;
  let activeController: AbortController | null = null;
  let retryTimer: number | null = null;

  const scheduleReconnect = () => {
    if (stopped) return;
    handlers.onStatusChange?.("reconnecting");
    const delay = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 1.8, 15000);
    retryTimer = window.setTimeout(() => {
      void connect();
    }, delay);
  };

  const connect = async () => {
    if (stopped) return;
    const token = getStoredToken();
    if (!token) {
      handlers.onStatusChange?.("closed");
      return;
    }

    activeController = new AbortController();
    handlers.onStatusChange?.("connecting");

    try {
      const res = await fetch("/api/orders/stream", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
        },
        signal: activeController.signal,
      });

      if (res.status === 401 || res.status === 403) {
        handlers.onStatusChange?.("closed");
        return;
      }

      if (!res.ok || !res.body) {
        scheduleReconnect();
        return;
      }

      handlers.onStatusChange?.("connected");
      retryDelayMs = 1500;

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      const handleBlock = (block: string) => {
        const lines = block.split(/\r?\n/);
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of lines) {
          if (!line || line.startsWith(":")) continue;
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) return;
        let data: unknown;
        try {
          data = JSON.parse(dataLines.join("\n"));
        } catch {
          return;
        }

        if (eventName === "connected") {
          const obj = data as { orders?: OrderRecord[] };
          if (Array.isArray(obj.orders)) {
            handlers.onConnected?.(obj.orders);
          }
        } else if (
          eventName === "order:created" ||
          eventName === "order:updated" ||
          eventName === "order:cancelled"
        ) {
          handlers.onOrderEvent?.(data as LiveOrderEventPayload);
        } else if (eventName === "group:updated") {
          handlers.onGroupEvent?.(data as LiveGroupEventPayload);
        }
      };

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx !== -1) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          handleBlock(block);
          idx = buffer.indexOf("\n\n");
        }
      }

      if (!stopped) {
        scheduleReconnect();
      }
    } catch (err) {
      if (stopped || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      scheduleReconnect();
    }
  };

  void connect();

  return () => {
    stopped = true;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    activeController?.abort();
    handlers.onStatusChange?.("closed");
  };
}
