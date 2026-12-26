# Twiggy Genie — System Architecture

## High-Level Flow

```
Browser (React 19 + Vite + Tailwind v4)
  ├── REST API (/api/*) ──────────────────┐
  ├── Chat SSE (/api/conversations/:id/stream)
  ├── Live Order/Group SSE (/api/orders/stream)
  └── Voice (Web Speech STT/TTS)          ▼
                                Express Server (server/index.ts)
                                  ├── Auth & Eval Tokens (server/auth.ts)
                                  ├── Commerce & Safety Engine (server/commerce.ts)
                                  ├── Group Ordering (server/groups.ts)
                                  ├── Preference Memory (server/memory.ts)
                                  ├── Time/Weather Recs (server/recommendations.ts)
                                  ├── SSE Realtime Hub (server/realtime.ts)
                                  ├── MCP Server (/mcp) (server/mcp.ts)
                                  ├── Gemini Agent (server/agent.ts)
                                  └── 40-Intent Evaluator (server/eval.ts)
                                          │
                                          ▼
                            Node SQLite (node:sqlite)
                        (Companion Postgres SQL in drizzle/)
```

## Key Architectural Decisions

1. **Shared Safety & Pricing Domain (`src/shared/ordering.ts`)**:
   - Diet, Jain, allergen (fail-closed on missing metadata), Haversine distance ETA, delivery fee, 5% tax, `> ₹2,000` renewed confirmation, lifecycle transitions, and prompt-injection detection live in a single pure module shared by backend, MCP, evaluator, and UI.
2. **No-Override Dietary & Allergen Defense-in-Depth**:
   - Every mutation boundary (`addToCart`, `updateCartItemQuantity`, `previewOrder`, `placeOrder`, `addGroupOrderItem`, `updateGroupOrderItem`, `previewGroupOrder`, `placeGroupOrder`, `PUT /api/profile`) re-checks the live `dishes` and `users` rows. Generic override flags are ignored and removed.
3. **Stateless Protected Streamable HTTP MCP (`/mcp`)**:
   - Uses `@modelcontextprotocol/sdk` `McpServer` + `StreamableHTTPServerTransport` bound strictly to the authenticated Bearer user. Supports session JWTs, revocable SHA-256-hashed personal tokens, and isolated `POST /api/eval/token` accounts.
4. **Genuine SSE Streaming**:
   - Both `/api/conversations/:id/stream` (Gemini deltas + MCP tool traces) and `/api/orders/stream` (live order/group events) use `fetch` + `ReadableStream` on the client so the Bearer JWT stays in the `Authorization` header (never leaked into query strings).
5. **Cloud Run / Persistence Trade-off**:
   - Built-in `node:sqlite` keeps local setup zero-dependency and tests completely isolated (`:memory:`). For multi-instance Cloud Run persistence, `drizzle/migrations/0001_twiggy_genie_core.sql` and `0002_twiggy_genie_v2.sql` provide the matching PostgreSQL/Supabase schema with RLS policies.
6. **Group Confirmation Binding, Locking & Snapshot Integrity (`server/groups.ts`, `server/db.ts`)**:
   - Group previews require the group to be `LOCKED`, reject any basket modifications while `LOCKED`/`ORDERED`/`CANCELLED` (even by the organizer), and expire unconsumed previews when unlocked.
   - `order_previews` stores `group_id`, `snapshot_hash` (SHA-256 over canonical sorted members, live profiles, sorted items, quantities, allocations, coordinates, budget, and recalculated totals), and `snapshot_json`.
   - `assertConfirmationUsable()` enforces exact directionality (`group_id === null` for individual orders, `group_id === targetGroupId` for group orders), ownership, expiry, and single-use claiming.
   - `placeGroupOrder()` runs inside a `BEGIN IMMEDIATE` transaction, re-reads live DB state, verifies `LOCKED`, compares `snapshot_hash`, revalidates every participant's safety metadata (failing closed on invalid JSON or unknown `veg_type`), revalidates restaurant open status and grand-total budget cap, atomically claims the preview (`used_at IS NULL`) and group (`status = 'LOCKED'`), and inserts into `orders` protected by `idx_orders_unique_group`.
