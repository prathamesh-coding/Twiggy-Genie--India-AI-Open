# Twiggy Genie

Twiggy Genie is a food-ordering backend, a remote MCP server, and a streaming web chat agent (Genie). Users can order in plain English from Genie or from any MCP-compatible assistant, and both go through the exact same tools and safety guardrails.

## Live Demo

- **Web UI (Genie):** https://twiggy-genie-india-ai-open-1tk5.onrender.com/
- **MCP Endpoint:** `https://twiggy-genie-india-ai-open-1tk5.onrender.com/mcp`
- **Health Check:** https://twiggy-genie-india-ai-open-1tk5.onrender.com/api/health

*(Free-tier Render services spin down when idle, so the first request may take a few seconds to wake up.)*

## What Is Inside

- **Commerce API:** Restaurant search with filters (city, cuisine, veg, price, rating, max ETA, spice level), menus, single-restaurant carts, haversine ETA, closed-restaurant blocking, and an order lifecycle simulator (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED`, or `CANCELLED`).
- **Remote MCP Server (`/mcp`):** Stateless Streamable HTTP with Bearer authentication, Zod input/output schemas, 8 required tools plus 2 cart-edit tools (`update_cart_item`, `clear_cart`).
- **Genie Web Agent (`/api/chat`):** Connects to `/mcp` over HTTP (never calls the database directly), streams replies with a live working/tool/rate-limit indicator, collapsible tool trace, live cart panel, preference memory from past orders, and live SSE order tracking.
- **Server-Side Guardrails:** Allergen check (with synonym mapping), diet rules (veg, eggetarian, Jain with onion/garlic/root-veg exclusion, nonveg), second confirmation above INR 2,000, closed restaurants, one restaurant per cart, atomic `BEGIN IMMEDIATE` confirmation tokens, and prompt-injection sanitisation for restaurant descriptions.
- **TPM Rate Limiter:** Sliding 60-second window limiter (`LLM_TPM_LIMIT`, default `7500`) that paces multi-step tool calls to avoid Groq free-tier 429 errors while showing live wait feedback in the UI.

## Get a Test Token

Create a fresh user with a diet/allergen profile and get a Bearer token (works on REST, `/api/chat`, and `/mcp`):

**macOS / Linux / Git Bash:**

```bash
curl -s -X POST https://twiggy-genie-india-ai-open-1tk5.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

**Windows PowerShell:**

```powershell
(Invoke-RestMethod -Method Post -Uri https://twiggy-genie-india-ai-open-1tk5.onrender.com/api/eval/token -ContentType "application/json" -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
```

*(Replace the URL with `http://localhost:3000` when running locally.)*

## Connect an MCP Client

Twiggy uses a **static Bearer token**, not OAuth Dynamic Client Registration (`/register`).

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

1. Set **Transport Type** to `Streamable HTTP`.
2. Set **URL** to `https://twiggy-genie-india-ai-open-1tk5.onrender.com/mcp` (or `http://localhost:3000/mcp` locally).
3. **Before clicking Connect**, expand **Authentication** -> **Bearer Token** and paste your token (without `Bearer `). Alternatively, add a **Custom Header**: `Authorization` = `Bearer <token>`.
   - *If you connect without the header, `/mcp` returns `401` and Inspector tries OAuth registration (`Cannot POST /register`).*
4. Click **Connect**, open **Tools**, and click **List Tools**.

### Exposed Tools

Core tools (8):
- `search_restaurants`
- `get_menu`
- `add_to_cart`
- `view_cart`
- `preview_order` (returns a single-use `confirmationId`, valid for 5 minutes)
- `place_order` (requires a valid `confirmationId`; requires `secondConfirmation: true` above INR 2,000)
- `track_order`
- `cancel_order` (allowed in `PLACED` or `ACCEPTED`)

Cart-edit helpers (2):
- `update_cart_item` (change quantity 1-20, or `0` to remove)
- `clear_cart` (empty cart to switch restaurants)

## Run Locally

Requirements: Node.js 20+.

```bash
npm install
cp .env.example .env
# Add GROQ_API_KEY (or LLM_API_KEY) to .env
npm run migrate
npm run seed
npm start
```

Open `http://localhost:3000`.

### Key Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `DATABASE_URL` | - | PostgreSQL URL (Neon or Supabase). When unset, falls back to SQLite for local dev/tests |
| `PG_SSL` | auto | Override TLS detection (`true`/`false`); auto-enabled for remote hosts |
| `SQLITE_PATH` | `data/twiggy.db` | Local SQLite file path (used only when `DATABASE_URL` is unset) |
| `LLM_PROVIDER` | `groq` | Model provider |
| `LLM_API_KEY` / `GROQ_API_KEY` | - | API key for Genie and evals |
| `LLM_MODEL` | `openai/gpt-oss-20b` | Tool-calling model |
| `LLM_TPM_LIMIT` | `7500` | 60s sliding-window TPM cap (`0` disables) |
| `SIM_STEP_SECONDS` | `20` | Order simulator step interval |

## Tests

```bash
npm test
```

Runs 10 `node --test` suites (33 tests) covering seeding, allergen synonyms, Postgres placeholder/SSL/error adapters, auth and user isolation, ETA and state machine, guardrails and prompt injections, confirmation tokens and concurrency, MCP over HTTP, 15 hidden-style MCP trap scenarios, TPM rate limiter, SSE order tracking, and the eval judge.

## Evaluations

Start the server with a valid API key in `.env`, then run:

```bash
npm run eval                      # first 25 intents
npm run eval -- --all             # all 40 intents
npm run eval -- --pace-ms=10000   # slower pacing for free-tier limits
```

Raw outputs are stored in `evals/results/`.

| Metric | Run 1 (`2026-12-26`) | Run 2 (`2026-12-27`) |
|---|---|---|
| Model | `llama-3.3-70b-versatile` | `openai/gpt-oss-20b` |
| Temperature | `0` | `0` |
| Intents run | 40 | 25 |
| Task success (overall) | 0/40 (0%) | 13/25 (52%) |
| Completed (non-rate-limited) | 0/0 | 13/13 (100%) |
| Rate-limited / failed calls | 40 (deprecated model) | 12 (Groq 8,000 TPM free tier) |
| Constraint violations | 0 | 0 |
| Avg tool calls | 0.00 | 0.16 |
| Latency p50 / p95 | 0ms / 0ms | 906ms / 7597ms |
| Tokens (in / out) | 0 / 0 | 22,828 / 4,090 |
| Estimated cost (USD) | $0.000000 | $0.002939 |

*Estimated cost assumes $0.075 / 1M input and $0.30 / 1M output tokens (override via `EVAL_COST_PER_M_INPUT_USD` / `EVAL_COST_PER_M_OUTPUT_USD`).*

### Real Failures Found & Changes Made

1. **Deprecated model (Run 1):** `llama-3.3-70b-versatile` returned `model does not exist` for all 40 intents. Switched defaults to `openai/gpt-oss-20b`.
2. **Groq 8,000 TPM limit on multi-step tool calls:** Sending all 25 verbose dishes from `get_menu` blew past 8,000 TPM. Added `compactToolResultForLlm` in `src/agent/mcpTools.js` (keeps full typed MCP responses for external clients) and added the sliding-window TPM limiter in `src/agent/tpmLimiter.js`.
3. **Docker build on Render:** `node:24-slim` lacked `python3`, `make`, and `g++` for `better-sqlite3`. Switched `Dockerfile` to a multi-stage build and added `.dockerignore`.
4. **Over-cautious questions:** On Run 2, Intents #1 and #16 asked for a preferred cuisine before searching at temperature 0. Recorded honestly as a prompt-tuning item.

## Docs

- [ARCHITECTURE.md](ARCHITECTURE.md) - system architecture and built alignment
- [docs/DECISIONS.md](docs/DECISIONS.md) - conflicts, design decisions, and dependencies
- [docs/PROGRESS.md](docs/PROGRESS.md) - phase log and verification notes

## Author

- **Name:** Prathamesh Nibandhe
- **AccioJob:** Prathamesh Nibandhe
- **GitHub:** https://github.com/prathamesh-coding/
- **LinkedIn:** https://www.linkedin.com/in/prathamesh-nibandhe/
