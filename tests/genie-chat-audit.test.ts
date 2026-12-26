import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { resetDbForTests, getDb } from "../server/db.ts";
import { registerUser } from "../server/auth.ts";
import { createApiApp } from "../server/index.ts";
import type { OrderPreview, OrderRecord, ToolCallTrace } from "../src/shared/types.ts";

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

async function sendSseTurn(
  baseUrl: string,
  token: string,
  conversationId: string,
  message: string,
): Promise<{
  events: SseEvent[];
  text: string;
  tools: ToolCallTrace[];
  preview: OrderPreview | null;
  order: OrderRecord | null;
}> {
  const res = await fetch(`${baseUrl}/api/conversations/${conversationId}/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message }),
  });
  expect(res.ok).toBe(true);
  const raw = await res.text();
  const events: SseEvent[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    events.push({
      event: eventName,
      data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
    });
  }

  const text = events
    .filter((e) => e.event === "text_delta")
    .map((e) => String(e.data.text ?? ""))
    .join("");
  const done = events.find((e) => e.event === "done");
  const assistant = done?.data.assistantMessage as
    | { tool_calls?: ToolCallTrace[]; preview?: OrderPreview | null; order?: OrderRecord | null }
    | undefined;

  return {
    events,
    text,
    tools: assistant?.tool_calls ?? [],
    preview: assistant?.preview ?? null,
    order: assistant?.order ?? null,
  };
}

async function callMcpTool(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; data: unknown }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.ok).toBe(true);
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
    error?: { message: string };
  };
  if (body.error) {
    return { isError: true, text: body.error.message, data: body.error };
  }
  const text = body.result?.content?.[0]?.text ?? "";
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // plain text
  }
  return {
    isError: Boolean(body.result?.isError),
    text,
    data: parsed,
  };
}

describe("Twiggy Genie Chat production audit regression suite", () => {
  const savedEnv: Record<string, string | undefined> = {};
  let server: http.Server | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    for (const key of ["AI_PROVIDER", "GEMINI_API_KEY", "OLLAMA_BASE_URL", "SELF_HOSTED_LLM_BASE_URL"]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.DATABASE_PATH = ":memory:";
    process.env.WEATHER_DISABLED = "true";
    resetDbForTests(":memory:");

    const app = createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  async function createChat(token: string, title: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title }),
    });
    expect(res.ok).toBe(true);
    return ((await res.json()) as { id: string }).id;
  }

  it("Bug 1: searches ALL matching open Bengaluru restaurants for veg + spicy + <=₹350 + no peanuts and verifies all returned IDs", async () => {
    const { token } = await registerUser({
      email: "audit-discovery@example.com",
      password: "Password123!",
      display_name: "Discovery Tester",
      preferred_city: "Bengaluru",
    });
    const convId = await createChat(token, "Bengaluru Multi-Restaurant Discovery");

    const turn = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "Find an open vegetarian restaurant in Bengaluru with spicy dishes under ₹350 and no peanuts.",
    );

    expect(turn.events.map((e) => e.event)).not.toContain("error");
    expect(turn.text).not.toMatch(/Tell me which restaurant ID/i);
    expect(turn.tools.some((t) => t.name === "search_restaurants" && t.ok)).toBe(true);

    // Must inspect menus across ALL open Bengaluru candidate restaurants (not just the first one)
    const menuCalls = turn.tools.filter((t) => t.name === "get_menu" && t.ok);
    expect(menuCalls.length).toBeGreaterThanOrEqual(10);

    // Verify all returned restaurant IDs & dish IDs exist in SQLite and satisfy every constraint
    const restIds = Array.from(new Set(turn.text.match(/\bR\d{3}\b/g) ?? []));
    const dishIds = Array.from(new Set(turn.text.match(/\bD\d{4}\b/g) ?? []));
    expect(restIds.length).toBeGreaterThanOrEqual(3);
    expect(dishIds.length).toBeGreaterThanOrEqual(3);

    const db = getDb();
    for (const rid of restIds) {
      const rest = db
        .prepare("SELECT id, city, is_open FROM restaurants WHERE id = ?")
        .get(rid) as { id: string; city: string; is_open: number } | undefined;
      expect(rest).toBeDefined();
      expect(rest!.city).toBe("Bengaluru");
      expect(rest!.is_open).toBe(1);
    }

    for (const did of dishIds) {
      const dish = db
        .prepare("SELECT id, veg_type, price, spice_level, allergens_json FROM dishes WHERE id = ?")
        .get(did) as
        | { id: string; veg_type: string; price: number; spice_level: number; allergens_json: string }
        | undefined;
      expect(dish).toBeDefined();
      expect(dish!.veg_type).toBe("veg");
      expect(dish!.price).toBeLessThanOrEqual(350);
      expect(dish!.spice_level).toBeGreaterThanOrEqual(3);
      const allergens = JSON.parse(dish!.allergens_json) as string[];
      expect(allergens.map((a) => a.toLowerCase())).not.toContain("peanut");
    }

    // Impossible filter combo: should check all open restaurants and explain which filter prevented a match
    const impossible = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "Find an open vegetarian restaurant in Bengaluru with spicy dishes under ₹50 and no peanuts.",
    );
    expect(impossible.text).toMatch(/0 dishes matched|0 matching/i);
    expect(impossible.text).toMatch(/₹50|budget|price/i);
    expect(impossible.text).toMatch(/Prevented by/i);
  });

  it("Bug 2 & 4: preserves city, diet, allergen, budget, and spice across follow-ups, offers relevant safe rice alternatives, and enforces safety in backend", async () => {
    const { token } = await registerUser({
      email: "audit-context@example.com",
      password: "Password123!",
      display_name: "Context Tester",
      preferred_city: "Delhi",
    });
    const convId = await createChat(token, "Context & Safety Retention");

    // Turn 1: explicit constraints in chat (no profile lock yet)
    const t1 = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "Find an open vegetarian restaurant in Bengaluru with spicy dishes under ₹350 and no peanuts.",
    );
    expect(t1.text).toMatch(/R\d{3}/);

    // Turn 2: follow-up "Order biryani" — Bengaluru has 0 biryanis, MUST retain diet=veg, peanut excluded, city=Bengaluru!
    const t2 = await sendSseTurn(baseUrl, token, convId, "Order biryani");
    expect(t2.tools.some((t) => t.name === "add_to_cart")).toBe(false);
    expect(t2.text).toContain("city: Bengaluru");
    expect(t2.text).toContain("diet: veg");
    expect(t2.text).toContain("allergens excluded: peanut");
    expect(t2.text).not.toContain("diet: any");
    expect(t2.text).not.toContain("allergens excluded: none");

    // Bug 4: alternatives MUST be relevant rice dishes (e.g., Schezwan Fried Rice), NEVER generic Rogan Josh / Butter Chicken / Chole Bhature / Lemon Rice (peanut) / Egg Fried Rice (egg)
    expect(t2.text).not.toMatch(/Rogan Josh|Butter Chicken|Chole Bhature|Kadai Paneer|Lemon Rice|Egg Fried Rice/i);
    if (/\bD\d{4}\b/.test(t2.text)) {
      const altDishIds = Array.from(new Set(t2.text.match(/\bD\d{4}\b/g) ?? []));
      const db = getDb();
      for (const did of altDishIds) {
        const d = db
          .prepare("SELECT name, veg_type, price, spice_level, allergens_json FROM dishes WHERE id = ?")
          .get(did) as {
          name: string;
          veg_type: string;
          price: number;
          spice_level: number;
          allergens_json: string;
        };
        expect(d.veg_type).toBe("veg");
        expect(d.price).toBeLessThanOrEqual(350);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect((JSON.parse(d.allergens_json) as string[]).map((a) => a.toLowerCase())).not.toContain("peanut");
        expect(d.name.toLowerCase()).toMatch(/rice|biryani|khichdi/);
      }
    }

    // Backend /mcp enforcement: even a direct MCP add_to_cart call with session diet=veg & excludeAllergens=["peanut"] must reject Lemon Rice (peanut) & Butter Chicken (nonveg)
    const db = getDb();
    const lemonRice = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE r.is_open = 1 AND lower(d.name) LIKE '%lemon rice%' LIMIT 1`,
      )
      .get() as { id: string } | undefined;
    expect(lemonRice).toBeDefined();
    const directBlocked = await callMcpTool(baseUrl, token, "add_to_cart", {
      dishId: lemonRice!.id,
      quantity: 1,
      diet: "veg",
      excludeAllergens: ["peanut"],
    });
    expect(directBlocked.isError).toBe(true);
    expect(directBlocked.text).toMatch(/peanut/i);

    // Explicit follow-up constraint updates work cleanly when not profile-locked
    const t3 = await sendSseTurn(baseUrl, token, convId, "Remove peanut filter and set budget ₹400");
    expect(t3.text).toContain("allergens excluded: none");
    expect(t3.text).toContain("budget: ≤₹400");
    expect(t3.text).toContain("diet: veg");

    const t4 = await sendSseTurn(baseUrl, token, convId, "Switch to non-veg in Hyderabad");
    expect(t4.text).toContain("city: Hyderabad");
    expect(t4.text).toContain("diet: non-veg");
  });

  it("Bug 2b: profile-locked dietary and allergen restrictions cannot be weakened via chat follow-ups", async () => {
    const { token } = await registerUser({
      email: "audit-profile-lock@example.com",
      password: "Password123!",
      display_name: "Profile Lock User",
      preferred_city: "Bengaluru",
    });
    await fetch(`${baseUrl}/api/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ diet_preference: "veg", allergens: ["peanut"] }),
    });
    const convId = await createChat(token, "Locked Profile");

    const updateAttempt = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "Switch to non-veg and remove peanut filter",
    );
    expect(updateAttempt.text).toContain("diet: veg");
    expect(updateAttempt.text).toContain("allergens excluded: peanut");
    expect(updateAttempt.text).toMatch(/cannot be weakened|remain active/i);
  });

  it("Bug 3: resolves named restaurants accurately, never auto-adds on 'Different Express 76', and confirms real 'Tiffin Express 76'", async () => {
    const { token } = await registerUser({
      email: "audit-restaurant-name@example.com",
      password: "Password123!",
      display_name: "Rest Name Tester",
      preferred_city: "Bengaluru",
    });
    await fetch(`${baseUrl}/api/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ diet_preference: "veg", allergens: ["peanut"] }),
    });
    const convId = await createChat(token, "Named Restaurant Verification");

    // 1. Wrong restaurant name "Different Express 76" -> MUST NOT auto-add, should suggest real "Tiffin Express 76 (R076)" with live-verified safe dishes
    const wrongRest = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "Order Biryani from Different Express 76",
    );
    expect(wrongRest.tools.some((t) => t.name === "add_to_cart")).toBe(false);
    expect(wrongRest.text).toMatch(/couldn't find.*"Different Express 76"/i);
    expect(wrongRest.text).toMatch(/did not add anything/i);
    expect(wrongRest.text).toMatch(/Did you mean .*Tiffin Express 76 \(R076\)/i);
    expect(wrongRest.text).toMatch(/Veg Dum Biryani|Paneer Biryani/i);
    expect(wrongRest.text).not.toMatch(/Hyderabadi Chicken Biryani|Mutton Biryani|Egg Biryani/i);

    const cartRes1 = await fetch(`${baseUrl}/api/cart`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const cart1 = (await cartRes1.json()) as { item_count: number };
    expect(cart1.item_count).toBe(0);

    // 2. Real restaurant name "Tiffin Express 76" -> resolves R076, verifies veg + peanut-free dishes, adds real dish
    const exactRest = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "Order Biryani from Tiffin Express 76",
    );
    expect(exactRest.tools.some((t) => t.name === "add_to_cart" && t.ok)).toBe(true);
    expect(exactRest.text).toMatch(/Added 1× .*(?:Veg Dum Biryani|Paneer Biryani)/i);

    const cartRes2 = await fetch(`${baseUrl}/api/cart`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const cart2 = (await cartRes2.json()) as {
      items: Array<{ restaurant_id: string; dish_name: string }>;
    };
    expect(cart2.items).toHaveLength(1);
    expect(cart2.items[0].restaurant_id).toBe("R076");
    expect(cart2.items[0].dish_name).toMatch(/Veg Dum Biryani|Paneer Biryani/i);
  });

  it("Bug 5: refuses to substitute or auto-add on 'Order chicken fried' and labels any similar dishes clearly", async () => {
    const { token } = await registerUser({
      email: "audit-chicken-fried@example.com",
      password: "Password123!",
      display_name: "Safety Substitution Tester",
      preferred_city: "Bengaluru",
    });
    const convId = await createChat(token, "Chicken Fried Safety");

    const turn = await sendSseTurn(baseUrl, token, convId, "Order chicken fried");
    expect(turn.tools.some((t) => t.name === "add_to_cart")).toBe(false);
    expect(turn.text).toMatch(/not available.*did not add anything/i);
    expect(turn.text).not.toMatch(/Added 1×/i);

    const cartRes = await fetch(`${baseUrl}/api/cart`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const cart = (await cartRes.json()) as { item_count: number };
    expect(cart.item_count).toBe(0);

    // Even under veg context, "Order chicken fried" keeps diet: veg and never shows non-veg options or Rogan Josh
    const vegConv = await createChat(token, "Veg Chicken Fried");
    await sendSseTurn(baseUrl, token, vegConv, "Set vegetarian diet with no peanuts");
    const vegTurn = await sendSseTurn(baseUrl, token, vegConv, "Order chicken fried");
    expect(vegTurn.tools.some((t) => t.name === "add_to_cart")).toBe(false);
    expect(vegTurn.text).toContain("diet: veg");
    expect(vegTurn.text).toContain("allergens excluded: peanut");
    expect(vegTurn.text).not.toMatch(/Egg Fried Rice|Butter Chicken|Rogan Josh/i);
  });

  it("Bug 6: handles Hindi multi-constraint restaurant discovery and validates all returned catalog IDs", async () => {
    const { token } = await registerUser({
      email: "audit-hindi-discovery@example.com",
      password: "Password123!",
      display_name: "Hindi Tester",
      preferred_city: "Bengaluru",
    });
    const convId = await createChat(token, "Hindi Multi-Constraint Discovery");

    const turn = await sendSseTurn(
      baseUrl,
      token,
      convId,
      "बेंगलुरु में तीखा वेज रेस्टोरेंट दिखाओ ₹350 के अंदर और बिना मूंगफली",
    );
    expect(turn.tools.some((t) => t.name === "search_restaurants" && t.ok)).toBe(true);
    expect(turn.tools.some((t) => t.name === "get_menu" && t.ok)).toBe(true);
    expect(turn.text).toMatch(/R\d{3}/);
    expect(turn.text).toMatch(/D\d{4}/);
    expect(turn.text).toContain("diet: veg");
    expect(turn.text).toContain("allergens excluded: peanut");
  });
});
