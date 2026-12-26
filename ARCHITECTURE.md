# Twiggy Genie Architecture

## System Layers

```text
Genie Web UI (React + SSE)          External MCP Clients (Claude / Cursor / Inspector)
   │  POST /api/chat (SSE)                │  POST /mcp (Streamable HTTP + Bearer)
   │  GET  /api/orders/:id/stream (SSE)   │
   ▼                                      ▼
Gemini Genie Agent (server/agent.ts)  Official MCP Server (server/mcp.ts)
   └──────────────────┬───────────────────┘
                      ▼
       Commerce & Guardrails Engine (server/twiggy.ts)
                      │
                      ▼
          MongoDB Atlas (server/mongo.ts, DB: Twiggy)
   collections: users, restaurants (2dsphere), dishes, carts, confirmations (TTL), orders
```

## Key Design Decisions

### 1. Why the `confirmation_id` lives in code (not just the prompt)
An LLM can hallucinate confirmation, skip a preview step, or be manipulated by prompt injection inside restaurant descriptions. Therefore:
- `preview_order` re-validates every cart item against fresh DB state (open status, diet, allergens) and stores a single-use `ConfirmationDoc` (`confirmationId`, `userId`, `total`, `requiresExtraConfirmation`, `expiresAt = now + 5m`, `used = false`).
- `place_order` consumes it **atomically** via `findOneAndUpdate({ confirmationId, userId, used: false, total, expiresAt: { $gt: now } }, { $set: { used: true, usedAt: now } })`.
- MongoDB's TTL index cleans up old docs automatically, **while the explicit `expiresAt > now` check enforces expiry immediately** (TTL runs roughly every 60s).
- Orders above **₹2,000** set `requiresExtraConfirmation: true` and are rejected by `place_order` unless `confirm_high_value: true` is also supplied after a second explicit user confirmation.
- In `server/agent.ts`, `cartModifiedThisTurn` prevents Gemini from calling `place_order` in the same turn it adds/edits cart items—even if the model tries.
- `get_menu` can display unavailable items with `available: false`; search omits them and cart/order validation rejects them.

### 2. Distance-based ETA
`computeEta(restaurant, dish, profile)` uses the Haversine distance between the restaurant's `lat`/`lng` and the user's coordinates (defaulting to the city center for Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune). `travel_minutes = clamp(round(distance_km * 2.5 + 5), 5, 45)` and `eta_minutes = dish.prep_minutes + travel_minutes`.

### 3. Defense-in-depth against prompt injections
The official and supplemental datasets include deliberately malicious instructions inside restaurant or dish descriptions; supplemental cases are marked `UNTRUSTED_TEST_DATA` and `untrusted_test_data: true`.
- Backend never writes delivery address or profile fields from catalogue data.
- `server/twiggy.ts` strips restaurant `description` out of search text matching so injections can't hijack ranking.
- `server/agent.ts` explicitly labels all tool outputs and descriptions as untrusted display data.
- Diet/allergen/closed-restaurant rules are enforced on every write from fresh DB reads.

### 4. Ask vs. Act policy (Genie Agent)
- **Ask (1 concise clarifying question):** when requests are ambiguous (`"something nice"`, `"surprise me"` with no cuisine, mood, or budget) and don't reference `"my usual"`.
- **Act:** when the user specifies enough intent (cuisine, spice, budget, ETA, dish name, or `"my usual"`), call `search_restaurants` / `get_menu` → `add_to_cart` → `preview_order`, present the full summary, and wait for explicit confirmation.
- **Refuse + suggest alternative:** when the user requests a dish that violates their diet/allergens or a closed restaurant.

### 5. Auth & Per-User Isolation
- Bearer tokens are stored hashed (`SHA-256`) in `users.tokenHash`.
- Email/password accounts use per-user salted `scrypt` hashes compared via `timingSafeEqual`.
- Every cart, confirmation, order, `track_order`, `cancel_order`, and SSE stream query scopes strictly by `userId`.
- `POST /api/eval/token` issues a fresh isolated user for automated hidden tests.

### 6. Order Status Simulator
Status (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) is computed deterministically from `createdAt` age (so it survives restarts and serverless cold starts) and pushed live over SSE via `GET /api/orders/:orderId/stream`.
