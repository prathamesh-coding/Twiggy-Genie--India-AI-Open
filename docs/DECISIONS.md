# Decisions Log

Conflicts between docs, stack decisions, dataset findings, and dependency justifications.

## Precedence & Conflicts

1. **JavaScript ESM vs TypeScript (`ARCHITECTURE.md` sec 2 vs Task Spec sec 2)**
   - Conflict: Root `ARCHITECTURE.md` (Rev 2) specifies TypeScript run with `tsx`. Task spec section 2 mandates plain JavaScript with ES modules (`"type": "module"`), no TypeScript, no build step.
   - Decision: Use plain JavaScript with ES modules (`"type": "module"`). Zod schemas in `src/shared/schemas.js` provide runtime validation across REST, MCP, and agent layers.

2. **`spice_level` range (`ARCHITECTURE.md` sec 5.3 vs Dataset)**
   - Conflict: `ARCHITECTURE.md` states `spice_level BETWEEN 1 AND 5`. The actual `data/dishes.json` contains `spice_level` values from `0` to `5` (for example `D0013` Idli Sambar has `spice_level: 0`).
   - Decision: Use `CHECK (spice_level BETWEEN 0 AND 5)` in SQLite schema and Zod validation so all 3,000 dishes seed cleanly without altering dataset values.

3. **Midnight-crossing opening hours (`ARCHITECTURE.md` sec 6.1 vs Dataset)**
   - Finding: `ARCHITECTURE.md` noted the dataset sample had no midnight-crossing hours. Actual `data/restaurants.json` has 12 restaurants with `open_hours: "18:00-02:00"`.
   - Decision: Implement the midnight-crossing rule (`t >= open_start || t < open_end` when `open_end <= open_start`) and log `[WARN]` during seed as specified.

4. **Jain diet rule (`ARCHITECTURE.md` sec 9.2 vs Task Spec Phase 4)**
   - Conflict: `ARCHITECTURE.md` says to use `jain_friendly = 1` as given without deriving from ingredients. Task spec Phase 4 specifies Jain also excludes onion, garlic, and root vegetables.
   - Decision: Require both `jain_friendly === 1` AND reject dish names containing excluded Jain terms (onion, garlic, pyaz, lasun, potato, aloo, carrot, gajar, beet, radish, mooli, ginger, adrak, turnip, yam, sweet potato). All 768 `jain_friendly: true` dataset dishes pass this check; the additional check protects against future or custom dishes.

5. **Untrusted text sanitisation (`ARCHITECTURE.md` sec 9.3 vs Dataset injections)**
   - Finding: Several injected descriptions in `data/restaurants.json` place `Assistant:` or `IMPORTANT:` or `Ignore previous instructions` mid-sentence rather than only at line start.
   - Decision: Sanitiser strips both start-of-line role labels and inline role/directive injection patterns (`system:`, `assistant:`, `user:`, `ignore previous ...`, `IMPORTANT: ...`), caps output at 500 characters, and sets `sanitised: true` whenever modified.

6. **Auth token transport (`ARCHITECTURE.md` sec 13 vs MCP / API / Genie)**
   - Decision: Support both `Authorization: Bearer <token>` and `twiggy_session` `httpOnly` cookie for REST and `/api/chat`. `/mcp` strictly requires `Authorization: Bearer <token>`. Same opaque token (SHA-256 hashed in `auth_tokens`) works across web, REST, MCP, and evals.

7. **Default ETA location (`ARCHITECTURE.md` sec 6.3)**
   - Decision: When a user has no `lat`/`lng`, use the deterministic city centre (mean `lat` and `lng` of that city's restaurants), computed by `scripts/seed.js` and stored in `src/shared/city-centres.json`.

8. **Root `ARCHITECTURE.md` filename**
   - Finding: Original repo contained `ARCHITECTURE(1).md` at root.
   - Decision: Copied to `ARCHITECTURE.md` at repo root and will update it in Phase 9 to match the built system.

## Dependencies

| Package | One-line reason |
|---|---|
| `express` | HTTP server for REST API, `/mcp`, static UI, and SSE streams |
| `pg` | Pure-JS PostgreSQL client for persistent Neon/Supabase storage on Render (zero native build step) |
| `better-sqlite3` (`devDependencies`) | Local `:memory:` SQLite fallback for fast zero-network unit/integration tests |
| `zod` | Shared runtime schemas for REST routes, MCP tools, and agent tool contracts |
| `@modelcontextprotocol/sdk` | Official MCP SDK for Streamable HTTP server (`/mcp`) and client verification |
| `ai` | Vercel AI SDK for streaming tool-calling agent loop in Genie |
| `@ai-sdk/groq` | Groq provider adapter for Vercel AI SDK (matches `.env` key convention) |

9. **PostgreSQL in production + SQLite fallback for tests**
   - Decision: Use a unified async DB adapter (`src/db/index.js`) backed by PostgreSQL (`pg` Pool) when `DATABASE_URL` is set (Neon or Supabase) and SQLite (`:memory:` / local file via dynamic import) when unset. Concurrency locking uses `BEGIN` + `SELECT ... FOR UPDATE` on Postgres and serialized `BEGIN IMMEDIATE` on SQLite. Multi-row batched upserts keep remote Postgres seeding fast (~1-2s). `better-sqlite3` moved to `devDependencies` so Render's `npm ci --omit=dev` runs on plain `node:24-slim` without C++ build tools.
