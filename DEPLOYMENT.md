# Independent Deployment Guide — Twiggy Genie

This guide explains how to run **Twiggy Genie** completely independently of Google AI Studio: locally in VS Code, in your own GitHub repository, and in production hosting.

## 1. Local Setup in VS Code

Prerequisites:
- **Node.js 22+** (required for built-in `node:sqlite` and native TypeScript server execution)
- **npm 10+**
- **Git**

Steps:
```bash
# 1. Unzip twiggy-genie-independent.zip and open the folder in VS Code
cd twiggy-genie

# 2. Install dependencies
npm install

# 3. Create your local environment file (never commit .env)
cp .env.example .env

# 4. Generate a strong JWT_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# Paste it into JWT_SECRET in .env.
# Configure your AI provider (Gemini is OPTIONAL):
#   - Option A (Local Ollama): set AI_PROVIDER=ollama and OLLAMA_MODEL=qwen2.5:7b
#   - Option B (Self-hosted OpenAI-compatible): set AI_PROVIDER=openai_compatible & SELF_HOSTED_LLM_BASE_URL
#   - Option C (Optional Gemini cloud): set GEMINI_API_KEY

# 5. Start full-stack dev server (Express + Vite + MCP + SQLite auto-seed)
npm run dev
```

### Running Locally with Ollama in VS Code (Zero API Keys Required)
AI Studio's cloud preview **cannot** reach Ollama running on your personal laptop (`localhost`/`127.0.0.1` inside AI Studio points to the cloud container, not your computer). To run Twiggy Genie with your own local open-source model:
1. Install Ollama from `https://ollama.com` and pull a tool-calling model:
   ```bash
   ollama pull qwen2.5:7b
   ollama serve
   ```
2. Run `npm run dev` in VS Code — **no API keys or extra env vars are needed.** By default (`auto` mode), Twiggy Genie automatically checks `http://127.0.0.1:11434` (`qwen2.5:7b`) and prefers local Ollama over optional Gemini.
3. Optional overrides (only uncomment in `.env` if you change defaults):
   ```env
   # AI_PROVIDER="ollama"
   # OLLAMA_BASE_URL="http://127.0.0.1:11434"
   # OLLAMA_MODEL="qwen2.5:7b"
   ```
4. Check `http://localhost:3000/api/ai/status` to verify live reachability.
5. Genie Chat will stream directly from Ollama via `/api/conversations/:id/stream` and execute real `/mcp` and backend tools with `$0.00` API cost.

Verify locally:
- App UI: `http://localhost:3000`
- Health check: `http://localhost:3000/api/health`
- AI provider status: `http://localhost:3000/api/ai/status`
- MCP endpoint: `http://localhost:3000/mcp`
- Tests: `npm test`
- Type check: `npm run lint`
- Production build: `npm run build`
- Evaluation (real HTTP `/mcp` E2E): `npm run eval`
- Live Gemini connectivity check (optional): `npm run verify:gemini`

## 2. Push to Your Own GitHub Repository

