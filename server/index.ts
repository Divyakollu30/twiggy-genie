import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  type AuthenticatedRequest,
  createEvalUserToken,
  createOAuthToken,
  exchangeFirebaseToken,
  getUserProfile,
  listOAuthTokens,
  loginUser,
  optionalAuth,
  registerUser,
  requireAuth,
  revokeOAuthToken,
  updateUserProfile,
} from "./auth.ts";
import {
  getCatalogHealthStats,
  getDb,
  isPostgresActive,
} from "./db.ts";
import {
  addToCart,
  advanceOrderStatus,
  cancelOrder,
  clearCart,
  getMenu,
  listOrders,
  placeOrder,
  previewOrder,
  removeCartItem,
  revalidateCartForUser,
  searchRestaurants,
  setCartDeliveryAddress,
  trackOrder,
  updateCartItemQuantity,
  viewCart,
} from "./commerce.ts";
import {
  EXTENDED_AGENT_TOOL_NAMES,
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  sendChatMessage,
  streamChatMessage,
} from "./agent.ts";
import { ProviderError, getAiProviderStatus } from "./llm.ts";
import {
  getAiProviderMode,
  getDatabasePath,
  getGeminiModel,
  getOllamaModel,
  getSelfHostedModel,
  isGeminiConfigured,
} from "./env.ts";
import { MCP_TOOL_NAMES, handleMcpHttpRequest } from "./mcp.ts";
import {
  EVAL_REPORT_MD_PATH,
  getLatestEvalReport,
  runAllIntentsEvaluation,
} from "./eval.ts";
import { registerSseClient } from "./realtime.ts";
import {
  clearPreferenceMemory,
  getPreferenceMemory,
  updatePreferenceMemory,
} from "./memory.ts";
import { getContextualRecommendations } from "./recommendations.ts";
import {
  addGroupOrderItem,
  createGroupOrder,
  getGroupOrderDetail,
  joinGroupByInviteCode,
  listUserGroups,
  placeGroupOrder,
  previewGroupOrder,
  setGroupBudget,
  setGroupLockState,
  updateGroupOrderItem,
} from "./groups.ts";
import { profileSchema } from "../src/shared/profile.ts";
import { CITY_DEFAULT_COORDS } from "../src/shared/ordering.ts";
import type { ActiveOrderStatus, City } from "../src/shared/types.ts";

