import type {
  ActiveOrderStatus,
  CartRevalidationResult,
  CartState,
  City,
  ContextualRecommendationsResponse,
  ConversationMessage,
  ConversationSummary,
  Dish,
  EvaluationReport,
  GroupOrderDetail,
  OAuthTokenRecord,
  OrderPreview,
  OrderRecord,
  PreferenceMemory,
  Restaurant,
  ToolCallTrace,
  UserProfile,
} from "../shared/types";

const TOKEN_STORAGE_KEY = "twiggy_genie_jwt";

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage quota errors
  }
}

async function apiRequest<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export interface AiProviderStatus {
  mode: "local" | "ollama" | "openai_compatible" | "gemini";
  active_provider: "local" | "ollama" | "openai_compatible" | "gemini" | null;
  active_model: string | null;
  available: boolean;
  providers: {
    local?: {
      configured: boolean;
      reachable: boolean;
      model: string;
    };
    ollama: {
      configured: boolean;
      reachable: boolean;
      base_url: string;
      model: string;
    };
    openai_compatible: {
      configured: boolean;
      reachable?: boolean;
      model: string;
    };
    gemini: {
      configured: boolean;
      model: string;
    };
  };
  note: string;
}

export interface ChatStreamCallbacks {
  signal?: AbortSignal;
  onUserMessage?: (msg: ConversationMessage) => void;
  onThinking?: (status: string, meta?: { provider?: string; model?: string }) => void;
  onTextDelta?: (chunk: string) => void;
  onToolStart?: (tool: {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    transport?: "mcp_streamable_http" | "backend_service";
  }) => void;
  onToolResult?: (payload: {
    trace: ToolCallTrace;
    preview: OrderPreview | null;
    order: OrderRecord | null;
  }) => void;
  onDone?: (payload: {
    conversation: ConversationSummary;
    userMessage: ConversationMessage;
    assistantMessage: ConversationMessage;
    metrics: {
      tool_calls: number;
      latency_ms: number;
      estimated_cost_usd: number;
      provider?: string;
      model?: string;
    };
  }) => void;
  onError?: (message: string, meta?: { code?: string; provider?: string }) => void;
}

/**
 * Connects to POST /api/conversations/:id/stream using fetch + ReadableStream
 * so the Authorization Bearer JWT stays strictly in headers.
 */
export async function streamChatSse(
  conversationId: string,
  message: string,
  callbacks: ChatStreamCallbacks,
): Promise<void> {
  const token = getStoredToken();
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  });
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/stream`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ message }),
      signal: callbacks.signal,
    },
  );

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    let msg = `Stream request failed (${res.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      if (errText) msg = errText;
    }
    throw new Error(msg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let emittedError = false;

  const dispatchBlock = (block: string) => {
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
    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }

    if (eventName === "user_message") {
      callbacks.onUserMessage?.(payload as ConversationMessage);
    } else if (eventName === "thinking") {
      const obj = payload as { status?: string; provider?: string; model?: string };
      callbacks.onThinking?.(obj.status ?? "Thinking…", {
        provider: obj.provider,
        model: obj.model,
      });
    } else if (eventName === "text_delta") {
      const obj = payload as { text?: string };
      if (obj.text) callbacks.onTextDelta?.(obj.text);
    } else if (eventName === "tool_start") {
      callbacks.onToolStart?.(
        payload as {
          id: string;
          name: string;
          arguments: Record<string, unknown>;
          transport?: "mcp_streamable_http" | "backend_service";
        },
      );
    } else if (eventName === "tool_result") {
      callbacks.onToolResult?.(
        payload as {
          trace: ToolCallTrace;
          preview: OrderPreview | null;
          order: OrderRecord | null;
        },
      );
    } else if (eventName === "done") {
      callbacks.onDone?.(
        payload as {
          conversation: ConversationSummary;
          userMessage: ConversationMessage;
          assistantMessage: ConversationMessage;
          metrics: {
            tool_calls: number;
            latency_ms: number;
            estimated_cost_usd: number;
            provider?: string;
            model?: string;
          };
        },
      );
    } else if (eventName === "error") {
      if (emittedError) return;
      emittedError = true;
      const obj = payload as { error?: string; code?: string; provider?: string };
      callbacks.onError?.(obj.error ?? "Streaming error.", {
        code: obj.code,
        provider: obj.provider,
      });
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const block of parts) {
        if (block.trim()) dispatchBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      dispatchBlock(buffer);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore if already released
    }
  }
}

