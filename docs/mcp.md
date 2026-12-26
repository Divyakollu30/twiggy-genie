# Twiggy Genie — MCP Server Documentation

## Overview

Twiggy Genie exposes a protected **Streamable HTTP** Model Context Protocol (MCP) server built with `@modelcontextprotocol/sdk` at:

- **Endpoint**: `POST /mcp` (also handles `GET` / `DELETE` per Streamable HTTP transport)
- **OAuth Protected Resource Metadata**: `GET /.well-known/oauth-protected-resource`

All requests to `/mcp` require an `Authorization: Bearer <token>` header. Unauthenticated requests return `HTTP 401`.

## Authentication Options

1. **User Session JWT**: Obtained from `POST /api/auth/login` or `POST /api/auth/register`.
2. **Revocable Personal Bearer Token**: Generated in the UI (**MCP & Eval → Generate token**) or via `POST /api/auth/tokens`. Stored server-side only as a SHA-256 hash.
3. **Automated Evaluation Token**: Obtained from `POST /api/eval/token`.

### `POST /api/eval/token`

Creates a fresh, unique, isolated evaluation user per request and returns a valid Bearer JWT accepted by `/mcp`.

Request body:

```json
{
  "diet": "veg",
  "allergens": ["peanut"],
  "city": "Bengaluru",
  "budget": 350
}
```

Supported `diet` values: `veg`, `jain`, `eggetarian`, `nonveg` (also accepts `non-veg`).

Response (`201 Created`):

```json
{
  "token": "<bearer_jwt>",
  "user_id": "usr_eval_...",
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 350
  }
}
```

## Registered MCP Tools (8 Mandatory Tools)

| Tool | Required Args | Description & Safeguards |
| --- | --- | --- |
| `search_restaurants` | — | Search 120 restaurants by `q`, `city`, `cuisine`, `priceBand`, `minRating`, `openOnly`, `limit`. Flags prompt injections in descriptions. |
| `get_menu` | `restaurantId` | Fetch restaurant menu (e.g. `R001`) with dietary/allergen safety annotations against the authenticated user's profile and optional filters (`maxPrice`, `minSpice`, `maxSpice`, `diet`, `excludeAllergens`, `safeOnly`). |
| `add_to_cart` | `dishId` | Add dish (e.g. `D0001`) and `quantity` (1–50) to persistent cart. Hard-blocks closed restaurants and any dietary/allergen conflict. **No override flag exists or is accepted.** |
| `view_cart` | — | Returns persistent cart items, subtotal, delivery fee, 5% taxes, grand total, Haversine ETA, budget warnings, and dietary warnings. |
| `preview_order` | — | Creates a single-use, 30-minute expiring user-bound `confirmation_id`. Enforces dietary/allergen safety, closed-restaurant check, and optional `maxTotalRupees` against the **grand total** (subtotal + delivery + tax). |
| `place_order` | `confirmationId`, `explicitConfirm` | Consumes the preview `confirmation_id` belonging to the caller. Re-verifies live dish safety, closed status, optional `maxTotalRupees`, and requires `renewedBudgetConfirm: true` when grand total exceeds `₹2,000`. |
| `track_order` | `orderId` | Tracks caller-owned order across `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (or `CANCELLED`) with status event history and Haversine ETA. |
| `cancel_order` | `orderId` | Cancels caller-owned order only while in `PLACED`, `ACCEPTED`, or `PREPARING`. Rejects cancellation in `OUT_FOR_DELIVERY` or `DELIVERED`. |

## Quick Curl Verification

```bash
# 1. Confirm unauthenticated access is rejected (expect HTTP 401)
curl -i -X POST http://localhost:3000/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# 2. Mint an isolated eval token
TOKEN=$(curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":400}' \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).token)")

# 3. Call tools/list against /mcp
curl -s -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```
