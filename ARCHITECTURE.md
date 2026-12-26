# Twiggy Genie — System Architecture

Twiggy Genie is a full-stack, safety-first AI food ordering platform and protected Model Context Protocol (MCP) server built with **React 19 + TypeScript + Vite**, **Node.js 22 + Express**, **Drizzle ORM**, and **PostgreSQL** (with an automatic `node:sqlite` fallback for zero-config local runs and `:memory:` automated tests).

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  subgraph Client["Frontend — React 19 SPA (Vite + Tailwind v4)"]
    UI["Views: Discover · Cart & Orders · Group Order · MCP & Eval · Profile"]
    ChatUI["GenieChatView + SSE Stream Reader"]
    Voice["VoiceControls (Web Speech STT / TTS + Pre-Dialog Permission UI)"]
    FirebaseWeb["Firebase Web SDK (Google Sign-In)"]
  end

  subgraph Backend["Backend — Node.js 22 + Express (server.ts / server/index.ts)"]
    Auth["Auth & Tokens (server/auth.ts)\nscrypt · HS256 JWT · tg_mcp_ SHA-256 · Eval Tokens"]
    Commerce["Commerce & Safety Engine (server/commerce.ts)\nCart · Preview · Place · Track · Cancel · Simulator"]
    Groups["Group Ordering (server/groups.ts)\nInvites · Lock · SHA-256 Snapshot · Atomic Checkout"]
    Memory["Preference Memory (server/memory.ts)"]
    Recs["Contextual Recs (server/recommendations.ts)\nAsia/Kolkata Meal Period + Weather"]
    Shared["Shared Pure Domain (src/shared/)\nordering.ts · hinglish.ts · profile.ts"]
    SSEHub["Realtime SSE Hub (server/realtime.ts)\nGET /api/orders/stream"]

    subgraph Genie["Genie Chat Orchestration"]
      Agent["Stream Orchestrator (server/agent.ts)"]
      LocalChat["Built-In Rule Engine (server/local-chat.ts)\nDefault AI_PROVIDER=local (EN / HI / Hinglish)"]
      LlmAdapters["Optional External Adapters (server/llm.ts)\nOllama · OpenAI-Compatible · Gemini"]
    end

    McpServer["Protected Streamable HTTP MCP Server (/mcp)\n8 Tools + RFC 9728 /.well-known/oauth-protected-resource"]
  end

  subgraph Storage["Dual Database Layer"]
    DbInit["Idempotent Schema Initializer (src/db/init.ts)\nAdvisory Lock + Non-Destructive DDL + Seed"]
    Postgres["PostgreSQL (Drizzle ORM + resilient pg.Pool)\nRender PostgreSQL / Cloud SQL"]
    Sqlite["SQLite Fallback (node:sqlite)\nLocal file or :memory:"]
  end

  subgraph External["External Integrations"]
    Weather["Open-Meteo (default) / OpenWeather API"]
    FirebaseAdmin["Firebase Admin Auth (ID token verification)"]
    ExtLLM["Optional Ollama / Self-Hosted LLM / Gemini API"]
    ExtMCP["External MCP Clients (Bearer Auth)"]
  end

  UI -->|REST + Bearer JWT| Auth
  UI -->|REST + Bearer JWT| Commerce
  UI -->|REST + Bearer JWT| Groups
  UI -->|REST| Recs
  UI -->|Fetch SSE + Bearer JWT| SSEHub
  Voice -->|Transcripts / TTS| ChatUI
  ChatUI -->|POST /api/conversations/:id/stream| Agent
  FirebaseWeb -->|Google ID Token -> POST /api/auth/firebase| Auth

  Agent -->|Default| LocalChat
  Agent -->|Optional| LlmAdapters
  LlmAdapters -.-> ExtLLM

  LocalChat -->|@modelcontextprotocol/sdk HTTP + Bearer| McpServer
  LlmAdapters -->|@modelcontextprotocol/sdk HTTP + Bearer| McpServer
  LocalChat -->|Extended Tools| Commerce
  LocalChat -->|Extended Tools| Recs
  LocalChat -->|Extended Tools| Memory
  ExtMCP -->|POST /mcp + Bearer| McpServer

  McpServer --> Commerce
  Commerce --> Shared
  Groups --> Shared
  Commerce --> SSEHub
  Groups --> SSEHub

  Auth --> DbInit
  Commerce --> DbInit
  Groups --> DbInit
  Memory --> DbInit
  Agent --> DbInit

  DbInit -->|SQL_HOST set| Postgres
  DbInit -->|SQL_HOST unset or :memory:| Sqlite

  Recs -->|Optional live fetch| Weather
  Auth -->|Verify Google ID token| FirebaseAdmin
