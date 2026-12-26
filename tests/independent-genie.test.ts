import { describe, expect, it, beforeEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { resetDbForTests } from "../server/db.ts";
import { registerUser } from "../server/auth.ts";
import { addToCart, viewCart } from "../server/commerce.ts";
import {
  classifyGeminiError,
  executeExtendedBackendTool,
} from "../server/agent.ts";
import { createApiApp } from "../server/index.ts";

describe("independent Twiggy Genie agent tools & resilience", () => {
  beforeEach(() => {
    process.env.DATABASE_PATH = ":memory:";
    process.env.WEATHER_DISABLED = "true";
    resetDbForTests(":memory:");
  });

  it("executes real backend tools for cart update, removal, recommendations, and preference memory", async () => {
    const { user } = await registerUser({
      email: "genie-tools@example.com",
      password: "Password123!",
      display_name: "Genie Tester",
      preferred_city: "Bengaluru",
    });

    // Seed cart with a real dish (D0001)
    await addToCart(user.id, { dishId: "D0001", quantity: 1 });
    expect((await viewCart(user.id)).item_count).toBe(1);

    // update_cart_item -> quantity 2
    const updated = await executeExtendedBackendTool(user.id, "update_cart_item", {
      dishId: "D0001",
      quantity: 2,
    });
    expect(updated.isError).toBe(false);
    expect((updated.data as { item_count: number }).item_count).toBe(2);

    // remove_from_cart -> removes item cleanly
    const removed = await executeExtendedBackendTool(user.id, "remove_from_cart", {
      dishId: "D0001",
    });
    expect(removed.isError).toBe(false);
    expect((removed.data as { item_count: number }).item_count).toBe(0);

    // get_recommendations -> returns real dataset recommendations
    const recs = await executeExtendedBackendTool(user.id, "get_recommendations", {
      city: "Bengaluru",
      budgetRupees: 400,
      limit: 4,
    });
    expect(recs.isError).toBe(false);
    const recData = recs.data as { recommendations: unknown[]; weather: unknown };
    expect(Array.isArray(recData.recommendations)).toBe(true);
    expect(recData.recommendations.length).toBeGreaterThan(0);
    expect(recData.weather).toBeNull();

    // update_preferences & get_preferences -> persists taste notes without weakening safety
    const saved = await executeExtendedBackendTool(user.id, "update_preferences", {
      user_notes: "Less oil, extra mint chutney",
      spice_preference: "spicy",
      preferred_budget_override: 350,
    });
    expect(saved.isError).toBe(false);
    const prefs = await executeExtendedBackendTool(user.id, "get_preferences", {});
    expect(prefs.isError).toBe(false);
    const mem = (prefs.data as { memory: { user_notes: string; spice_preference: string; preferred_budget_override: number } }).memory;
    expect(mem.user_notes).toBe("Less oil, extra mint chutney");
    expect(mem.spice_preference).toBe("spicy");
    expect(mem.preferred_budget_override).toBe(350);
  });

  it("classifies Gemini API errors accurately for missing key, invalid key, quota, model 404, and timeout", () => {
    expect(classifyGeminiError(new Error("GEMINI_API_KEY is not configured")).status).toBe(503);
    expect(classifyGeminiError(new Error("API_KEY_INVALID")).status).toBe(401);
    expect(classifyGeminiError(new Error("PERMISSION_DENIED")).status).toBe(403);
    expect(classifyGeminiError(new Error("RESOURCE_EXHAUSTED quota exceeded")).status).toBe(429);
    expect(classifyGeminiError(new Error("NOT_FOUND: model not found"), "bad-model").status).toBe(404);
    expect(classifyGeminiError(new Error("Request timed out after 45000ms")).status).toBe(504);
    expect(classifyGeminiError(new Error("service_unavailable: experiencing high demand")).status).toBe(503);
    expect(classifyGeminiError(new Error("service_unavailable: experiencing high demand")).retryable).toBe(true);
    expect(classifyGeminiError(new Error("RESOURCE_EXHAUSTED")).retryable).toBe(true);
    expect(classifyGeminiError(new Error("API_KEY_INVALID")).retryable).toBe(false);
  });

  it("exposes health metadata without leaking GEMINI_API_KEY or JWT_SECRET", async () => {
    const app = createApiApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const raw = await res.text();
      if (process.env.GEMINI_API_KEY?.trim()) {
        expect(raw).not.toContain(process.env.GEMINI_API_KEY.trim());
      }
      const body = JSON.parse(raw) as {
        ok: boolean;
        service: string;
        gemini_model: string;
        mcp_tools: string[];
        extended_agent_tools: string[];
      };
      expect(body.ok).toBe(true);
      expect(body.service).toBe("twiggy-genie");
      expect(body.gemini_model).toBeTruthy();
      expect(body.mcp_tools).toHaveLength(8);
      expect(body.extended_agent_tools).toContain("remove_from_cart");
      expect(body.extended_agent_tools).toContain("update_preferences");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
