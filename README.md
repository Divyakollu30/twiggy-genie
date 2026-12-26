# Twiggy Genie

**Twiggy Genie** is an independent, safety-first AI food ordering platform and protected Model Context Protocol (MCP) server built for multi-language food commerce across **English, Hindi, and Hinglish**. It runs out of the box with a built-in rule-based Genie engine (`AI_PROVIDER="local"`, **no Gemini API key or paid LLM API required**), with optional adapters for **Ollama**, self-hosted OpenAI-compatible servers, or **Gemini**, backed durably by **PostgreSQL** via Drizzle ORM (with automatic `node:sqlite` fallback for local runs and `:memory:` tests).

---

## Live Demo & Public GitHub Links

- **Live Demo (Render Docker Web Service)**: *Pending deployment — paste your Render service URL here once deployed (see `DEPLOYMENT.md`).*
- **Public GitHub Repository**: *Pending repository push — paste your public GitHub repository URL here once pushed.*
- **Architecture Deep Dive**: See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for system diagrams, data model, API/MCP request flows, security controls, trade-offs, and deployment topology.

---

## 1. Project Description & Features

Twiggy Genie orchestrates discovery, cart management, dietary/allergen safety enforcement, group ordering, and live order tracking across **120 restaurants (`R001`–`R120`)**, **3,000 dishes (`D0001`–`D3000`)**, and **6 Indian cities** (Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune):

- **Independent Built-In Genie Chat (`AI_PROVIDER="local"`)**: Works completely without `GEMINI_API_KEY` or external paid APIs. Parses English, Hindi (Devanagari), and Hinglish ordering intents, quantities, budgets, dietary clues, and follow-up turns over SSE (`POST /api/conversations/:id/stream`), executing real `/mcp` and backend tools. Optional external adapters (`ollama`, `openai_compatible`, `gemini`) can be enabled via configuration.
- **Voice Input with User-First Microphone Permission**: Browser Web Speech STT (`en-IN`, `hi-IN`, `en-US`) and TTS playback guarded by an explicit in-chat permission prompt (*Enable Microphone* / *Not Now*) before triggering native browser microphone dialogs, with text fallback when unsupported.
- **Hard Dietary & Allergen Safety (Zero Override)**: Enforced server-side across cart add, quantity updates, order preview, final placement, group baskets, and profile updates. Missing or invalid dietary/allergen metadata fails closed.
- **Exact 5-State Order Lifecycle & Live SSE Tracking**: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (with `CANCELLED` allowed only before `OUT_FOR_DELIVERY`), persisted in `order_events` and streamed live via authenticated `GET /api/orders/stream`.
- **Strict Grand-Total Budget & High-Value Gates**: Budget limits apply to the full payable total (`subtotal + delivery_fee + 5% taxes`), and orders exceeding `₹2,000` require renewed explicit confirmation.
- **Distance-Based ETA**: Real Haversine calculation (`prep_minutes + travel_minutes`) sensitive to delivery coordinates.
- **Group Ordering**: Shared baskets with 24-hour expiring invite codes (`TG-XXXXXX`), organizer budget caps, strict `LOCKED` basket enforcement before checkout, SHA-256 basket snapshot confirmations (`snapshot_hash`), per-participant dietary revalidation, and atomic single-order placement.
- **Protected Streamable HTTP MCP Server (`/mcp`)**: Exposes all 8 mandatory commerce tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with Bearer auth (`scrypt` + JWT, revocable `tg_mcp_` tokens, or `/api/eval/token`), RFC 9728 discovery at `/.well-known/oauth-protected-resource`, and docs at `/docs/mcp.md`.
- **Contextual Recommendations & Editable Preference Memory**: City-local time (`Asia/Kolkata`) + live Open-Meteo/OpenWeather weather (or honest `null` when unavailable/disabled), plus user-editable and clearable taste memory derived from non-cancelled orders.
- **Dual Auth Preservation**: Supports email/password accounts (`scrypt` + HS256 JWT) alongside Google Sign-In (`Firebase Auth` ID-token exchange) and revocable personal MCP tokens.
- **Prompt Injection Defense**: Scans and neutralizes untrusted directive text inside restaurant descriptions while preserving dataset IDs.

