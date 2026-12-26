import type { Response } from "express";
import type { GroupOrderDetail, OrderRecord } from "../src/shared/types.ts";

interface SseClient {
  id: string;
  userId: string;
  res: Response;
  heartbeatTimer: NodeJS.Timeout;
}

const clientsByUser = new Map<string, Set<SseClient>>();
const groupSubscribers = new Map<string, Set<string>>(); // groupId -> Set<userId>

function writeSseEvent(res: Response, event: string, data: unknown): void {
  try {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    // client disconnected
  }
}

export function registerSseClient(
  clientId: string,
  userId: string,
  res: Response,
  initialPayload?: unknown,
): () => void {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const heartbeatTimer = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      cleanup();
    }
  }, 25000);
  // Allow Node test runner / process exit cleanly
  if (typeof heartbeatTimer.unref === "function") {
    heartbeatTimer.unref();
  }

  const client: SseClient = { id: clientId, userId, res, heartbeatTimer };

  let set = clientsByUser.get(userId);
  if (!set) {
    set = new Set();
    clientsByUser.set(userId, set);
  }
  set.add(client);

  writeSseEvent(res, "connected", {
    client_id: clientId,
    user_id: userId,
    server_time: Date.now(),
    ...(initialPayload && typeof initialPayload === "object" ? initialPayload : {}),
  });

  const cleanup = () => {
    clearInterval(heartbeatTimer);
    const currentSet = clientsByUser.get(userId);
    if (currentSet) {
      currentSet.delete(client);
      if (currentSet.size === 0) {
        clientsByUser.delete(userId);
      }
    }
  };

  return cleanup;
}

export function broadcastToUser(
  userId: string,
  event: string,
  payload: unknown,
): number {
  const set = clientsByUser.get(userId);
  if (!set || set.size === 0) return 0;
  let delivered = 0;
  for (const client of set) {
    writeSseEvent(client.res, event, payload);
    delivered++;
  }
  return delivered;
}

export function broadcastOrderEvent(
  event: "order:created" | "order:updated" | "order:cancelled",
  order: OrderRecord,
): void {
  broadcastToUser(order.user_id, event, {
    event,
    order_id: order.id,
    status: order.status,
    progress_step: order.progress_step,
    can_cancel: order.can_cancel,
    eta_minutes: order.eta_minutes,
    updated_at: order.updated_at,
    order,
  });
}

export function syncGroupMembersForBroadcast(
  groupId: string,
  memberUserIds: string[],
): void {
  groupSubscribers.set(groupId, new Set(memberUserIds));
}

export function broadcastGroupEvent(
  group: GroupOrderDetail,
  memberUserIds?: string[],
): void {
  const recipients = new Set<string>(memberUserIds ?? []);
  for (const m of group.members) recipients.add(m.user_id);
  const cached = groupSubscribers.get(group.id);
  if (cached) {
    for (const uid of cached) recipients.add(uid);
  }
  for (const uid of recipients) {
    broadcastToUser(uid, "group:updated", {
      event: "group:updated",
      group_id: group.id,
      status: group.status,
      updated_at: group.updated_at,
      group,
    });
  }
}

export function getActiveSseClientCount(userId?: string): number {
  if (userId) return clientsByUser.get(userId)?.size ?? 0;
  let total = 0;
  for (const set of clientsByUser.values()) total += set.size;
  return total;
}
