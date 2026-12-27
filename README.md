# Twiggy Genie

Twiggy Genie is a food-ordering commerce backend, remote Streamable HTTP MCP server, and streaming web agent (Genie) that orders exclusively through the same MCP tools.

## Setup

Requirements: Node.js 20+ (tested on Node 24.19.0).

```bash
npm install
cp .env.example .env
# Set GROQ_API_KEY (or LLM_API_KEY) in .env for Genie chat and eval runs
npm run migrate
npm run seed
npm start
```

Server defaults to `http://localhost:3000`:
- Web UI (Genie): `http://localhost:3000/`
- REST API: `http://localhost:3000/api/*`
- Remote MCP endpoint: `http://localhost:3000/mcp` (requires `Authorization: Bearer <token>`)

## Test Token (Eval Contract)

Create a fresh user with a profile and receive a bearer token usable for REST, `/api/chat`, and `/mcp`:

**Bash / macOS / Linux:**

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

**Windows PowerShell:**

```powershell
(Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/eval/token -ContentType "application/json" -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
```

Response:

```json
{"token":"<opaque-hex-token>"}
```

## Connecting an MCP Client

All requests to `POST /mcp` run in stateless Streamable HTTP mode and require `Authorization: Bearer <token>`. Twiggy uses a **static Bearer token**, not OAuth Dynamic Client Registration (`/register`).

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

1. Set **Transport Type** to `Streamable HTTP`.
2. Set **URL** to `http://localhost:3000/mcp`.
3. **Before clicking Connect**, expand **Authentication** -> **Bearer Token** and paste `<token>` (without the `Bearer ` prefix). Alternatively, under **Custom Headers**, add `Authorization` = `Bearer <token>`.
   - If you click Connect without the header, `/mcp` returns `401 Unauthorized` and Inspector falls back to OAuth Dynamic Client Registration, failing with `Cannot POST /register`.
4. Click **Connect**, open the **Tools** tab, click **List Tools**, and run `search_restaurants` -> `get_menu` -> `add_to_cart` -> `preview_order` -> `place_order`.

### Programmatic Client (`@modelcontextprotocol/sdk`)

```javascript
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'my-client', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3000/mcp'), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
await client.connect(transport);
const tools = await client.listTools();
```

### Exposed MCP Tools

Core required tools (8):
- `search_restaurants`
- `get_menu`
- `add_to_cart`
- `view_cart`
- `preview_order` (returns single-use `confirmationId`, 5-minute TTL, `requiresSecondConfirmation` above INR 2,000)
- `place_order` (atomic `BEGIN IMMEDIATE` validation + order insert + token consumption)
- `track_order`
- `cancel_order` (allowed from `PLACED` or `ACCEPTED` only)

Multi-turn cart edit tools (2):
- `update_cart_item` (change quantity 1-20 or set `0` to remove)
- `clear_cart` (empty open cart to switch restaurants)

## Verification & Tests

```bash
npm test
```

Runs `scripts/run-tests.js` and all 10 `node --test` suites (31 tests covering data seeding, allergen synonyms, auth & isolation, ETA & state machine, guardrails & prompt injection sanitiser, transactional confirmation tokens & concurrency, MCP over HTTP, 15 hidden MCP trap scenarios, TPM sliding-window limiter & status labels, SSE order tracking, and eval judge).

## Evals

Start the server (`npm start`) with a valid `GROQ_API_KEY` or `LLM_API_KEY` in `.env`, then run:

```bash
npm run eval                      # runs first 25 intents
npm run eval -- --all             # runs all 40 intents
npm run eval -- --pace-ms=10000   # extra pacing for free-tier TPM limits
```

Raw JSON results are committed in `evals/results/`.

### Latest Eval Results (`evals/results/2026-12-27.json`)

| Metric | Run 1 (`2026-12-26`) | Run 2 (`2026-12-27`) |
|---|---|---|
| Provider / Model | `groq` / `llama-3.3-70b-versatile` (temp 0) | `groq` / `openai/gpt-oss-20b` (temp 0) |
| Intents run | 40 | 25 |
| Task success (overall) | 0/40 (0%) | 13/25 (52%) |
| Completed (non-rate-limited) | 0/0 | 13/13 (100%) |
| Rate-limited / failed calls | 40 (model deprecated on Groq) | 12 (Groq 8,000 TPM free-tier quota) |
| Constraint violations | 0 | 0 |
| Avg tool calls | 0.00 | 0.16 |
| Latency p50 / p95 | 0ms / 0ms | 906ms / 7597ms |
| Tokens (in / out) | 0 / 0 | 22,828 / 4,090 |
| Estimated cost (USD) | $0.000000 | $0.002939 |

*Cost assumption (override via `EVAL_COST_PER_M_INPUT_USD` / `EVAL_COST_PER_M_OUTPUT_USD`): $0.075 / 1M input, $0.30 / 1M output.*

### Real Eval Failures & Changes Made

1. **Deprecated model (Run 1, `2026-12-26`):** `llama-3.3-70b-versatile` failed 40/40 with `"model does not exist"`. Updated defaults in `src/utils/env.js`, `src/agent/service.js`, `.env.example`, and `render.yaml` to `openai/gpt-oss-20b`.
2. **Groq 8,000 TPM rate limits on multi-step tool calls:** Initial probe of Intent #1 hit `TPM Limit 8000` after `get_menu` dumped 25 verbose dishes. Added `compactToolResultForLlm` in `src/agent/mcpTools.js` (cuts LLM-facing menu/search payloads while keeping full typed MCP responses for external clients) and automatic 429 retry/backoff in `scripts/eval.js`. Even after compaction, 12/25 intents in Run 2 hit the free-tier 8,000 TPM ceiling during back-to-back runs.
3. **Over-cautious clarifying questions:** At `temperature: 0`, Intents #1 and #16 asked `"preferred cuisine?"` before searching even though city and diet were known. Still passed server-state safety checks with 0 violations, and documented as a known prompt-tuning opportunity.

## Known Limits

- Groq free-tier (`on_demand`) enforces 8,000 TPM on `openai/gpt-oss-20b`, so back-to-back multi-step eval runs hit 429 limits without a higher-tier key or longer pacing (`--pace-ms`).
- Only `@ai-sdk/groq` is installed as the LLM provider adapter.
- SQLite is single-writer, so deployment should run a single Node process backed by a persistent disk volume.
- Rate limiting is in-memory per process (60 requests/min per user).
- Order tracking SSE polls SQLite every 2 seconds per active stream.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) - system design and implementation alignment
- [docs/BRIEF.md](docs/brief.md) - project brief
- [docs/DECISIONS.md](docs/DECISIONS.md) - conflict resolutions and dependency reasons
- [docs/PROGRESS.md](docs/PROGRESS.md) - phase status and notes
- [docs/UI_RULES.md](docs/UI_RULES.md) - UI rules