---

## 2. Feature Status

The table below reflects verified implementation status in the current codebase and test suite:

| Feature / Capability | Status | Implementation & Verification Notes |
| --- | --- | --- |
| Restaurant search & menu catalog (120 restaurants, 3,000 dishes, 6 cities) | **Completed** | Verified in `server/commerce.ts`, `DiscoverView.tsx`, and `tests/twiggy.test.ts` |
| Independent local Genie Chat (EN / Hindi / Hinglish + SSE + `/mcp` tools) | **Completed** | Default `AI_PROVIDER="local"` via `server/local-chat.ts` & `server/agent.ts`; tested in `tests/local-chat.test.ts`, `tests/genie-chat-audit.test.ts`, `tests/independent-genie.test.ts` |
| Protected Streamable HTTP MCP server (`POST /mcp`, 8 mandatory tools, RFC 9728) | **Completed** | Verified in `server/mcp.ts`, `tests/twiggy.test.ts`, and `npm run eval` |
| Fail-closed dietary/allergen safety, grand-total budget & `> ₹2,000` gate | **Completed** | Verified in `src/shared/ordering.ts`, `server/commerce.ts`, and `tests/twiggy.test.ts` |
| 5-state order lifecycle, `order_events`, cancellation rules & live SSE | **Completed** | Verified in `server/commerce.ts`, `server/realtime.ts`, and `tests/twiggy.test.ts` |
| Group ordering (`TG-*` invites, locking, `snapshot_hash`, atomic placement) | **Completed** | Verified in `server/groups.ts`, `GroupOrderView.tsx`, and `tests/twiggy.test.ts` |
| Auth (`scrypt` + HS256 JWT, `tg_mcp_` SHA-256 tokens, Firebase Auth, `/api/eval/token`) | **Completed** | Verified in `server/auth.ts`, `AuthProfileView.tsx`, and `tests/twiggy.test.ts` |
| PostgreSQL auto-schema init (`src/db/init.ts`), pool recovery & SQLite fallback | **Completed** | Verified in `src/db/init.ts`, `src/db/index.ts`, `tests/pg-schema-init.test.ts`, `tests/runtime-resilience.test.ts` |
| Contextual time/weather recommendations & editable preference memory | **Completed** | Verified in `server/recommendations.ts`, `server/memory.ts`, and `tests/twiggy.test.ts` |
| Prompt-injection sanitization & 40-intent safety evaluation (`npm run eval`) | **Completed** | Verified in `src/shared/ordering.ts`, `server/eval.ts`, and `npm run eval` (0 safety violations) |
| Voice input & TTS (`VoiceControls.tsx`, `en-IN` / `hi-IN` / `en-US`) | **Partial** | Pre-prompt permission UI & transcript collector implemented (`tests/voice-permissions.test.ts`); STT depends on browser Web Speech API support |
| External LLM adapters (`ollama`, `openai_compatible`, `gemini`) | **Partial** | Streaming adapters & status probes implemented and unit-tested with mocks (`tests/chat-stream-providers.test.ts`); require external server/API key when enabled |
| Multi-instance horizontal scaling for SSE / order simulator | **Partial** | Data persists in PostgreSQL, while SSE hubs & timer simulator run in single-instance memory (`--max-instances 1` recommended) |
| Real payment gateway / UPI / card checkout | **Not Implemented** | Checkout submits simulated orders directly after preview confirmation |
| Real restaurant POS / live courier GPS dispatch | **Not Implemented** | Order progression uses a simulated server-side timer (`ORDER_SIMULATOR_INTERVAL_MS`) |
| Shared pre-seeded guest login credentials | **Not Implemented** | Judges sign up, use Google Sign-In, or call `POST /api/eval/token`; no shared credentials exist |

