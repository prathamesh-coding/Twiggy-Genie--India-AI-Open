import fs from 'node:fs';
import path from 'node:path';

let loaded = false;

export function loadEnv(envPath = path.resolve(process.cwd(), '.env')) {
  if (loaded) return;
  loaded = true;
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function getEnv(key, fallback = undefined) {
  loadEnv();
  const val = process.env[key];
  if (val === undefined || val === '') return fallback;
  return val;
}

export function getConfig() {
  loadEnv();
  const llmApiKey =
    process.env.LLM_API_KEY ||
    process.env.GROQ_API_KEY ||
    process.env.groq_api_key ||
    '';

  return {
    port: Number(process.env.PORT || 3000),
    databaseUrl: (process.env.DATABASE_URL || '').trim(),
    pgSsl: process.env.PG_SSL,
    sqlitePath: process.env.SQLITE_PATH || 'data/twiggy.db',
    baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`,
    mcpUrl: process.env.MCP_URL || `http://localhost:${process.env.PORT || 3000}/mcp`,
    llmProvider: (process.env.LLM_PROVIDER || 'groq').toLowerCase(),
    llmApiKey,
    llmModel: process.env.LLM_MODEL || 'openai/gpt-oss-20b',
    llmTpmLimit: Number(process.env.LLM_TPM_LIMIT ?? 7500),
    apiTimeoutMs: Number(process.env.API_TIMEOUT_MS || 8000),
    simStepSeconds: Number(process.env.SIM_STEP_SECONDS || 20),
    tokenTtlDays: Number(process.env.TOKEN_TTL_DAYS || 30),
    confirmationTtlSeconds: Number(process.env.CONFIRMATION_TTL_SECONDS || 300),
    secondConfirmationThresholdPaise:
      Number(process.env.SECOND_CONFIRMATION_THRESHOLD_RUPEES || 2000) * 100,
    rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE || 60),
  };
}
