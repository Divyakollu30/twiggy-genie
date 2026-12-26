# Twiggy Genie

**Twiggy Genie** is an independent, safety-first AI food ordering platform and Model Context Protocol (MCP) server built for reliable multi-language commerce across **English, Hindi, and Hinglish**. It runs out of the box using a built-in rule-based Genie engine (**no Gemini API key or paid LLM API required**), with optional adapters for local **Ollama**, self-hosted OpenAI-compatible servers, or **Gemini**, backed durably by **Cloud SQL for PostgreSQL** (with automatic local `node:sqlite` fallback).

---

## 1. Project Description & Features

Twiggy Genie manages food discovery, cart orchestration, safety validation, group ordering, and real-time order tracking across **120 restaurants (`R001`–`R120`)**, **3,000 dishes (`D0001`–`D3000`)**, and **6 Indian cities** (Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune):

- **Independent Built-In Genie Chat (`AI_PROVIDER="local"`)**: Works completely without `GEMINI_API_KEY` or external paid APIs. Parses English, Hindi (Devanagari), and Hinglish ordering intents, quantities, budgets, dietary tags, and follow-up turns over SSE (`POST /api/conversations/:id/stream`), executing real `/mcp` and backend tools. Optional external LLM adapters (`ollama`, `openai_compatible`, `gemini`) can be enabled anytime via configuration.
- **Voice Input with User-First Microphone Permission**: Browser Web Speech STT (`en-IN`, `hi-IN`, `en-US`) and TTS playback guarded by an explicit in-chat permission prompt (*Enable Microphone* / *Not Now*) before triggering browser mic dialogs, with clear error handling and text fallback.
- **Hard Dietary & Allergen Safety (Zero Override)**: Enforced server-side across cart add, quantity updates, order preview, final placement, group baskets, and profile changes. Missing or unverified dietary/allergen metadata fails closed.
- **Exact 5-State Order Lifecycle & Live SSE Tracking**: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (with `CANCELLED` allowed only before `OUT_FOR_DELIVERY`), persisted in `order_events` and streamed live via authenticated `GET /api/orders/stream`.
- **Strict Grand-Total Budget & High-Value Gates**: Budget limits apply to the full payable total (`subtotal + delivery_fee + 5% taxes`), and orders exceeding `₹2,000` require renewed explicit confirmation.
- **Distance-Based ETA**: Real Haversine calculation (`prep_minutes + travel_minutes`) sensitive to delivery coordinates.
- **Group Ordering**: Shared baskets with 24-hour expiring invite codes (`TG-XXXXXX`), organizer budget caps, strict basket locking before checkout, SHA-256 basket snapshot confirmations (`snapshot_hash`), per-participant dietary revalidation, and atomic single-order placement.
- **Protected Streamable HTTP MCP Server (`/mcp`)**: Exposes all 8 mandatory commerce tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with Bearer auth (`scrypt` + JWT, revocable `tg_mcp_` tokens, or `/api/eval/token`), RFC 9728 discovery at `/.well-known/oauth-protected-resource`, and docs at `/docs/mcp.md`.
- **Contextual Recommendations & Editable Preference Memory**: City-local time (`Asia/Kolkata`) + live Open-Meteo/OpenWeather weather (or honest `null` when unavailable/disabled), plus user-editable and clearable taste memory derived from non-cancelled orders.
- **Dual Auth Preservation**: Supports existing email/password (`scrypt` + HS256 JWT) alongside Google Sign-In (`Firebase Auth` ID-token exchange) and revocable personal MCP tokens.
- **Prompt Injection Defense**: Scans and neutralizes untrusted directive text inside restaurant descriptions while preserving dataset IDs.

---

## 2. Technologies Used

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite, Lucide Icons, Web Speech API (STT/TTS)
- **Backend**: Node.js 22+, Express, TypeScript (`tsx`), `@modelcontextprotocol/sdk` (Streamable HTTP MCP), SSE streaming
- **Databases & ORM**:
  - **Production / Cloud SQL**: Drizzle ORM (`drizzle-orm`, `pg`) + Cloud SQL for PostgreSQL (Developer Edition)
  - **Local / Test Fallback**: Node built-in `node:sqlite` (`:memory:` for automated tests & evaluation)
  - **Migrations & Schemas**: `src/db/schema.ts`, `drizzle/migrations/0001_twiggy_genie_core.sql`, `drizzle/migrations/0002_twiggy_genie_v2.sql`
- **Authentication**: Custom `scrypt` password hashing + HS256 JWTs, SHA-256-hashed Bearer MCP tokens, and Firebase Authentication (Google Sign-In)
- **Testing & Quality**: Vitest (`tests/`), TypeScript (`tsc --noEmit`), and a 40-intent MCP end-to-end safety evaluation suite

---

## 3. Architecture Overview