---

## 3. Judge Testing Guide

Twiggy Genie does **not** ship with pre-seeded shared user credentials. Judges can test both unauthenticated and authenticated flows immediately:

1. **Public Read-Only Exploration (No Login Required)**
   - **Discover Tab**: Search all 120 restaurants, inspect menus, view contextual time/weather picks, and verify prompt-injection badges.
   - **MCP & Eval Tab**: Review the 8 Streamable HTTP MCP tools and run/inspect the 40-intent safety evaluation (`GET /api/eval/results`, `POST /api/eval/run`, `/api/eval/report.md`).
   - **System Health & AI Mode**: Visit `GET /api/health` and `GET /api/ai/status` to verify database mode (`postgresql` or `sqlite`), catalog counts (`120` restaurants / `3000` dishes), and `AI_PROVIDER="local"`.
2. **Create a Fresh Judge Account (Recommended for Full Interactive Demo)**
   - Open **Profile → Create account** (or call `POST /api/auth/register`) with any email and a password of 6+ characters.
   - Optionally click **Continue with Google** (Firebase Auth) if visiting an authorized domain.
   - Set **Diet** (e.g., `Vegetarian` or `Jain`) and **Allergens** (e.g., `Peanut`) in **Profile**, then test Genie Chat, Cart & Orders, Group Order, and personal MCP tokens (`MCP & Eval → Generate token`).
3. **Programmatic / Isolated API & MCP Testing (`POST /api/eval/token`)**
   - Automated judges or MCP clients can mint a fresh, isolated user Bearer token in one call without creating credentials manually:
     ```bash
     curl -X POST http://localhost:3000/api/eval/token \
       -H "Content-Type: application/json" \
       -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":400}'
     ```
   - Pass the returned `token` as `Authorization: Bearer <token>` to `/api/*` and `POST /mcp`.

---

## 4. Technologies Used

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite 8, Lucide Icons, Web Speech API (STT/TTS)
- **Backend**: Node.js 22+, Express, TypeScript (`tsx`), `@modelcontextprotocol/sdk` (Streamable HTTP MCP), Server-Sent Events (SSE)
- **Databases & ORM**:
  - **PostgreSQL (Render PostgreSQL / Cloud SQL)**: Drizzle ORM (`drizzle-orm`, `pg`), resilient `pg.Pool`, and idempotent startup schema initialization (`src/db/init.ts`)
  - **Local / Test Fallback**: Node built-in `node:sqlite` (`:memory:` for automated tests & evaluation)
  - **Migrations & Schemas**: `src/db/schema.ts`, `drizzle/migrations/0001_twiggy_genie_core.sql`, `drizzle/migrations/0002_twiggy_genie_v2.sql`
- **Authentication**: Custom `scrypt` password hashing + HS256 JWTs, SHA-256-hashed Bearer MCP tokens (`tg_mcp_*`), and Firebase Authentication (Google Sign-In)
- **Testing & Quality**: Vitest (`tests/`), TypeScript (`tsc --noEmit`), Vite production bundler (`vite build`), and a 40-intent MCP safety evaluation suite

---

## 5. Architecture Overview

