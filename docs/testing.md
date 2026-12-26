# Twiggy Genie — Testing & Evaluation Guide

## Running All Checks

```bash
npm run lint     # TypeScript strict check (tsc --noEmit)
npm run test     # Vitest automated suite (uses isolated :memory: SQLite DB)
npm run build    # Production Vite bundle
npm run eval     # 40-intent evaluation through real HTTP /mcp calls
```

All tests and evaluations use `DATABASE_PATH=":memory:"`, so zero `:memory:` files, WAL/SHM artifacts, or temporary accounts are written to the project root.

## Test Coverage Summary (`tests/twiggy.test.ts`)

1. **Catalog & Dataset Fidelity**: 120 restaurants, 6 cities, 3,000 dishes, original IDs `R001`–`R120` / `D0001`–`D3000`, filtering, prompt-injection detection & sanitization.
2. **Distance-Based ETA & Pricing**: Haversine distance varying with destination coordinates, delivery fee, 5% taxes, strict grand-total budget cap enforcement.
3. **Absolute Dietary & Allergen Safety**:
   - Hard blocks across `addToCart`, `updateCartItemQuantity`, `previewOrder`, `placeOrder`, and profile tightening (`revalidateCartForUser`).
   - Conservative fail-closed handling when `allergens` or `veg_type` metadata is missing or unverified.
   - `confirmDietaryOverride` bypass blocked on REST and MCP.
4. **Auth, Tokens & User Isolation**: `scrypt` hashing, HS256 JWT signing/tamper rejection, revocable SHA-256 MCP tokens, isolated carts/previews/orders/conversations.
5. **`POST /api/eval/token`**: Fresh unique users for `veg`/`jain`/`eggetarian`/`nonveg`, `/mcp` compatibility, strict HTTP `400` validation for malformed `diet`, `allergens`, `city`, `budget`, and non-object body.
6. **5-State Order Lifecycle**: Exact transitions `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, invalid jump rejection (`PLACED → DELIVERED`), cancellation allowed in `PLACED`/`ACCEPTED`/`PREPARING` and rejected in `OUT_FOR_DELIVERY`/`DELIVERED`, event history verification.
7. **Streamable HTTP MCP Server**: HTTP `401` when unauthenticated, `tools/list` returns exact 8 mandatory tools, executes full lifecycle via `@modelcontextprotocol/sdk` `Client`.
8. **Live SSE Order Tracking**: HTTP `401` unauthenticated, real `order:updated` delivery to owning user, and **multi-user isolation** (user B never receives user A's order events).
9. **Preference Memory (G2)**: Creation from real orders, safety re-flagging after diet change, editing notes/cuisine/budget/spice, clearing memory (`cleared_before_ts`), and cross-user isolation.
10. **Hinglish & Hindi Parsing (B2)**: Quantity, budget, diet, dish, and action parsing.
11. **Group Ordering (B3) — Base + 18 Security Regression Tests**:
    - Invite generation, 24-hour invite expiry rejection, outsider `403`, organizer-only lock/unlock/budget/preview/place, `> ₹2,000` renewed confirmation.
    - **Confirmation ownership**: Individual confirmation (`prv_...`) cannot authorize group placement and group confirmation (`gprv_...`) cannot authorize individual placement; Group A confirmation cannot authorize Group B; other organizers/participants cannot reuse confirmations.
    - **Strict locking**: Preview and placement require `LOCKED`; unlocking invalidates unconsumed confirmations even if re-locked; unauthorized unlocking rejected; locked baskets reject modifications (even by organizer).
    - **Stale snapshot rejection**: Modified basket dishes, modified quantities, changed participant item allocation, changed budget (raised or tightened), and changed delivery/pricing invalidate the previous confirmation hash.
    - **Safety & budget revalidation**: Changed participant dietary restrictions, newly introduced allergen conflicts, malformed safety metadata (fail-closed), closed restaurants (even if closed after preview), and grand-total budget overruns (`subtotal + delivery + 5% tax`) are rejected.
    - **Expiry, replay & concurrency**: Expired confirmations rejected, already-consumed confirmations rejected, concurrent HTTP placement attempts create exactly 1 order, and concurrent basket modifications cannot bypass confirmation validation.
12. **Time & Weather Recommendations (B4)**: `WEATHER_DISABLED=true` returns honest `null`, mocked Open-Meteo live response parses weather accurately, network failure returns honest `unavailable` (`null`), and all picks obey diet/allergen/budget/open filters.
13. **40-Intent Evaluation Audit**: Zero dietary, allergen, budget, closed-restaurant, prompt-injection, or unauthorized violations; regression checks on intents #1, #7, and #13; honest handling of dataset gaps and ambiguous requests.

Latest run result: **42 / 42 Vitest tests passing**, `tsc --noEmit` 0 errors, production build succeeded, and 40-intent MCP E2E evaluation **32 / 40 (80%)** with **0** violations.

## Pricing Assumptions

Live Gemini cost estimates use Gemini Flash-class pricing:
- Input tokens: **$0.10 / 1M tokens** (estimated at 4 characters per token)
- Output tokens: **$0.40 / 1M tokens** (estimated at 4 characters per token)

Deterministic and MCP E2E evaluation modes report `$0.000000` honestly.
