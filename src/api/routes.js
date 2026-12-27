import express from 'express';
import {
  AddToCartInputSchema,
  EvalTokenSchema,
  GetMenuInputSchema,
  LoginSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  ProfileUpdateSchema,
  SearchRestaurantsInputSchema,
  SignupSchema,
  UpdateCartItemInputSchema,
} from '../shared/schemas.js';
import { AppError } from '../shared/errors.js';
import { ERROR_CODES } from '../shared/enums.js';
import { clearSessionCookie, requireAuth, setSessionCookie } from '../auth/middleware.js';
import { createRateLimiter } from './rateLimit.js';
import { logger } from '../utils/logger.js';

function parseOrThrow(schema, payload) {
  const result = schema.safeParse(payload);
  if (!result.success) {
    const msg = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, msg, {
      httpStatus: 400,
      details: result.error.issues,
    });
  }
  return result.data;
}

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createApiRouter({ authService, commerceService, rateLimitPerMinute = 60 }) {
  const router = express.Router();
  const authAny = requireAuth(authService, { bearerOnly: false });
  const limiter = createRateLimiter({ maxPerMinute: rateLimitPerMinute });

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'twiggy-genie', timestamp: new Date().toISOString() });
  });

  // Auth routes
  router.post(
    '/auth/signup',
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(SignupSchema, req.body);
      const { user, token, expiresAt } = await authService.signup(input);
      setSessionCookie(res, token, expiresAt);
      res.status(201).json({ user, token, expiresAt });
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(LoginSchema, req.body);
      const { user, token, expiresAt } = await authService.login(input);
      setSessionCookie(res, token, expiresAt);
      res.json({ user, token, expiresAt });
    })
  );

  router.post(
    '/auth/logout',
    authAny,
    asyncHandler(async (req, res) => {
      await authService.revokeToken(req.bearerToken);
      clearSessionCookie(res);
      res.json({ ok: true });
    })
  );

  router.get(
    '/auth/me',
    authAny,
    asyncHandler(async (req, res) => {
      const prefs = await commerceService.getPreferenceSummary(req.auth.user.id);
      res.json({ user: req.auth.user, preferences: prefs });
    })
  );

  router.patch(
    '/auth/profile',
    authAny,
    asyncHandler(async (req, res) => {
      const patch = parseOrThrow(ProfileUpdateSchema, req.body);
      const user = await authService.updateProfile(req.auth.user.id, patch);
      res.json({ user });
    })
  );

  // Required automated-test eval token endpoint
  router.post(
    '/eval/token',
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(EvalTokenSchema, req.body);
      const { token } = await authService.createEvalUserAndToken(input);
      logger.info(`Issued eval token for city=${input.city} diet=${input.diet}`);
      res.status(201).json({ token });
    })
  );

  // Protected commerce routes
  router.get(
    '/restaurants',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const raw = {
        city: req.query.city,
        cuisine: req.query.cuisine,
        vegOnly: req.query.vegOnly === 'true' ? true : req.query.vegOnly === 'false' ? false : undefined,
        maxPriceRupees: req.query.maxPriceRupees !== undefined ? Number(req.query.maxPriceRupees) : undefined,
        minRating: req.query.minRating !== undefined ? Number(req.query.minRating) : undefined,
        maxEtaMinutes: req.query.maxEtaMinutes !== undefined ? Number(req.query.maxEtaMinutes) : undefined,
        minSpiceLevel: req.query.minSpiceLevel !== undefined ? Number(req.query.minSpiceLevel) : undefined,
        query: req.query.query,
        includeClosed: req.query.includeClosed === 'true',
        limit: req.query.limit !== undefined ? Number(req.query.limit) : 15,
      };
      const filters = parseOrThrow(SearchRestaurantsInputSchema, raw);
      res.json(await commerceService.searchRestaurants(req.auth.user.id, filters));
    })
  );

  router.get(
    '/restaurants/:id/menu',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const raw = {
        restaurantId: req.params.id,
        vegOnly: req.query.vegOnly === 'true' ? true : req.query.vegOnly === 'false' ? false : undefined,
        maxPriceRupees: req.query.maxPriceRupees !== undefined ? Number(req.query.maxPriceRupees) : undefined,
        minSpiceLevel: req.query.minSpiceLevel !== undefined ? Number(req.query.minSpiceLevel) : undefined,
        maxSpiceLevel: req.query.maxSpiceLevel !== undefined ? Number(req.query.maxSpiceLevel) : undefined,
        query: req.query.query,
      };
      const input = parseOrThrow(GetMenuInputSchema, raw);
      res.json(await commerceService.getMenu(req.auth.user.id, input.restaurantId, input));
    })
  );

  router.get(
    '/cart',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      res.json(await commerceService.viewCart(req.auth.user.id));
    })
  );

  router.get(
    '/carts/:id',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      res.json(await commerceService.getCartById(req.auth.user.id, req.params.id));
    })
  );

  router.post(
    '/cart/items',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(AddToCartInputSchema, req.body);
      res.status(201).json(await commerceService.addToCart(req.auth.user.id, input));
    })
  );

  router.patch(
    '/cart/items/:dishId',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(UpdateCartItemInputSchema, req.body);
      res.json(await commerceService.updateCartItem(req.auth.user.id, req.params.dishId, input));
    })
  );

  router.delete(
    '/cart',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      res.json(await commerceService.clearCart(req.auth.user.id));
    })
  );

  router.post(
    '/cart/preview',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(PreviewOrderInputSchema, req.body || {});
      res.json(await commerceService.previewOrder(req.auth.user.id, input));
    })
  );

  router.get(
    '/orders',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
      res.json({ orders: await commerceService.listOrders(req.auth.user.id, { limit }) });
    })
  );

  router.post(
    '/orders',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      const input = parseOrThrow(PlaceOrderInputSchema, req.body);
      res.status(201).json(await commerceService.placeOrder(req.auth.user.id, input));
    })
  );

  router.get(
    '/orders/:id',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      res.json(await commerceService.trackOrder(req.auth.user.id, req.params.id));
    })
  );

  router.post(
    '/orders/:id/cancel',
    authAny,
    limiter,
    asyncHandler(async (req, res) => {
      res.json(await commerceService.cancelOrder(req.auth.user.id, req.params.id));
    })
  );

  // G3: Live order tracking via Server-Sent Events (SSE)
  router.get('/orders/:id/events', authAny, async (req, res) => {
    let initial;
    try {
      initial = await commerceService.trackOrder(req.auth.user.id, req.params.id);
    } catch (err) {
      const status = err instanceof AppError ? err.httpStatus : 500;
      return res.status(status).json({
        error:
          err instanceof AppError
            ? err.toJSON()
            : { code: 'INTERNAL_ERROR', message: err.message, retryable: false },
      });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (res.flushHeaders) res.flushHeaders();

    let lastEventCount = initial.events.length;
    let lastStatus = initial.status;
    let polling = false;

    res.write(`event: order\ndata: ${JSON.stringify(initial)}\n\n`);

    if (initial.status === 'DELIVERED' || initial.status === 'CANCELLED') {
      res.write(`event: done\ndata: ${JSON.stringify({ status: initial.status })}\n\n`);
      return res.end();
    }

    const interval = setInterval(async () => {
      if (polling || res.writableEnded) return;
      polling = true;
      try {
        const order = await commerceService.trackOrder(req.auth.user.id, req.params.id);
        if (order.events.length !== lastEventCount || order.status !== lastStatus) {
          lastEventCount = order.events.length;
          lastStatus = order.status;
          res.write(`event: order\ndata: ${JSON.stringify(order)}\n\n`);
        }
        if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
          clearInterval(interval);
          res.write(`event: done\ndata: ${JSON.stringify({ status: order.status })}\n\n`);
          res.end();
        }
      } catch {
        clearInterval(interval);
        res.end();
      } finally {
        polling = false;
      }
    }, 2000);

    req.on('close', () => {
      clearInterval(interval);
    });
  });

  return router;
}