- **`ARCHITECTURE.md`** — Full system architecture, Mermaid diagram, entity relationships, API/MCP flows, security controls, and trade-offs.
- **`src/`** — React SPA views (`DiscoverView`, `GenieChatView`, `CartOrdersView`, `GroupOrderView`, `McpEvalView`, `AuthProfileView`, `VoiceControls`), client API/SSE helpers (`src/lib/`), and shared deterministic ordering/Hinglish logic (`src/shared/`).
- **`src/db/`** — Canonical Drizzle PostgreSQL schema (`schema.ts`), resilient lazy `pg.Pool` connection (`index.ts`), advisory-locked startup DDL initializer (`init.ts`), and Drizzle Kit config (`drizzle.config.ts`).
- **`server.ts` & `server/`** — Express server entrypoint (`server.ts`), REST & SSE endpoints (`index.ts`), dual-mode DB bootstrap (`db.ts`), auth (`auth.ts`), commerce & 5-state simulator (`commerce.ts`), group ordering (`groups.ts`), preference memory (`memory.ts`), contextual recommendations (`recommendations.ts`), protected MCP server (`mcp.ts`), streaming orchestrator (`agent.ts`, `llm.ts`), and built-in rule-based chat engine (`local-chat.ts`).
- **`data/dataset/`** — Starter restaurant (`R001`–`R120`), dish (`D0001`–`D3000`), and 40-intent benchmark dataset.
- **`docs/`** — API reference (`api.md`), MCP reference (`mcp.md`), testing guide (`testing.md`), and requirements traceability (`requirements-traceability.md`).

---

## 6. Setup Instructions

### Environment Template (`.env.example`)
Copy `.env.example` to `.env` for local development (never commit `.env`, API keys, JWT secrets, database passwords, or SQLite/backup files):

```bash
cp .env.example .env
```

- **Core Server**: `PORT` (default `3000`), `NODE_ENV`, `APP_URL`, `JWT_SECRET` (random 32+ byte secret required in production)
- **PostgreSQL (Render PostgreSQL / Cloud SQL)**: Set `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` (plus optional `SQL_PORT=5432`, `SQL_SSL=true|false`) for persistent PostgreSQL, or leave unset to use local SQLite (`DATABASE_PATH=./data/twiggy-genie.sqlite`)
- **AI Engine (Zero Key Required by Default)**: Defaults to `AI_PROVIDER="local"`; optional `ollama` (`OLLAMA_BASE_URL`, `OLLAMA_MODEL`), `openai_compatible` (`SELF_HOSTED_LLM_BASE_URL`, `SELF_HOSTED_LLM_MODEL`), or `gemini` (`GEMINI_API_KEY`) can be configured without modifying application code
- **Weather (Optional)**: Uses keyless Open-Meteo by default, optional `OPENWEATHER_API_KEY`, or `WEATHER_DISABLED="true"`

### Database Schema & Startup Initialization
- **Automatic PostgreSQL Startup Initialization (`src/db/init.ts`)**: Before Express starts accepting requests, `initializeDatabase()` runs `ensurePgSchema()` under a PostgreSQL advisory lock (`pg_advisory_lock`), generates non-destructive `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` statements from `src/db/schema.ts`, skips existing tables/constraints/indexes, and seeds the 120 restaurants and 3,000 dishes if missing—requiring no separate Render Shell or manual migration command.
- **SQLite Auto-Bootstrap**: Automatically creates tables, indexes, and seeds the catalog when running without `SQL_HOST`.
- **SQL Migrations & Backfill**: PostgreSQL migration SQL files are included in `drizzle/migrations/` alongside `scripts/migrate-sqlite-to-cloudsql.ts`.

---

## 7. How to Run & Verify

```bash
# 1. Install dependencies cleanly using package-lock.json (or npm install)
npm ci

# 2. Run TypeScript type check
npm run lint

# 3. Run full automated test suite (87 tests across 8 suites)
npm test

# 4. Run 40-intent MCP E2E safety & budget evaluation (zero LLM API cost)
npm run eval

# 5. Start development server (Express + Vite + MCP)
npm run dev

# 6. Build and run production server
npm run build
npm start
```

Health, AI status, and MCP docs endpoints:
- `GET /api/health` — Service health, catalog counts, active DB mode (`postgresql`, `sqlite`, or `memory`), and MCP tools
- `GET /api/ai/status` — Active AI provider and model (`twiggy-rule-engine-v1` by default, zero secrets leaked)
- `POST /mcp` & `GET /docs/mcp.md` — Protected Streamable HTTP MCP server and documentation

---

