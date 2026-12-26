# Twiggy Genie

Order food safely from **any MCP-capable AI assistant** (Claude Desktop, Cursor, MCP Inspector) or **Twiggy's own Gemini-powered Genie chat**.

**Live demo:** [Twiggy Genie](https://twiggy-genie-p2x9.onrender.com) · **MCP endpoint:** [Streamable HTTP](https://twiggy-genie-p2x9.onrender.com/mcp)  
The Render free instance may take 50 seconds or more to wake after inactivity.

Built on the official **120-restaurant / 3,000-dish** challenge dataset plus a separate deterministic **120-restaurant / 3,000-dish** supplement across the same 6 Indian cities. The runtime catalog contains **240 restaurants and 6,000 dishes**; official IDs and source files remain unchanged. Uses **MongoDB Atlas**, the **official `@modelcontextprotocol/sdk` Streamable HTTP transport**, and **Google Gemini** (`@google/genai`) tool calling.

## Architecture

1. **Commerce Engine & Guardrails (`server/twiggy.ts`, `server/mongo.ts`)** — MongoDB Atlas persistence (`users`, `restaurants`, `dishes`, `carts`, `confirmations`, `orders`), distance-based ETA (haversine km → travel minutes + `prep_minutes`), diet/allergen/closed-restaurant guardrails enforced in code, atomic single-use `confirmation_id` expiry, second confirmation above ₹2,000, and timestamp-driven order simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
2. **Remote MCP Server (`server/mcp.ts`)** — Official `@modelcontextprotocol/sdk` Streamable HTTP endpoint at `/mcp` with per-user bearer auth and typed Zod input & output schemas for all 8 required tools:
   `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
3. **Genie Agent & Web App (`server/agent.ts`, `client/src/pages/Home.tsx`)** — Gemini tool-calling agent streamed over SSE (`POST /api/chat`) with live tool-call traces, auth/profile modal, live cart panel, high-value >₹2,000 double confirmation, preference memory from past orders, Hinglish support, optional voice input (Web Speech API), and live SSE order tracking (`GET /api/orders/:orderId/stream`).

See [ARCHITECTURE.md](./ARCHITECTURE.md) for schema details, confirmation design, prompt-injection defense, and walkthrough notes.

## Quick start

```bash
cp .env.example .env
# Fill in MONGODB_URI, MONGODB_DB=Twiggy, and GEMINI_API_KEY
pnpm install
pnpm db:seed   # idempotently seeds the combined 240 restaurants, 6,000 dishes, and indexes
pnpm dev       # starts backend + Vite UI on http://localhost:3000
```

## Supplemental development dataset

The official challenge data stays in `data/twiggy_genie_v1/`. The generated extension is in [`data/twiggy_genie_supplemental_v1/`](./data/twiggy_genie_supplemental_v1/), with JSON/CSV catalogs, 15 extra test intents, and its field/coverage README. It uses non-colliding IDs (`R121`–`R240`, `D3001`–`D6000`) and the existing `pnpm db:seed` entry point upserts both catalogs without deleting records.

```bash
pnpm data:generate:supplemental   # fixed-seed generation
pnpm data:validate:supplemental   # IDs, references, diets, allergens, price/spice coverage
pnpm db:seed                      # seed both official and supplemental records
```

Generated descriptions that contain adversarial text are flagged as untrusted test data. Allergens are inferred from the listed ingredients only; cross-contamination is explicitly unverified.

## Deploy on Render

1. Push this repository to GitHub and connect it in Render with **New → Blueprint**; Render will read [`render.yaml`](./render.yaml) and build the included Dockerfile.
2. Set the private `MONGODB_URI` and `GEMINI_API_KEY` values when prompted. Keep them in Render's environment settings, not in Git. `MONGODB_DB` defaults to `Twiggy`.
3. Configure MongoDB Atlas network access to allow connections from your Render service, then deploy. On startup, the app seeds the catalog if the database is missing restaurants or dishes.
4. Verify the service is healthy at `/api/health`. Use your Render service URL as the base URL for the web app and `/mcp` for MCP clients.

### Tests & Evaluator

```bash
pnpm check                  # TypeScript typecheck
pnpm test                   # Vitest suite (guardrails, ETA, auth, MCP SDK, injections)
pnpm build                  # production build
node scripts/eval.mjs       # auto-runs Gemini agent eval if GEMINI_API_KEY is set, else MCP guardrail eval
node scripts/eval.mjs --mode=mcp   # deterministic Streamable HTTP MCP guardrail eval (25 intents)
node scripts/eval.mjs --mode=agent --all  # full 40-intent Gemini agent eval
```

## Getting a test token & calling `/mcp`

```bash
TOKEN=$(curl -s http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | jq -r .token)

# List all 8 typed MCP tools
curl -s http://localhost:3000/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Call search_restaurants over MCP
curl -s http://localhost:3000/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_restaurants","arguments":{"city":"Bengaluru","max_price":300,"max_eta":30}}}'
```

### Using with MCP Inspector / Claude Desktop / Cursor
- Transport: **Streamable HTTP**
- URL: `<your-live-url>/mcp`
- Header: `Authorization: Bearer <token from POST /api/eval/token>`

## Latest Evaluation Results

### Verified locally (`2026-12-26`)
- **Vitest suite (`pnpm test`):** **136 / 136 passed across 9 files** (includes supplemental catalog retrieval, unavailable-item blocking, distance-based ETA, diet & case-insensitive allergen guardrails, closed restaurants, single-use/user-scoped/total-matched `confirmation_id`, >₹2,000 double confirmation, prompt-injection resilience, signup/login/profile, and official MCP SDK `tools/list` + `outputSchema` + `tools/call`).
- **Streamable HTTP MCP guardrail eval (`node scripts/eval.mjs --mode=mcp`, 25 intents):**
  - Task success rate: **25 / 25 (100%)**
  - Constraint violations: **0**
  - Average tool calls: **4.00** (`search_restaurants → add_to_cart → preview_order → invalid place_order block`)
  - Average latency: **12.0 ms**
  - Estimated LLM cost: **$0.00** (deterministic MCP mode)
- **Full Gemini agent eval (`node scripts/eval.mjs --mode=agent`):** Ready to run as soon as `GEMINI_API_KEY` is added to `.env`. Add your key and re-run to record live Gemini task success, clarifying-question accuracy, injection resistance, tokens, and USD cost.