```

---

## 2. Data Model & Key Relationships

All 15 tables are defined canonically in `src/db/schema.ts` for PostgreSQL (Drizzle ORM) and mirrored in `server/db.ts` for the `node:sqlite` fallback.

```mermaid
erDiagram
  users ||--o| carts : "owns active cart"
  users ||--o{ cart_items : "has items"
  users ||--o{ order_previews : "creates quotes"
  users ||--o{ orders : "places"
  users ||--o{ conversations : "owns chats"
  users ||--o{ conversation_messages : "authors / receives"
  users ||--o{ oauth_tokens : "issues revocable MCP tokens"
  users ||--o| user_preference_memory : "stores taste overrides"
  users ||--o{ group_orders : "organizes"
  users ||--o{ group_order_members : "joins"
  users ||--o{ group_order_items : "contributes"

  restaurants ||--o{ dishes : "serves (cascade delete)"
  restaurants ||--o{ cart_items : "referenced by"
  dishes ||--o{ cart_items : "selected in"

  order_previews ||--o| orders : "converted 1:1 via preview_id"
  orders ||--o{ order_events : "audit timeline (cascade)"
  conversations ||--o{ conversation_messages : "contains (cascade)"

  group_orders ||--o{ group_order_members : "has participants (cascade)"
  group_orders ||--o{ group_order_items : "collects basket items (cascade)"
  group_orders ||--o| orders : "linked single order (idx_orders_unique_group)"
```

### Core Table Responsibilities

- **Catalog (`restaurants`, `dishes`)**: 120 restaurants (`R001`–`R120`) across 6 Indian cities and 3,000 dishes (`D0001`–`D3000`). Includes `sanitized_description` and `prompt_injection_detected` flags computed during catalog seeding.
- **Identity & Access (`users`, `oauth_tokens`)**: User profile (`diet_preference`, `allergens_json`, `preferred_city`, `budget_rupees`, `delivery_address/lat/lng`), `scrypt` password hashes, optional Firebase `uid`, and SHA-256 hashed `tg_mcp_*` MCP tokens with expiration and `revoked_at`.
- **Ordering (`carts`, `cart_items`, `order_previews`, `orders`, `order_events`)**:
  - `cart_items` enforces `CHECK (quantity > 0 AND quantity <= 50)` and `UNIQUE (user_id, dish_id)`.
  - `order_previews` stores a 30-minute expiring quote (`expires_at`), single-use lock (`used_at`), `requires_renewed_confirmation` (`total > ₹2,000`), and optional `group_id` + `snapshot_hash` + `snapshot_json`.
  - `orders` enforces `preview_id UNIQUE`, partial unique index `idx_orders_unique_group` (`WHERE group_id IS NOT NULL`), and persisted `order_events` tracking the 5-state lifecycle.
- **Group Ordering (`group_orders`, `group_order_members`, `group_order_items`)**:
  - `group_orders` manages `OPEN | LOCKED | ORDERED | CANCELLED` status, 24-hour expiring `invite_code` (`TG-XXXXXX`), shared delivery coordinates, and organizer `budget_rupees`.
  - `group_order_members` freezes `diet_snapshot` and `allergens_snapshot_json` per participant alongside live profile checks.
  - `group_order_items` enforces `UNIQUE (group_id, user_id, dish_id)` and quantity bounds (`1..50`).
- **Chat & Personalization (`conversations`, `conversation_messages`, `user_preference_memory`)**:
  - Persists user and assistant turns, serialized `tool_calls_json`, and interactive `preview_json` / `order_json` cards.
  - Stores order-derived preference summaries plus user-editable/clearable `user_overrides_json`.

---

## 3. Main API & MCP Request Flows

### A. Genie Chat Turn & MCP Execution (`POST /api/conversations/:id/stream`)

1. Client sends an authenticated `POST` request with `Authorization: Bearer <jwt>` and opens a `fetch` `ReadableStream` SSE connection (no tokens in query parameters).
2. `server/agent.ts` immediately persists the user message and emits `user_message`.
3. `resolveActiveProvider()` selects `AI_PROVIDER`:
   - **`local` (default)**: Routes to `server/local-chat.ts` (`twiggy-rule-engine-v1`), parsing English, Hindi (Devanagari), and Hinglish constraints (`src/shared/hinglish.ts`), conversation context, and safety rules with **$0 API cost and zero external keys**.
   - **`ollama` / `openai_compatible` / `gemini` (optional)**: Routes to `server/llm.ts` streaming adapters with tool declarations.
4. For the 8 mandatory commerce tools, both local and LLM engines call `POST /mcp` over HTTP using `@modelcontextprotocol/sdk` (`Client` + `StreamableHTTPClientTransport`) carrying the user's own Bearer token. Extended tools (`remove_from_cart`, `update_cart_item`, `get_recommendations`, `get_preferences`, `update_preferences`) run directly against user-scoped backend services.
5. `tool_start`, `tool_result`, `preview`, `order`, `text_delta`, and `done` events stream to the UI and persist to `conversation_messages`.

### B. Order Checkout & Live Lifecycle Tracking

1. **Cart & Revalidation**: `POST /api/cart/items` and `PATCH /api/cart/items/:dishId` enforce open-restaurant checks and fail-closed dietary/allergen validation. Profile edits (`PUT /api/profile`) immediately revalidate existing cart items.
2. **Preview (`POST /api/orders/preview` or MCP `preview_order`)**: Computes subtotal, distance-based Haversine ETA (`prep_minutes + travel_minutes`), distance-tiered delivery fee, 5% taxes, enforces any `maxTotalRupees` against the **grand total**, flags `requires_renewed_confirmation` if `> ₹2,000`, and mints a single-use `confirmation_id` valid for 30 minutes.
3. **Placement (`POST /api/orders` or MCP `place_order`)**: Requires `explicitConfirm: true` (and `renewedBudgetConfirm: true` if `> ₹2,000`), revalidates live DB dish/restaurant/user state, claims the preview atomically (`used_at IS NULL`), clears the cart, inserts `orders` + `order_events`, and broadcasts `order:created` via SSE.
4. **Live Progress (`GET /api/orders/stream`)**: Authenticated SSE stream sends initial order state and live `order:updated` / `order:cancelled` / `group:updated` events as `startOrderLifecycleSimulator()` advances active orders (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`). Cancellation is permitted only before `OUT_FOR_DELIVERY`.

### C. Protected MCP Endpoint (`POST /mcp`)

- Discovery metadata is exposed at `GET /.well-known/oauth-protected-resource` (RFC 9728) and docs at `/docs/mcp.md`.
- Every `/mcp` request requires `Authorization: Bearer <token>` (JWT, `tg_mcp_` personal token, or `/api/eval/token`), binds a stateless `StreamableHTTPServerTransport` to `resolved.userId`, and exposes exactly 8 tools:
  `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

---

## 4. Security & Authentication Design

- **Password & Token Security**:
  - Account passwords use per-user 16-byte random salt + `crypto.scryptSync(..., 64)` compared with `crypto.timingSafeEqual`.
  - Session tokens use HS256 JWTs signed with `JWT_SECRET` (required in production; ephemeral CSPRNG secret only in non-production local dev) and 7-day expiry.
  - Personal MCP tokens (`tg_mcp_<hex>`) are stored strictly as SHA-256 hashes in `oauth_tokens`, expire after 30 days, and support instant revocation.
  - Google Sign-In verifies Firebase ID tokens server-side (`firebase-admin` in `POST /api/auth/firebase`) before issuing an app JWT.
  - `POST /api/eval/token` creates an isolated `usr_eval_*` user per request for automated benchmarks without exposing shared credentials.
- **No-Override Dietary & Allergen Safety (Fail-Closed)**:
  - Any missing or unparseable dish `veg_type` or `allergens_json` metadata is rejected fail-closed in `src/shared/ordering.ts`.
  - Override flags in HTTP/MCP payloads are ignored; safety cannot be bypassed at add-to-cart, update, preview, placement, or group checkout.
- **Prompt Injection Defense**:
  - `sanitizeUntrustedDescription()` strips/redacts embedded directive lines inside restaurant descriptions and marks `prompt_injection_detected`.
  - Tool inputs (like `deliveryAddress`) never copy text from catalog descriptions, and system prompts classify catalog strings as untrusted data.
- **Group Basket Snapshot Integrity**:
  - Previews require `group_orders.status === 'LOCKED'`.
  - `snapshot_hash` (SHA-256 over canonical sorted members, live profiles, items, quantities, allocations, delivery coordinates, budget, and totals) must match live database state during `placeGroupOrder()`.
- **Non-Destructive PostgreSQL Initialization**:
  - `src/db/init.ts` acquires `pg_advisory_lock(74208193)`, checks `information_schema.tables`, `pg_constraint`, and `pg_indexes`, rejects any `DROP` / `TRUNCATE` / `DELETE` / `UPDATE` DDL via `isNonDestructivePgDdl()`, and executes only `IF NOT EXISTS` / duplicate-safe statements.

---

## 5. Technical Trade-offs & Limitations

- **Single-Instance Realtime State**: `server/realtime.ts` (SSE subscriber maps) and the interval-based `startOrderLifecycleSimulator()` run in Node process memory. Scaling beyond 1 web instance requires `--max-instances 1` or introducing external pub/sub (e.g., Redis) and a distributed job scheduler.
- **Simulated Fulfillment & No Payment Gateway**: Checkout creates simulated `PLACED` orders and advances lifecycle states on a timer without real payment processing (UPI/cards) or external courier/POS dispatch.
- **SQLite Fallback Ephemerality**: When `SQL_HOST` / `SQL_USER` / `SQL_DB_NAME` are unset, data writes to `./data/twiggy-genie.sqlite`, which is ephemeral on stateless container hosts like Render Free Docker unless PostgreSQL environment variables are set.
- **Browser Voice API Variance**: `VoiceControls.tsx` wraps browser Web Speech STT/TTS (`en-IN`, `hi-IN`, `en-US`) behind an explicit pre-prompt UX; speech recognition availability depends on the user's browser engine (e.g., Chromium/Safari vs browsers without Web Speech STT), falling back cleanly to text input.
- **External Weather & LLM Availability**: Contextual weather fetches Open-Meteo (or OpenWeather if configured) with a 3.5s timeout and 10-minute cache, returning `weather: null` honestly when unreachable or when `WEATHER_DISABLED="true"`. Optional LLM modes (`ollama`, `openai_compatible`, `gemini`) require reachable endpoints/keys.
- **Database Networking & TLS**: `src/db/index.ts` auto-enables SSL (`rejectUnauthorized: false`) when `SQL_SSL=true`, `PGSSLMODE=require`, or `SQL_HOST` ends with `.render.com` (External Render Postgres URL), while internal Render private networking uses plain TCP (`SQL_SSL=false` or internal short hostname).

---

## 6. Deployment Architecture

```mermaid
flowchart LR
  User["User / Judge Browser / MCP Client"] -->|HTTPS :443| Proxy["Render Edge / Cloud Run Proxy\n(trust proxy = 1, SSE X-Accel-Buffering: no)"]
  Proxy -->|HTTP :3000| Container["Docker Container (node:22-alpine)\nnpm ci + vite build + tsx server.ts"]
  Container -->|Health Check| Health["GET /api/health"]
  Container -->|1. Boot: ensurePgSchema() + Seed\n2. Runtime Queries + Pool Recovery| PG["Managed PostgreSQL\nRender PostgreSQL / Cloud SQL"]
```

- **Build & Runtime (`Dockerfile`)**: Multi-stage `node:22-alpine` image runs `npm ci --no-audit --no-fund` (with `package-lock.json` pinning `esbuild ^0.28.0` alongside `vite` and `drizzle-kit`), builds the Vite SPA (`dist/`), and launches `npm start` (`tsx server.ts`) as non-root `node`.
- **Startup Sequence (`server.ts`)**:
  1. `await initializeDatabase()` runs `ensurePgSchema()` (idempotent Drizzle DDL under advisory lock) and seeds the 120 restaurants + 3,000 dishes if missing before HTTP traffic is accepted.
  2. `createApiApp()` mounts REST, SSE, and `/mcp` routes.
  3. `startOrderLifecycleSimulator()` begins advancing non-terminal orders.
  4. Express binds `0.0.0.0:$PORT` (default `3000`), verified by `HEALTHCHECK` on `/api/health`.
- **Production Configuration**: Requires `NODE_ENV=production`, `AI_PROVIDER=local` (zero external AI keys required), strong `JWT_SECRET`, `APP_URL`, and `SQL_HOST` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME` (plus `SQL_PORT=5432` and `SQL_SSL` if applicable). If using Google Sign-In on a deployed domain, add the deployment hostname under Firebase Authentication Authorized Domains.