- **`src/`** — React SPA views (`DiscoverView`, `GenieChatView`, `CartOrdersView`, `GroupOrderView`, `McpEvalView`, `AuthProfileView`, `VoiceControls`), client API/SSE clients (`src/lib/api.ts`, `src/lib/realtime.ts`, `src/lib/voice.ts`), and shared deterministic ordering/Hinglish logic (`src/shared/`).
- **`src/db/`** — Drizzle PostgreSQL schema (`schema.ts`), lazy `pg.Pool` connection (`index.ts`), and Drizzle Kit configuration (`drizzle.config.ts`).
- **`server.ts` & `server/`** — Express production/dev entrypoint (`server.ts`), REST & SSE routes (`index.ts`), dual-mode DB bootstrap (`db.ts`), auth (`auth.ts`), commerce & 5-state simulator (`commerce.ts`), group ordering (`groups.ts`), preference memory (`memory.ts`), contextual recommendations (`recommendations.ts`), protected MCP server (`mcp.ts`), streaming orchestrator (`agent.ts`, `llm.ts`), and built-in rule-based chat engine (`local-chat.ts`).
- **`data/dataset/`** — Immutable starter restaurant (`R001`–`R120`), dish (`D0001`–`D3000`), and 40-intent evaluation benchmark dataset.
- **`docs/`** — Architecture (`architecture.md`), API (`api.md`), MCP reference (`mcp.md`), testing (`testing.md`), and requirements traceability (`requirements-traceability.md`).

---

## 4. Setup Instructions

### Environment Template
Copy `.env.example` to configure runtime variables (never commit `.env`, API keys, JWT secrets, database passwords, or SQLite/backup files):

- **Core Server**: `PORT` (default `3000`), `NODE_ENV`, `APP_URL`, `JWT_SECRET` (random 32+ byte secret required in production)
- **Database**: Set `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` for Cloud SQL for PostgreSQL, or leave unset to use local SQLite (`DATABASE_PATH=./data/twiggy-genie.sqlite`)
- **AI Engine (Zero Key Required by Default)**: Defaults to `AI_PROVIDER="local"`; optional `ollama` (`OLLAMA_BASE_URL`, `OLLAMA_MODEL`), `openai_compatible` (`SELF_HOSTED_LLM_BASE_URL`, `SELF_HOSTED_LLM_MODEL`), or `gemini` (`GEMINI_API_KEY`) can be configured without modifying application code
- **Weather (Optional)**: Uses keyless Open-Meteo by default, optional `OPENWEATHER_API_KEY`, or `WEATHER_DISABLED="true"`

### Database Schema & Migrations
- **Cloud SQL PostgreSQL**: Schema defined in `src/db/schema.ts` (pushed via Drizzle) plus idempotent SQLite-to-PostgreSQL migration in `scripts/migrate-sqlite-to-cloudsql.ts`.
- **SQLite Auto-Bootstrap**: Automatically creates tables, indexes, and seeds the 120 restaurants and 3,000 dishes when running without `SQL_HOST`.
- **SQL Migrations**: PostgreSQL / RLS migration SQL files are included in `drizzle/migrations/`.

---

## 5. How to Run & Verify

```bash
# 1. Install dependencies
npm install

# 2. Run TypeScript type check
npm run lint

# 3. Run full automated test suite (68 tests across 5 suites)
npm test

# 4. Run 40-intent MCP E2E safety & budget evaluation
npm run eval

# 5. Start development server (Express + Vite + MCP)
npm run dev

# 6. Build and run production server
npm run build
npm start
```

Health, AI status, and MCP docs endpoints:
- `GET /api/health` — Service health, catalog counts, active DB mode (`postgresql` or `sqlite`), and MCP tools
- `GET /api/ai/status` — Active AI provider and model (`twiggy-rule-engine-v1` by default, zero secrets leaked)
- `POST /mcp` & `GET /docs/mcp.md` — Protected Streamable HTTP MCP server and documentation

---

## 6. Hackathon Demo Instructions

1. **Sign In & Set Safety Profile (`Auth & Profile`)**
   - Register/sign in (email/password or **Continue with Google**).
   - Optionally set dietary preferences (e.g., `Vegetarian` + `Peanut` allergen exclusion) to showcase server-side safety enforcement.
2. **Independent Multi-Language Genie Chat (`Genie Chat`)**
   - Without configuring any Gemini API key, try:
     - English: `"Order lemon rice."` or `"Show my cart."`
     - Hinglish: `"Do paneer biryani add karo"` or `"Mujhe 300 rupees ke andar veg food suggest karo"`
     - Hindi: `"दो प्लेट पनीर बिरयानी दो।"`
   - Expand tool cards in chat to inspect real `/mcp` Streamable HTTP calls (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`).
3. **User-First Voice Ordering (`Voice` button in Genie Chat)**
   - Click **Voice** to show the in-chat permission prompt (*Enable Microphone* / *Not Now*) before triggering the browser's native microphone dialog, then speak in English, Hindi, or Hinglish.
4. **Discover, Cart, Checkout & Live 5-State Tracking (`Discover` & `Cart & Orders`)**
   - Browse the 120 restaurants and 3,000 dishes, test grand-total budget caps and `> ₹2,000` renewed confirmation, place an order, and watch real-time SSE updates advance from `PLACED` through `DELIVERED`.
5. **Group Ordering (`Group Order`)**
   - Create a group basket, share the `TG-*` invite code, lock the basket as organizer, and demonstrate single-confirmation checkout with per-participant dietary checks.
6. **MCP & 40-Intent Evaluation (`MCP & Eval`)**
   - Generate a revocable `tg_mcp_` Bearer token, verify `/docs/mcp.md` and `/.well-known/oauth-protected-resource`, and run the 40-intent audit (`0` dietary, allergen, budget, closed-restaurant, prompt-injection, or auth violations).

---

## 7. Security & GitHub Hygiene

- `.gitignore` excludes `.env`, `.env.*`, SQLite database files (`*.sqlite*`), `data/backups/`, archives (`*.zip`), logs, credentials, and `node_modules/` / `dist/`.
- Passwords use per-user salted `scrypt`; MCP tokens are stored hashed (`SHA-256`); secrets stay strictly server-side.