Before pushing, confirm no secrets or DB files are staged:
```bash
git init
git status
# Verify .env, *.sqlite, *.zip, node_modules, dist do NOT appear

git add .
git commit -m "Initial commit: Twiggy Genie independent app"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

Recommended GitHub safety checks:
- Keep `.env` untracked (only `.env.example` should be committed).
- Never commit `GEMINI_API_KEY`, `SELF_HOSTED_LLM_API_KEY`, `JWT_SECRET`, personal Bearer tokens, or `.sqlite` user data files.
- Enable GitHub Secret Scanning / Push Protection on your repository settings.

## 3. Required Environment Variables in Production

| Variable | Required | Purpose |
| --- | --- | --- |
| `AI_PROVIDER` | Optional | `auto` (default), `ollama`, `openai_compatible`, or `gemini`. |
| `OLLAMA_BASE_URL` | Optional | Ollama server URL (default `http://127.0.0.1:11434`). |
| `OLLAMA_MODEL` | Optional | Ollama model tag (default `qwen2.5:7b`). |
| `SELF_HOSTED_LLM_BASE_URL` | Optional | Base URL for an OpenAI-compatible `/chat/completions` server (vLLM, LM Studio, llama.cpp). |
| `SELF_HOSTED_LLM_MODEL` | Optional | Model name for the self-hosted endpoint. |
| `SELF_HOSTED_LLM_API_KEY` | Optional | Optional Bearer token for a protected self-hosted endpoint. |
| `LLM_TIMEOUT_MS` | Optional | Per-round streaming timeout in ms (default `60000`). |
| `GEMINI_API_KEY` | Optional | Server-side Gemini API key (only needed when using `gemini` provider). |
| `JWT_SECRET` | Yes | Random 32+ byte secret so signed user sessions survive restarts & deploys. |
| `NODE_ENV` | Yes | Set to `production` to serve the compiled `dist/` bundle and `/docs/mcp.md`. |
| `PORT` | Optional | Listening port (defaults to `3000`; Cloud Run injects `PORT`). |
| `APP_URL` | Recommended | Your deployed HTTPS URL (used in `/.well-known/oauth-protected-resource`). |
| `SQL_HOST` | Cloud SQL | Cloud SQL PostgreSQL host (activates durable Drizzle + PostgreSQL mode). |
| `SQL_USER` | Cloud SQL | PostgreSQL runtime user. |
| `SQL_PASSWORD` | Cloud SQL | PostgreSQL runtime password (store in Secret Manager). |
| `SQL_DB_NAME` | Cloud SQL | PostgreSQL database name. |
| `DATABASE_PATH` | Optional | Local SQLite fallback path when `SQL_HOST` is unset (default `./data/twiggy-genie.sqlite`). |
| `GEMINI_MODEL` | Optional | Model ID override (defaults to `gemini-helium`). |
| `GEMINI_TIMEOUT_MS` | Optional | Per-round Gemini timeout in ms (default `45000`). |
| `OPENWEATHER_API_KEY` | Optional | Optional weather source (uses keyless Open-Meteo if omitted). |
| `WEATHER_DISABLED` | Optional | Set `true` to disable outbound weather API calls. |
| `ORDER_SIMULATOR_INTERVAL_MS` | Optional | Background 5-state order progression interval (default `20000`). |

## 4. Independent Hosting Options

### Option A: Railway / Render / Fly.io (with persistent volume or PostgreSQL)
- **Build command**: `npm install && npm run build`
- **Start command**: `npm start` (`tsx server.ts`)
- **Health check path**: `/api/health`
- Set `JWT_SECRET`, `NODE_ENV=production`, `APP_URL=https://<your-domain>`, and either Cloud SQL/Postgres vars or a persistent volume for `DATABASE_PATH`.

### Option B: Google Cloud Run (Docker + Cloud SQL PostgreSQL Developer Edition)
This repo includes a production `Dockerfile` targeting Node 22 + `tsx` + Cloud SQL PostgreSQL:
```bash
# Build & deploy using your own Google Cloud project
gcloud run deploy twiggy-genie \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --timeout 3600 \
  --set-env-vars "NODE_ENV=production,AI_PROVIDER=local,APP_URL=https://<your-cloud-run-url>" \
  --set-secrets "JWT_SECRET=JWT_SECRET:latest"
```
Why `--min-instances=0 --max-instances=1 --timeout=3600`:
- `--min-instances=0`: Scales to zero when idle to eliminate idle compute cost.
- `--max-instances=1`: Keeps in-memory SSE live-order streams (`server/realtime.ts`) and background order lifecycle progression synchronized without duplicate progression ticks.
- `--timeout=3600`: Keeps long-lived SSE order tracking & chat streams open reliably behind Cloud Run's proxy (`trust proxy` enabled in Express).
- **Cloud SQL Developer Edition (`asia-southeast1`)**: Scales to zero on idle and stores all users, carts, orders, conversations, messages, group orders, OAuth tokens, and preference memory durably across container restarts and deployments.

### Option C: Any VPS / Docker Host
```bash
docker build -t twiggy-genie .
docker run -d --name twiggy-genie \
  -p 3000:3000 \
  -v twiggy_data:/app/data \
  -e NODE_ENV=production \
  -e GEMINI_API_KEY="your-key" \
  -e JWT_SECRET="your-random-secret" \
  -e APP_URL="https://your-domain.com" \
  twiggy-genie
```

## 5. Preserved Database & Migrations

- **Runtime database**: Built-in `node:sqlite` (`server/db.ts`) automatically creates tables, applies safe idempotent column migrations, builds indexes, and seeds the 120 restaurants (`R001`–`R120`) and 3,000 dishes (`D0001`–`D3000`) on boot.
- **Companion PostgreSQL / Supabase migrations**: Preserved under `drizzle/migrations/` with Row Level Security (RLS) policies for future managed Postgres adoption.