## 8. Hackathon Demo Walkthrough

1. **Create Account & Set Safety Profile (`Profile`)**
   - Register a test account (or sign in with Google), and optionally set `Vegetarian` + `Peanut` allergen exclusion to demonstrate zero-override server-side safety enforcement.
2. **Independent Multi-Language Genie Chat (`Genie Chat`)**
   - Without any Gemini API key configured, try:
     - English: `"Order lemon rice."` or `"Show my cart."`
     - Hinglish: `"Do paneer biryani add karo"` or `"Mujhe 300 rupees ke andar veg food suggest karo"`
     - Hindi: `"दो प्लेट पनीर बिरयानी दो।"`
   - Expand tool cards in chat to inspect real `/mcp` Streamable HTTP calls (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`).
3. **User-First Voice Ordering (`Voice` button in Genie Chat)**
   - Click **Voice** to see the in-chat permission prompt (*Enable Microphone* / *Not Now*) before the browser mic dialog, then dictate in English, Hindi, or Hinglish.
4. **Discover, Cart, Checkout & Live 5-State Tracking (`Discover` & `Cart & Orders`)**
   - Browse the 120 restaurants and 3,000 dishes, test grand-total budget caps and `> ₹2,000` renewed confirmation, place an order, and watch real-time SSE updates advance from `PLACED` through `DELIVERED`.
5. **Group Ordering (`Group Order`)**
   - Create a group basket, share the `TG-*` invite code, lock the basket as organizer, and demonstrate single-confirmation checkout with per-participant dietary checks and SHA-256 snapshot verification.
6. **MCP & 40-Intent Evaluation (`MCP & Eval`)**
   - Generate a revocable `tg_mcp_` Bearer token, inspect `/docs/mcp.md` and `/.well-known/oauth-protected-resource`, and review the 40-intent benchmark (`npm run eval`: 32/40 passed, 8 honest dataset/budget refusals, `0` dietary, allergen, budget, closed-restaurant, prompt-injection, or unauthorized violations).

---

## 9. AI Usage Log

This project used AI coding assistance during development under human engineering direction and verification:

- **AI-Assisted Activities**:
  - Prototyping modular Express API routes, Drizzle PostgreSQL schema definitions, React SPA views, and MCP tool bindings.
  - Iterating on Hinglish/Hindi deterministic intent parsing (`server/local-chat.ts`, `src/shared/hinglish.ts`), Render Docker `esbuild` dependency resolution (`package-lock.json` / `Dockerfile`), idle PostgreSQL pool recovery (`src/db/index.ts`), and documentation structure (`README.md`, `ARCHITECTURE.md`).
  - Expanding automated unit and integration test suites (`tests/*.test.ts`).
- **Developer-Owned Design, Configuration & Verification**:
  - Defined safety invariants (zero-override dietary/allergen blocks, fail-closed metadata handling, grand-total budget checks, `> ₹2,000` confirmation gates, group locking/snapshot verification, and local `AI_PROVIDER="local"` independence).
  - Provisioned and configured runtime environments, PostgreSQL connectivity, secrets/environment variables, and deployment targets.
  - Independently executed and verified `npm test` (**87/87 tests across 8 suites**), `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build`), `npm run eval` (40-intent MCP evaluation), and live server endpoints (`/api/health`, `/mcp`).

---

## 10. Security & Repository Hygiene

- `.gitignore` and `.dockerignore` exclude `.env`, `.env.*` (except `.env.example`), SQLite files (`*.sqlite*`, `*.db*`), `data/backups/`, archives (`*.zip`), logs, credentials (`credentials*.json`, `service-account*.json`, `*.pem`, `*.key`), and `node_modules/` / `dist/`.
- Note: `firebase-applet-config.json` contains only public Firebase Web App client identifiers (no private Admin keys or secrets); passwords use per-user salted `scrypt`, MCP tokens are stored hashed (`SHA-256`), and server secrets stay in environment variables.
