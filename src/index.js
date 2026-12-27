import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { openDatabase } from './db/index.js';
import { createAuthService } from './auth/service.js';
import { requireAuth } from './auth/middleware.js';
import { createConfirmService } from './confirm/service.js';
import { createCommerceService } from './commerce/service.js';
import { createOrderSimulator } from './simulator/index.js';
import { createApiRouter } from './api/routes.js';
import { createRateLimiter } from './api/rateLimit.js';
import { createMcpHandler } from './mcp/server.js';
import { runGenieTurnStream } from './agent/service.js';
import { ChatRequestSchema } from './shared/schemas.js';
import { AppError } from './shared/errors.js';
import { ERROR_CODES } from './shared/enums.js';
import { getConfig } from './utils/env.js';
import { logger } from './utils/logger.js';

export function createApp({
  dbPath,
  clock,
  simStepSeconds,
  confirmationTtlSeconds,
  secondConfirmationThresholdPaise,
  rateLimitPerMinute,
  modelOverride = null,
  mcpUrl = null,
} = {}) {
  const cfg = getConfig();
  const db = openDatabase(dbPath || cfg.sqlitePath);
  const authService = createAuthService(db, { clock });
  const confirmService = createConfirmService(db, {
    clock,
    ttlSeconds: confirmationTtlSeconds ?? cfg.confirmationTtlSeconds,
    secondConfirmationThresholdPaise:
      secondConfirmationThresholdPaise ?? cfg.secondConfirmationThresholdPaise,
  });
  const commerceService = createCommerceService(db, confirmService, { clock });
  const simulator = createOrderSimulator(db, commerceService, {
    stepSeconds: simStepSeconds ?? cfg.simStepSeconds,
  });

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Static web UI (Genie)
  app.use('/ui', express.static(path.resolve('src/ui')));
  app.use(express.static(path.resolve('public')));

  // REST API
  const apiRouter = createApiRouter({
    authService,
    commerceService,
    rateLimitPerMinute: rateLimitPerMinute ?? cfg.rateLimitPerMinute,
  });
  app.use('/api', apiRouter);

  // Streaming Genie chat endpoint (/api/chat)
  const chatAuth = requireAuth(authService, { bearerOnly: false });
  const chatLimiter = createRateLimiter({
    maxPerMinute: rateLimitPerMinute ?? cfg.rateLimitPerMinute,
  });

  app.post('/api/chat', chatAuth, chatLimiter, async (req, res) => {
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          parsed.error.issues.map((i) => i.message).join('; ')
        ).toJSON(),
      });
    }

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (res.flushHeaders) res.flushHeaders();

    const writeEvent = (evt) => {
      if (!res.writableEnded) {
        res.write(`${JSON.stringify(evt)}\n`);
      }
    };

    try {
      const serverPort = req.socket?.localPort || cfg.port;
      const effectiveMcpUrl = mcpUrl || `http://127.0.0.1:${serverPort}/mcp`;
      const preferenceSummary = commerceService.getPreferenceSummary(req.auth.user.id);
      const pendingPreview = commerceService.getActiveConfirmationForCart(req.auth.user.id);

      const outcome = await runGenieTurnStream({
        user: req.auth.user,
        bearerToken: req.bearerToken,
        messages: parsed.data.messages,
        mcpUrl: effectiveMcpUrl,
        preferenceSummary,
        pendingPreview,
        modelOverride,
        onEvent: writeEvent,
      });

      // Always send final cart snapshot to keep UI strictly synced
      const latestCart = commerceService.viewCart(req.auth.user.id);
      writeEvent({ type: 'cart', cart: latestCart });
      writeEvent({
        type: 'done',
        toolCalls: outcome.toolCalls,
        usage: outcome.usage,
      });
    } catch (err) {
      logger.error('Chat stream error', err);
      const code = err instanceof AppError ? err.code : ERROR_CODES.LLM_ERROR;
      const message = err?.message || 'Chat request failed';
      writeEvent({ type: 'error', error: { code, message } });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // Streamable HTTP MCP endpoint (/mcp) — strictly requires Bearer token
  const mcpAuth = requireAuth(authService, { bearerOnly: true });
  const mcpLimiter = createRateLimiter({
    maxPerMinute: rateLimitPerMinute ?? cfg.rateLimitPerMinute,
  });
  const mcpHandler = createMcpHandler({ commerceService });
  app.post('/mcp', mcpAuth, mcpLimiter, mcpHandler);
  app.get('/mcp', mcpAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed in stateless MCP mode.' },
      id: null,
    });
  });
  app.delete('/mcp', mcpAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed in stateless MCP mode.' },
      id: null,
    });
  });

  // Centralized error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.httpStatus).json({ error: err.toJSON() });
    }
    if (err?.code === 'SQLITE_BUSY' || err?.code === 'SQLITE_LOCKED') {
      return res.status(503).json({
        error: {
          code: ERROR_CODES.DB_BUSY,
          message: 'Database is busy, please retry.',
          retryable: true,
        },
      });
    }
    logger.error('Unhandled HTTP error', err);
    return res.status(500).json({
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Internal server error',
        retryable: false,
      },
    });
  });

  return { app, db, authService, confirmService, commerceService, simulator };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = getConfig();
  const { app, db, simulator } = createApp();
  const server = app.listen(cfg.port, () => {
    logger.success(`Twiggy Genie server listening on http://localhost:${cfg.port}`);
    logger.info(`MCP endpoint ready at http://localhost:${cfg.port}/mcp`);
    simulator.start();
  });

  const shutdown = () => {
    logger.info('Shutting down gracefully');
    simulator.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