export function createApiApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app.use(express.json({ limit: "2mb" }));

  // Ensure local SQLite / in-memory DB is seeded immediately only when SQLite mode is active
  if (!isPostgresActive()) {
    getDb();
  }

  // OAuth Protected Resource metadata (RFC 9728 style discovery for MCP)
  app.get("/.well-known/oauth-protected-resource", (req, res) => {
    const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
    const host = forwardedHost || req.get("host") || "localhost:3000";
    const base =
      process.env.APP_URL?.trim() || `${req.protocol}://${host}`;
    res.json({
      resource: `${base.replace(/\/$/, "")}/mcp`,
      authorization_servers: [base.replace(/\/$/, "")],
      bearer_methods_supported: ["header"],
      scopes_supported: [
        "mcp:restaurants:read",
        "mcp:menu:read",
        "mcp:cart:write",
        "mcp:orders:write",
        "mcp:orders:read",
      ],
      resource_documentation: `${base.replace(/\/$/, "")}/docs/mcp.md`,
    });
  });

  // Health
  app.get("/api/health", async (_req, res) => {
    try {
      const stats = await getCatalogHealthStats();
      res.json({
        ok: true,
        service: "twiggy-genie",
        node_version: process.version,
        database_mode: isPostgresActive()
          ? "postgresql"
          : getDatabasePath() === ":memory:"
            ? "memory"
            : "sqlite",
        restaurants: stats.restaurants,
        dishes: stats.dishes,
        prompt_injections_flagged: stats.prompt_injections_flagged,
        mcp_endpoint: "/mcp",
        mcp_tools: [...MCP_TOOL_NAMES],
        extended_agent_tools: [...EXTENDED_AGENT_TOOL_NAMES],
        order_lifecycle: [
          "PLACED",
          "ACCEPTED",
          "PREPARING",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
        ],
        gemini_configured: isGeminiConfigured(),
        gemini_model: getGeminiModel(),
        ai_provider_mode: getAiProviderMode(),
        ollama_model: getOllamaModel(),
        self_hosted_model: getSelfHostedModel(),
        weather_disabled:
          process.env.WEATHER_DISABLED?.trim().toLowerCase() === "true",
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Health check failed.",
      });
    }
  });

  // Safe provider status endpoint (never exposes API keys or secrets)
  app.get("/api/ai/status", async (_req, res) => {
    try {
      const status = await getAiProviderStatus();
      res.json(status);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not check AI provider status.",
      });
    }
  });

  // --- Evaluation Token Endpoint (fresh unique isolated user per request) ---
  app.post("/api/eval/token", async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        res.status(400).json({ error: "Request body must be a JSON object." });
        return;
      }
      const body = req.body as Record<string, unknown>;
      const result = await createEvalUserToken({
        diet: body.diet,
        allergens: body.allergens,
        city: body.city,
        budget: body.budget,
      });
      res.status(201).json({
        token: result.token,
        user_id: result.user.id,
        profile: {
          diet: result.user.diet_preference,
          allergens: result.user.allergens,
          city: result.user.preferred_city,
          budget: result.user.budget_rupees,
        },
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Could not create eval token.",
      });
    }
  });

  // --- Auth Routes ---
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { email, password, display_name, preferred_city } = req.body ?? {};
      const result = await registerUser({
        email: String(email ?? ""),
        password: String(password ?? ""),
        display_name: display_name ? String(display_name) : undefined,
        preferred_city:
          preferred_city && preferred_city in CITY_DEFAULT_COORDS
            ? (preferred_city as City)
            : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Registration failed.",
      });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body ?? {};
      const result = await loginUser(String(email ?? ""), String(password ?? ""));
      res.json(result);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : "Invalid credentials.",
      });
    }
  });

  app.post("/api/auth/firebase", async (req, res) => {
    try {
      const idToken = String(req.body?.idToken ?? "").trim();
      if (!idToken) {
        res.status(400).json({ error: "Firebase ID token is required." });
        return;
      }
      const result = await exchangeFirebaseToken(idToken);
      res.json(result);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : "Firebase authentication failed.",
      });
    }
  });

  app.get("/api/auth/me", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const profile = await getUserProfile(req.userId!);
      if (!profile) {
        res.status(404).json({ error: "Account not found." });
        return;
      }
      res.json({ user: profile, auth_kind: req.authKind });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not load account.",
      });
    }
  });

  // MCP OAuth Personal Bearer Tokens (stored hashed in DB)
  app.get("/api/auth/tokens", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ tokens: await listOAuthTokens(req.userId!) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not list tokens.",
      });
    }
  });

  app.post("/api/auth/tokens", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const label = String(req.body?.label ?? "MCP Client Token");
      const created = await createOAuthToken(req.userId!, label);
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Could not create token.",
      });
    }
  });

  app.delete(
    "/api/auth/tokens/:tokenId",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const ok = await revokeOAuthToken(req.userId!, req.params.tokenId);
        if (!ok) {
          res.status(404).json({ error: "Token not found or already revoked." });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Could not revoke token.",
        });
      }
    },
  );

  // --- Profile & Cart Revalidation ---
  app.get("/api/profile", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = await getUserProfile(req.userId!);
      res.json({ user });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not load profile.",
      });
    }
  });

  app.put("/api/profile", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const parsed = profileSchema.parse(req.body ?? {});
      const removeUnsafe = Boolean(req.body?.removeUnsafe);
      const updatedUser = await updateUserProfile(req.userId!, {
        display_name: parsed.display_name,
        diet_preference: parsed.diet_preference,
        allergens: parsed.allergens,
        preferred_city: parsed.preferred_city as City | undefined,
        budget_rupees: parsed.budget_rupees,
        delivery_address: parsed.delivery_address,
        delivery_lat: parsed.delivery_lat,
        delivery_lng: parsed.delivery_lng,
      });
      if (!updatedUser) {
        res.status(404).json({ error: "Account not found." });
        return;
      }

      // Always revalidate existing cart items when user preferences change
      const cartRevalidation = await revalidateCartForUser(req.userId!, removeUnsafe);
      res.json({
        user: updatedUser,
        cart_revalidation: cartRevalidation,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid profile update.",
      });
    }
  });

  // --- Preference Memory (G2: inspect, update, clear) ---
  app.get(
    "/api/memory/preferences",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        res.json(await getPreferenceMemory(req.userId!));
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : "Could not load preference memory.",
        });
      }
    },
  );

  app.put(
    "/api/memory/preferences",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const updated = await updatePreferenceMemory(req.userId!, {
          user_notes:
            body.user_notes === undefined
              ? undefined
              : body.user_notes === null
                ? null
                : String(body.user_notes),
          preferred_cuisine_override:
            body.preferred_cuisine_override === undefined
              ? undefined
              : body.preferred_cuisine_override === null
                ? null
                : String(body.preferred_cuisine_override),
          preferred_budget_override:
            body.preferred_budget_override === undefined
              ? undefined
              : body.preferred_budget_override === null
                ? null
                : Number(body.preferred_budget_override),
          spice_preference:
            body.spice_preference === undefined
              ? undefined
              : (body.spice_preference as "mild" | "medium" | "spicy" | null),
        });
        res.json(updated);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : "Could not update preference memory.",
        });
      }
    },
  );

  app.delete(
    "/api/memory/preferences",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        res.json(await clearPreferenceMemory(req.userId!));
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : "Could not clear preference memory.",
        });
      }
    },
  );

  // --- Time & Weather Contextual Recommendations (B4) ---
  app.get(
    "/api/recommendations",
    optionalAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const user = req.userId ? await getUserProfile(req.userId) : null;
        const city =
          typeof req.query.city === "string" && req.query.city.trim()
            ? req.query.city
            : user?.preferred_city ?? "Bengaluru";
        const diet =
          typeof req.query.diet === "string" && req.query.diet.trim()
            ? req.query.diet
            : user?.diet_preference ?? null;
        const queryAllergens =
          typeof req.query.allergens === "string" && req.query.allergens.trim()
            ? req.query.allergens.split(",").map((s) => s.trim())
            : [];
        const allergens = Array.from(
          new Set([...(user?.allergens ?? []), ...queryAllergens]),
        );
        const budgetRaw =
          typeof req.query.budget === "string" && req.query.budget.trim()
            ? Number(req.query.budget)
            : user?.budget_rupees ?? null;

        const data = await getContextualRecommendations({
          city,
          diet,
          allergens,
          budgetRupees: budgetRaw,
          limit: req.query.limit ? Number(req.query.limit) : 6,
        });
        res.json(data);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : "Could not compute recommendations.",
        });
      }
    },
  );

  // --- Public Read-Only Catalog API ---
  app.get("/api/restaurants", async (req, res) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q : undefined;
      const city = typeof req.query.city === "string" ? req.query.city : undefined;
      const cuisine =
        typeof req.query.cuisine === "string" ? req.query.cuisine : undefined;
      const priceBand =
        typeof req.query.priceBand === "string" && req.query.priceBand.trim()
          ? Number(req.query.priceBand)
          : undefined;
      const minRating =
        typeof req.query.minRating === "string" && req.query.minRating.trim()
          ? Number(req.query.minRating)
          : undefined;
      const openOnly = req.query.openOnly === "true";

      res.json(
        await searchRestaurants({
          q,
          city,
          cuisine,
          priceBand: Number.isFinite(priceBand) ? priceBand : undefined,
          minRating: Number.isFinite(minRating) ? minRating : undefined,
          openOnly,
        }),
      );
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not search restaurants.",
      });
    }
  });

  app.get(
    "/api/restaurants/:restaurantId/menu",
    optionalAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const user = req.userId ? await getUserProfile(req.userId) : null;
        const result = await getMenu(req.params.restaurantId, {
          diet: user?.diet_preference ?? null,
          allergens: user?.allergens ?? [],
        });
        if (!result) {
          res.status(404).json({ error: "Restaurant not found." });
          return;
        }
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Could not load menu.",
        });
      }
    },
  );

  // --- Persistent Private Cart (HARD dietary/allergen safety, NO override bypass) ---
  app.get("/api/cart", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      res.json(await viewCart(req.userId!));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not load cart.",
      });
    }
  });

  app.delete("/api/cart", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      res.json(await clearCart(req.userId!));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not clear cart.",
      });
    }
  });

  app.delete("/api/cart/unsafe", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const revalidation = await revalidateCartForUser(req.userId!, true);
      res.json({ cart: await viewCart(req.userId!), revalidation });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not revalidate cart.",
      });
    }
  });

  app.post("/api/cart/items", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      // Any override flag in the request body is intentionally ignored — hard safety enforced
      const result = await addToCart(req.userId!, {
        dishId: String(req.body?.dishId ?? ""),
        quantity:
          req.body?.quantity !== undefined ? Number(req.body.quantity) : 1,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Could not add dish to cart.",
      });
    }
  });

  app.patch(
    "/api/cart/items/:dishId",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const cart = await updateCartItemQuantity(
          req.userId!,
          req.params.dishId,
          Number(req.body?.quantity ?? 0),
        );
        res.json(cart);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Could not update item.",
        });
      }
    },
  );

  app.delete(
    "/api/cart/items/:dishId",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const cart = await removeCartItem(req.userId!, req.params.dishId);
        res.json(cart);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Could not remove item.",
        });
      }
    },
  );

  app.put("/api/cart/address", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const cart = await setCartDeliveryAddress(req.userId!, {
        address: String(req.body?.address ?? ""),
        lat: req.body?.lat !== undefined ? Number(req.body.lat) : undefined,
        lng: req.body?.lng !== undefined ? Number(req.body.lng) : undefined,
        city: req.body?.city as City | undefined,
      });
      res.json(cart);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Invalid delivery address.",
      });
    }
  });

  // --- Orders (Live SSE stream MUST be defined before /api/orders/:orderId) ---
  app.get("/api/orders/stream", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const clientId = `sse_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
      const snapshot = await listOrders(req.userId!);
      if (res.writableEnded || res.destroyed) return;
      const cleanup = registerSseClient(clientId, req.userId!, res, {
        orders: snapshot,
      });
      res.on("close", cleanup);
      req.on("aborted", cleanup);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          error: err instanceof Error ? err.message : "Could not open order stream.",
        });
      }
    }
  });

  app.post(
    "/api/orders/preview",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const preview = await previewOrder(req.userId!, {
          deliveryAddress: req.body?.deliveryAddress,
          deliveryLat:
            req.body?.deliveryLat !== undefined
              ? Number(req.body.deliveryLat)
              : undefined,
          deliveryLng:
            req.body?.deliveryLng !== undefined
              ? Number(req.body.deliveryLng)
              : undefined,
          maxTotalRupees:
            req.body?.maxTotalRupees !== undefined
              ? Number(req.body.maxTotalRupees)
              : undefined,
        });
        res.status(201).json(preview);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Could not preview order.",
        });
      }
    },
  );

  app.get("/api/orders", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ orders: await listOrders(req.userId!) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not load orders.",
      });
    }
  });

  app.post("/api/orders", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const order = await placeOrder(req.userId!, {
        confirmationId: String(req.body?.confirmationId ?? ""),
        explicitConfirm: Boolean(req.body?.explicitConfirm),
        renewedBudgetConfirm: Boolean(req.body?.renewedBudgetConfirm),
        maxTotalRupees:
          req.body?.maxTotalRupees !== undefined
            ? Number(req.body.maxTotalRupees)
            : undefined,
      });
      res.status(201).json(order);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Could not place order.",
      });
    }
  });

  app.get(
    "/api/orders/:orderId",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const order = await trackOrder(req.userId!, req.params.orderId);
        res.json(order);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Order not found.";
        res.status(msg.includes("another account") ? 403 : 404).json({ error: msg });
      }
    },
  );

  app.post(
    "/api/orders/:orderId/advance",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const order = await advanceOrderStatus(
          req.userId!,
          req.params.orderId,
          req.body?.status as ActiveOrderStatus | undefined,
          req.body?.note ? String(req.body.note) : undefined,
        );
        res.json(order);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not advance order.";
        res.status(msg.includes("another account") ? 403 : 400).json({ error: msg });
      }
    },
  );

  app.post(
    "/api/orders/:orderId/cancel",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const order = await cancelOrder(
          req.userId!,
          req.params.orderId,
          req.body?.reason ? String(req.body.reason) : undefined,
        );
        res.json(order);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not cancel order.";
        res.status(msg.includes("another account") ? 403 : 400).json({ error: msg });
      }
    },
  );

  // --- Group Ordering (B3) ---
  app.get("/api/groups", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ groups: await listUserGroups(req.userId!) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Could not load groups.",
      });
    }
  });

  app.post("/api/groups", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const group = await createGroupOrder(req.userId!, {
        name: String(req.body?.name ?? "Team Lunch"),
        city:
          req.body?.city && req.body.city in CITY_DEFAULT_COORDS
            ? (req.body.city as City)
            : undefined,
        deliveryAddress: req.body?.deliveryAddress
          ? String(req.body.deliveryAddress)
          : undefined,
        budgetRupees:
          req.body?.budgetRupees !== undefined && req.body?.budgetRupees !== null
            ? Number(req.body.budgetRupees)
            : null,
      });
      res.status(201).json(group);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Could not create group.",
      });
    }
  });

  app.post("/api/groups/join", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const group = await joinGroupByInviteCode(
        req.userId!,
        String(req.body?.inviteCode ?? ""),
      );
      res.json(group);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Could not join group.",
      });
    }
  });

  app.get(
    "/api/groups/:groupId",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        res.json(await getGroupOrderDetail(req.params.groupId, req.userId!));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Group not found.";
        res.status(msg.includes("not a member") ? 403 : 404).json({ error: msg });
      }
    },
  );

  app.post(
    "/api/groups/:groupId/items",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const group = await addGroupOrderItem(req.userId!, req.params.groupId, {
          dishId: String(req.body?.dishId ?? ""),
          quantity:
            req.body?.quantity !== undefined ? Number(req.body.quantity) : 1,
        });
        res.status(201).json(group);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not add item.";
        res.status(msg.includes("not a member") ? 403 : 400).json({ error: msg });
      }
    },
  );

  app.patch(
    "/api/groups/:groupId/items/:itemId",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const group = await updateGroupOrderItem(
          req.userId!,
          req.params.groupId,
          req.params.itemId,
          Number(req.body?.quantity ?? 0),
        );
        res.json(group);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not update item.";
        res.status(msg.includes("not a member") || msg.includes("only modify") ? 403 : 400).json({ error: msg });
      }
    },
  );

  app.post(
    "/api/groups/:groupId/lock",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const group = await setGroupLockState(
          req.userId!,
          req.params.groupId,
          Boolean(req.body?.locked),
        );
        res.json(group);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not update lock state.";
        const forbidden =
          msg.includes("Only the group organizer") || msg.includes("not a member");
        res.status(forbidden ? 403 : 400).json({ error: msg });
      }
    },
  );

  app.patch(
    "/api/groups/:groupId/budget",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const raw = req.body?.budgetRupees;
        const group = await setGroupBudget(
          req.userId!,
          req.params.groupId,
          raw === null || raw === undefined || raw === "" ? null : Number(raw),
        );
        res.json(group);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not update group budget.";
        const forbidden =
          msg.includes("Only the group organizer") || msg.includes("not a member");
        res.status(forbidden ? 403 : 400).json({ error: msg });
      }
    },
  );

  app.post(
    "/api/groups/:groupId/preview",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const preview = await previewGroupOrder(req.userId!, req.params.groupId);
        res.status(201).json(preview);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not preview group order.";
        const forbidden =
          msg.includes("Only the group organizer") || msg.includes("not a member");
        res.status(forbidden ? 403 : 400).json({ error: msg });
      }
    },
  );

  app.post(
    "/api/groups/:groupId/place",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await placeGroupOrder(req.userId!, req.params.groupId, {
          confirmationId: String(req.body?.confirmationId ?? ""),
          explicitConfirm: Boolean(req.body?.explicitConfirm),
          renewedBudgetConfirm: Boolean(req.body?.renewedBudgetConfirm),
        });
        res.status(201).json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not place group order.";
        const forbidden =
          msg.includes("Only the group organizer") ||
          msg.includes("not a member") ||
          msg.includes("another account") ||
          msg.includes("another group");
        res.status(forbidden ? 403 : 400).json({ error: msg });
      }
    },
  );

  // --- Saved Per-User Conversations & Streaming Gemini Agent ---
  app.get(
    "/api/conversations",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        res.json({ conversations: await listConversations(req.userId!) });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error ? err.message : "Could not load conversations.",
        });
      }
    },
  );

  app.post(
    "/api/conversations",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const title =
          typeof req.body?.title === "string" ? req.body.title : undefined;
        res.status(201).json(await createConversation(req.userId!, title));
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : "Could not create conversation.",
        });
      }
    },
  );

  app.get(
    "/api/conversations/:id",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const data = await getConversation(req.userId!, req.params.id);
        if (!data) {
          res.status(404).json({ error: "Conversation not found." });
          return;
        }
        res.json(data);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error ? err.message : "Could not load conversation.",
        });
      }
    },
  );

  app.delete(
    "/api/conversations/:id",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const ok = await deleteConversation(req.userId!, req.params.id);
        if (!ok) {
          res.status(404).json({ error: "Conversation not found." });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error ? err.message : "Could not delete conversation.",
        });
      }
    },
  );

  app.post(
    "/api/conversations/:id/messages",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const message = String(req.body?.message ?? "");
        const localPort = req.socket?.localPort;
        const mcpBaseUrl =
          localPort && localPort > 0 ? `http://127.0.0.1:${localPort}` : undefined;
        const result = await sendChatMessage({
          userId: req.userId!,
          bearerToken: req.bearerToken!,
          conversationId: req.params.id,
          message,
          mcpBaseUrl,
        });
        res.status(201).json(result);
      } catch (err) {
        console.error("Agent chat error:", err);
        if (err instanceof ProviderError) {
          res.status(err.status).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        const msg =
          err instanceof Error ? err.message : "Failed to process message.";
        const status = msg.includes("GEMINI_API_KEY") || msg.includes("No AI provider")
          ? 503
          : msg.includes("not found")
            ? 404
            : 500;
        res.status(status).json({ error: msg });
      }
    },
  );

  // Provider-independent SSE streaming endpoint (Ollama, self-hosted OpenAI-compatible, or optional Gemini)
  app.post(
    "/api/conversations/:id/stream",
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const message = String(req.body?.message ?? "");
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") {
        res.flushHeaders();
      }

      // IMPORTANT: Listen to `res.on("close")` (NOT `req.on("close")`).
      // In Node.js 18+/22+, `req.on("close")` fires immediately once express.json()
      // finishes reading the POST body, which prematurely aborts the SSE stream.
      const controller = new AbortController();
      const abortIfClientDisconnected = () => {
        if (!res.writableEnded) {
          controller.abort();
        }
      };
      res.on("close", abortIfClientDisconnected);
      req.on("aborted", abortIfClientDisconnected);

      const keepAlive = setInterval(() => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(`: ping ${Date.now()}\n\n`);
        } catch {
          // ignore broken pipe
        }
      }, 15_000);
      if (typeof keepAlive.unref === "function") {
        keepAlive.unref();
      }

      const send = (event: string, data: unknown) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${event}\n`);
          res.write(`data: ${JSON.stringify(data)}\n\n`);
        } catch {
          // ignore broken pipe
        }
      };

      try {
        const localPort = req.socket?.localPort;
        const mcpBaseUrl =
          localPort && localPort > 0 ? `http://127.0.0.1:${localPort}` : undefined;
        await streamChatMessage(
          {
            userId: req.userId!,
            bearerToken: req.bearerToken!,
            conversationId: req.params.id,
            message,
            mcpBaseUrl,
          },
          {
            signal: controller.signal,
            onEvent: send,
          },
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Streaming chat failed.";
        const code = err instanceof ProviderError ? err.code : undefined;
        const provider = err instanceof ProviderError ? err.provider : undefined;
        send("error", {
          error: msg,
          ...(code ? { code } : {}),
          ...(provider ? { provider } : {}),
        });
      } finally {
        clearInterval(keepAlive);
        res.off("close", abortIfClientDisconnected);
        req.off("aborted", abortIfClientDisconnected);
        if (!res.writableEnded) {
          res.end();
        }
      }
    },
  );

  // --- Evaluation Suite (JSON + Markdown reports) ---
  app.get("/api/eval/results", async (_req, res) => {
    try {
      const existing =
        getLatestEvalReport() ?? (await runAllIntentsEvaluation());
      res.json(existing);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Evaluation lookup failed.",
      });
    }
  });

  app.get("/api/eval/report.md", async (_req, res) => {
    try {
      if (!fs.existsSync(EVAL_REPORT_MD_PATH)) {
        await runAllIntentsEvaluation();
      }
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.sendFile(EVAL_REPORT_MD_PATH);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Evaluation report failed.",
      });
    }
  });

  app.post("/api/eval/run", async (_req, res) => {
    try {
      res.json(await runAllIntentsEvaluation());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Evaluation run failed.",
      });
    }
  });

  // --- Verified Project ZIP Download ---
  app.get("/api/project/download", (_req, res) => {
    const dataDir = path.resolve(process.cwd(), "data");
    const candidates = [
      "twiggy-genie-independent.zip",
      "twiggy-genie-final-hackathon.zip",
      "twiggy-genie-complete.zip",
    ];
    const zipPath = candidates
      .map((name) => path.resolve(dataDir, name))
      .find((candidate) => candidate.startsWith(dataDir + path.sep) && fs.existsSync(candidate));
    if (!zipPath) {
      res.status(404).json({
        error: "Project archive has not been generated yet.",
      });
      return;
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${path.basename(zipPath)}"`,
    );
    fs.createReadStream(zipPath).pipe(res);
  });

  // --- Real Streamable HTTP MCP Server at /mcp ---
  app.all("/mcp", (req, res) => {
    void handleMcpHttpRequest(req, res);
  });

  return app;
}
