# Twiggy Genie — REST & SSE API Reference

All protected endpoints require `Authorization: Bearer <token>`. Unauthenticated requests return `HTTP 401`.

## Health & Discovery

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Service status, dataset counts, MCP tools, lifecycle states, Gemini & weather flags. |
| `GET` | `/.well-known/oauth-protected-resource` | Public | RFC 9728-style protected resource metadata for `/mcp`. |

## Auth & Evaluation Tokens

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Public | Register account (`email`, `password`, optional `display_name`, `preferred_city`). Returns `{ user, token }`. |
| `POST` | `/api/auth/login` | Public | Sign in with `scrypt`-verified password. Returns `{ user, token }`. |
| `GET` | `/api/auth/me` | Bearer | Current authenticated user profile. |
| `GET` | `/api/auth/tokens` | Bearer | List revocable personal MCP tokens (metadata only; hashes never exposed). |
| `POST` | `/api/auth/tokens` | Bearer | Mint revocable SHA-256-hashed personal MCP token. |
| `DELETE` | `/api/auth/tokens/:tokenId` | Bearer | Revoke caller-owned MCP token. |
| `POST` | `/api/eval/token` | Public | Create isolated eval user and return `{ token, user_id, profile }`. Strictly validates `diet` (`veg`, `jain`, `eggetarian`, `nonveg`), `allergens` (array of strings), `city`, and `budget`. Returns `400` on malformed input. |

## Profile & Preference Memory (G2)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/profile` | Bearer | Fetch current user profile. |
| `PUT` | `/api/profile` | Bearer | Update profile; always returns `cart_revalidation` flagging/optionally removing newly conflicting cart items. |
| `GET` | `/api/memory/preferences` | Bearer | Fetch learned taste memory derived from real non-cancelled orders (re-checked against current diet/allergens). |
| `PUT` | `/api/memory/preferences` | Bearer | Update editable notes (`user_notes`, `preferred_cuisine_override`, `preferred_budget_override`, `spice_preference`). Never overrides diet/allergen rules. |
| `DELETE` | `/api/memory/preferences` | Bearer | Clear learned memory and editable notes (`cleared_before_ts` resets order-derived memory). |

## Catalog & Contextual Recommendations (B4)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/restaurants` | Public | Filter restaurants by `q`, `city`, `cuisine`, `priceBand`, `minRating`, `openOnly`. |
| `GET` | `/api/restaurants/:restaurantId/menu` | Optional | Menu annotated with dietary/allergen safety when authenticated. |
| `GET` | `/api/recommendations` | Optional | Time (`Asia/Kolkata`) + live weather picks respecting diet, allergens, budget, and open status. Returns `weather: null` when disabled/unavailable. |

## Cart, Orders & Live SSE (G3)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/cart` | Bearer | View private persistent cart, taxes, delivery fee, Haversine ETA, warnings. |
| `DELETE` | `/api/cart` | Bearer | Clear private cart. |
| `DELETE` | `/api/cart/unsafe` | Bearer | Remove any cart items violating updated dietary/allergen profile. |
| `POST` | `/api/cart/items` | Bearer | Add `{ dishId, quantity }`. Hard-blocks closed restaurants and unsafe dishes (override flags ignored). |
| `PATCH` | `/api/cart/items/:dishId` | Bearer | Update `{ quantity }` (0 deletes). Re-validates open status & safety. |
| `DELETE` | `/api/cart/items/:dishId` | Bearer | Remove single cart item. |
| `PUT` | `/api/cart/address` | Bearer | Update cart delivery address/coordinates. |
| `GET` | `/api/orders/stream` | Bearer | Authenticated SSE stream pushing `connected`, `order:created`, `order:updated`, `order:cancelled`, and `group:updated` strictly to owning users/members. |
| `POST` | `/api/orders/preview` | Bearer | Create single-use 30m expiring `confirmation_id`; enforces safety, open status, and optional `maxTotalRupees` against grand total. |
| `GET` | `/api/orders` | Bearer | List caller's orders. |
| `POST` | `/api/orders` | Bearer | Place order (`confirmationId`, `explicitConfirm: true`, optional `renewedBudgetConfirm` for `> ₹2,000`, optional `maxTotalRupees`). |
| `GET` | `/api/orders/:orderId` | Bearer | Track caller-owned order (`403` for other accounts). |
| `POST` | `/api/orders/:orderId/advance` | Bearer | Advance order strictly along `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. |
| `POST` | `/api/orders/:orderId/cancel` | Bearer | Cancel caller-owned order in `PLACED`, `ACCEPTED`, or `PREPARING`. |

## Group Ordering (B3)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/groups` | Bearer | List groups the user belongs to. |
| `POST` | `/api/groups` | Bearer | Create group (`name`, optional `city`, `deliveryAddress`, `budgetRupees`). Generates 24h expiring `TG-XXXXXX` invite code. |
| `POST` | `/api/groups/join` | Bearer | Join via `{ inviteCode }`. Rejects closed or expired invites. |
| `GET` | `/api/groups/:groupId` | Bearer | Member-only group detail (`403` for outsiders). |
| `POST` | `/api/groups/:groupId/items` | Bearer | Add dish enforcing this participant's diet/allergen profile. |
| `PATCH` | `/api/groups/:groupId/items/:itemId` | Bearer | Update item quantity (owner or organizer; re-validates safety). |
| `POST` | `/api/groups/:groupId/lock` | Bearer | Organizer-only lock/unlock cart. |
| `PATCH` | `/api/groups/:groupId/budget` | Bearer | Organizer-only update group budget cap (enforced on combined grand total). |
| `POST` | `/api/groups/:groupId/preview` | Bearer | Organizer-only preview; revalidates all participants, open status, and group budget cap. |
| `POST` | `/api/groups/:groupId/place` | Bearer | Organizer-only place; enforces `> ₹2,000` renewed confirmation & all checks. |

## Conversations, Streaming Chat (G1) & Evaluation

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` / `POST` | `/api/conversations` | Bearer | List or create private conversations. |
| `GET` / `DELETE` | `/api/conversations/:id` | Bearer | Fetch or delete caller-owned conversation. |
| `POST` | `/api/conversations/:id/messages` | Bearer | Non-streaming agent turn (delegates to Gemini Interactions API + MCP). |
| `POST` | `/api/conversations/:id/stream` | Bearer | Genuine SSE stream forwarding Gemini deltas, thinking updates, tool traces, and abort handling. |
| `GET` | `/api/eval/results` | Public | Latest JSON evaluation report. |
| `GET` | `/api/eval/report.md` | Public | Latest Markdown evaluation report. |
| `POST` | `/api/eval/run` | Public | Trigger synchronous 40-intent audit. |
| `GET` | `/api/project/download` | Public | Download verified final hackathon ZIP archive. |
| `ALL` | `/mcp` | Bearer | Protected Streamable HTTP MCP server. |