export const api = {
  // Health & AI Provider Status
  health: () =>
    apiRequest<{
      ok: boolean;
      restaurants: number;
      dishes: number;
      prompt_injections_flagged: number;
      mcp_endpoint: string;
      mcp_tools: string[];
      order_lifecycle: string[];
      gemini_configured: boolean;
      gemini_model?: string;
      ai_provider_mode?: string;
      ollama_model?: string;
      self_hosted_model?: string;
      weather_disabled: boolean;
    }>("/api/health"),

  aiStatus: () => apiRequest<AiProviderStatus>("/api/ai/status"),

  // Auth
  register: (payload: {
    email: string;
    password: string;
    display_name?: string;
    preferred_city?: string;
  }) =>
    apiRequest<{ user: UserProfile; token: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    apiRequest<{ user: UserProfile; token: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  firebaseLogin: (idToken: string) =>
    apiRequest<{ user: UserProfile; token: string }>("/api/auth/firebase", {
      method: "POST",
      body: JSON.stringify({ idToken }),
    }),

  me: () => apiRequest<{ user: UserProfile }>("/api/auth/me"),

  updateProfile: (payload: Partial<UserProfile> & { removeUnsafe?: boolean }) =>
    apiRequest<{
      user: UserProfile;
      cart_revalidation: CartRevalidationResult;
    }>("/api/profile", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  // Evaluation Token endpoint
  createEvalToken: (payload: {
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
  }) =>
    apiRequest<{
      token: string;
      user_id: string;
      profile: {
        diet: string | null;
        allergens: string[];
        city: string | null;
        budget: number | null;
      };
    }>("/api/eval/token", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Preference Memory (G2: inspect, update, clear)
  getPreferenceMemory: () =>
    apiRequest<PreferenceMemory>("/api/memory/preferences"),

  updatePreferenceMemory: (payload: {
    user_notes?: string | null;
    preferred_cuisine_override?: string | null;
    preferred_budget_override?: number | null;
    spice_preference?: "mild" | "medium" | "spicy" | null;
  }) =>
    apiRequest<PreferenceMemory>("/api/memory/preferences", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  clearPreferenceMemory: () =>
    apiRequest<PreferenceMemory>("/api/memory/preferences", {
      method: "DELETE",
    }),

  // Time & Weather Contextual Recommendations (B4)
  getRecommendations: (params?: {
    city?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.city) sp.set("city", params.city);
    if (params?.diet) sp.set("diet", params.diet);
    if (params?.allergens && params.allergens.length > 0) {
      sp.set("allergens", params.allergens.join(","));
    }
    if (params?.budget != null) sp.set("budget", String(params.budget));
    if (params?.limit != null) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return apiRequest<ContextualRecommendationsResponse>(
      `/api/recommendations${qs ? `?${qs}` : ""}`,
    );
  },

  // MCP OAuth tokens
  listTokens: () =>
    apiRequest<{ tokens: OAuthTokenRecord[] }>("/api/auth/tokens"),

  createToken: (label: string) =>
    apiRequest<{ token: string; record: OAuthTokenRecord }>("/api/auth/tokens", {
      method: "POST",
      body: JSON.stringify({ label }),
    }),

  revokeToken: (tokenId: string) =>
    apiRequest<{ ok: boolean }>(`/api/auth/tokens/${tokenId}`, {
      method: "DELETE",
    }),

  // Catalog
  searchRestaurants: (params: {
    q?: string;
    city?: string;
    cuisine?: string;
    priceBand?: string;
    minRating?: string;
    openOnly?: boolean;
  }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.city) sp.set("city", params.city);
    if (params.cuisine) sp.set("cuisine", params.cuisine);
    if (params.priceBand) sp.set("priceBand", params.priceBand);
    if (params.minRating) sp.set("minRating", params.minRating);
    if (params.openOnly) sp.set("openOnly", "true");
    const qs = sp.toString();
    return apiRequest<{
      restaurants: Restaurant[];
      facets: { cities: string[]; cuisines: string[] };
      total_matches: number;
    }>(`/api/restaurants${qs ? `?${qs}` : ""}`);
  },

  getMenu: (restaurantId: string) =>
    apiRequest<{
      restaurant: Restaurant;
      dishes: Dish[];
      untrusted_data_notice: string;
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`),

  // Cart (hard dietary/allergen enforcement — no override bypass)
  getCart: () => apiRequest<CartState>("/api/cart"),

  addToCart: (payload: { dishId: string; quantity?: number }) =>
    apiRequest<{ cart: CartState; added_dish: string; warnings: string[] }>(
      "/api/cart/items",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  updateCartItem: (dishId: string, quantity: number) =>
    apiRequest<CartState>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity }),
    }),

  removeUnsafeCartItems: () =>
    apiRequest<{ cart: CartState; revalidation: CartRevalidationResult }>(
      "/api/cart/unsafe",
      { method: "DELETE" },
    ),

  clearCart: () => apiRequest<CartState>("/api/cart", { method: "DELETE" }),

  setCartAddress: (payload: {
    address: string;
    lat?: number;
    lng?: number;
    city?: string;
  }) =>
    apiRequest<CartState>("/api/cart/address", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  // Orders
  previewOrder: (payload?: {
    deliveryAddress?: string;
    deliveryLat?: number;
    deliveryLng?: number;
    maxTotalRupees?: number;
  }) =>
    apiRequest<OrderPreview>("/api/orders/preview", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),

  placeOrder: (payload: {
    confirmationId: string;
    explicitConfirm: boolean;
    renewedBudgetConfirm?: boolean;
    maxTotalRupees?: number;
  }) =>
    apiRequest<OrderRecord>("/api/orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listOrders: () => apiRequest<{ orders: OrderRecord[] }>("/api/orders"),

  trackOrder: (orderId: string) =>
    apiRequest<OrderRecord>(`/api/orders/${encodeURIComponent(orderId)}`),

  advanceOrder: (orderId: string, status?: ActiveOrderStatus, note?: string) =>
    apiRequest<OrderRecord>(
      `/api/orders/${encodeURIComponent(orderId)}/advance`,
      {
        method: "POST",
        body: JSON.stringify({ status, note }),
      },
    ),

  cancelOrder: (orderId: string, reason?: string) =>
    apiRequest<OrderRecord>(
      `/api/orders/${encodeURIComponent(orderId)}/cancel`,
      {
        method: "POST",
        body: JSON.stringify({ reason }),
      },
    ),

  // Group Ordering (B3)
  listGroups: () => apiRequest<{ groups: GroupOrderDetail[] }>("/api/groups"),

  createGroup: (payload: {
    name: string;
    city?: City;
    deliveryAddress?: string;
    budgetRupees?: number | null;
  }) =>
    apiRequest<GroupOrderDetail>("/api/groups", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  setGroupBudget: (groupId: string, budgetRupees: number | null) =>
    apiRequest<GroupOrderDetail>(
      `/api/groups/${encodeURIComponent(groupId)}/budget`,
      {
        method: "PATCH",
        body: JSON.stringify({ budgetRupees }),
      },
    ),

  joinGroup: (inviteCode: string) =>
    apiRequest<GroupOrderDetail>("/api/groups/join", {
      method: "POST",
      body: JSON.stringify({ inviteCode }),
    }),

  getGroup: (groupId: string) =>
    apiRequest<GroupOrderDetail>(`/api/groups/${encodeURIComponent(groupId)}`),

  addGroupItem: (groupId: string, payload: { dishId: string; quantity?: number }) =>
    apiRequest<GroupOrderDetail>(
      `/api/groups/${encodeURIComponent(groupId)}/items`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  updateGroupItem: (groupId: string, itemId: string, quantity: number) =>
    apiRequest<GroupOrderDetail>(
      `/api/groups/${encodeURIComponent(groupId)}/items/${encodeURIComponent(itemId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ quantity }),
      },
    ),

  lockGroup: (groupId: string, locked: boolean) =>
    apiRequest<GroupOrderDetail>(
      `/api/groups/${encodeURIComponent(groupId)}/lock`,
      {
        method: "POST",
        body: JSON.stringify({ locked }),
      },
    ),

  previewGroupOrder: (groupId: string) =>
    apiRequest<OrderPreview>(
      `/api/groups/${encodeURIComponent(groupId)}/preview`,
      { method: "POST" },
    ),

  placeGroupOrder: (
    groupId: string,
    payload: {
      confirmationId: string;
      explicitConfirm: boolean;
      renewedBudgetConfirm?: boolean;
    },
  ) =>
    apiRequest<{ group: GroupOrderDetail; order: OrderRecord }>(
      `/api/groups/${encodeURIComponent(groupId)}/place`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  // Conversations
  listConversations: () =>
    apiRequest<{ conversations: ConversationSummary[] }>("/api/conversations"),

  createConversation: (title?: string) =>
    apiRequest<ConversationSummary>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ title }),
    }),

  getConversation: (id: string) =>
    apiRequest<{
      conversation: ConversationSummary;
      messages: ConversationMessage[];
    }>(`/api/conversations/${encodeURIComponent(id)}`),

  deleteConversation: (id: string) =>
    apiRequest<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  sendMessage: (conversationId: string, message: string) =>
    apiRequest<{
      conversation: ConversationSummary;
      userMessage: ConversationMessage;
      assistantMessage: ConversationMessage;
    }>(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),

  // Evaluation
  getEvalResults: () => apiRequest<EvaluationReport>("/api/eval/results"),
  runEval: () =>
    apiRequest<EvaluationReport>("/api/eval/run", { method: "POST" }),
};
