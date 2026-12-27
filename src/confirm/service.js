import crypto from 'node:crypto';
import { AppError } from '../shared/errors.js';
import { ERROR_CODES } from '../shared/enums.js';
import { defaultClock } from '../shared/time.js';
import { checkBudget } from '../guardrails/budget.js';
import { getConfig } from '../utils/env.js';

export function computeCartHash(items, totalPaise) {
  const canonicalItems = [...items]
    .map((item) => ({
      dishId: item.dishId ?? item.dish_id,
      quantity: Number(item.quantity),
    }))
    .sort((a, b) => a.dishId.localeCompare(b.dishId));

  const payload = JSON.stringify({
    items: canonicalItems,
    totalPaise: Number(totalPaise),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function createConfirmService(
  db,
  {
    clock = defaultClock,
    ttlSeconds,
    secondConfirmationThresholdPaise,
  } = {}
) {
  const cfg = getConfig();
  const confirmTtlSec = ttlSeconds ?? cfg.confirmationTtlSeconds;
  const thresholdPaise = secondConfirmationThresholdPaise ?? cfg.secondConfirmationThresholdPaise;

  const insertTokenStmt = db.prepare(`
    INSERT INTO confirmation_tokens
      (id, user_id, cart_id, cart_hash, total_paise, eta_minutes, requires_second_confirmation, expires_at, consumed_at, order_id)
    VALUES
      (@id, @user_id, @cart_id, @cart_hash, @total_paise, @eta_minutes, @requires_second_confirmation, @expires_at, NULL, NULL)
  `);

  function createConfirmation({ userId, cartId, items, totalPaise, etaMinutes }) {
    const now = clock();
    const cartHash = computeCartHash(items, totalPaise);
    const budgetCheck = checkBudget(totalPaise, thresholdPaise);
    const id = `cnf_${crypto.randomUUID()}`;
    const expiresAt = new Date(now.getTime() + confirmTtlSec * 1000).toISOString();

    insertTokenStmt.run({
      id,
      user_id: userId,
      cart_id: cartId,
      cart_hash: cartHash,
      total_paise: Number(totalPaise),
      eta_minutes: Number(etaMinutes || 0),
      requires_second_confirmation: budgetCheck.requiresSecondConfirmation ? 1 : 0,
      expires_at: expiresAt,
    });

    return {
      confirmationId: id,
      cartId,
      cartHash,
      totalPaise: Number(totalPaise),
      etaMinutes: Number(etaMinutes || 0),
      expiresAt,
      requiresSecondConfirmation: budgetCheck.requiresSecondConfirmation,
      secondConfirmationThresholdPaise: thresholdPaise,
    };
  }

  /**
   * Must be called inside a BEGIN IMMEDIATE transaction.
   */
  function validateTokenInTx({
    confirmationId,
    userId,
    currentCart,
    currentItems,
    currentTotalPaise,
    secondConfirmation = false,
  }) {
    if (!confirmationId) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_INVALID,
        'Confirmation id is required. Call preview_order first.'
      );
    }

    const token = db
      .prepare('SELECT * FROM confirmation_tokens WHERE id = ? AND user_id = ?')
      .get(confirmationId, userId);

    if (!token) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_INVALID,
        'Invalid confirmation id. Call preview_order to generate a fresh confirmation.'
      );
    }

    if (token.consumed_at) {
      throw new AppError(
        ERROR_CODES.ALREADY_USED,
        'Confirmation id has already been used.',
        { httpStatus: 409 }
      );
    }

    const now = clock();
    if (new Date(token.expires_at).getTime() <= now.getTime()) {
      throw new AppError(
        ERROR_CODES.EXPIRED,
        'Confirmation id has expired. Call preview_order again.',
        { httpStatus: 409 }
      );
    }

    if (!currentCart || currentCart.id !== token.cart_id || currentItems.length === 0) {
      throw new AppError(
        ERROR_CODES.CART_CHANGED,
        'Cart changed since preview. Call preview_order again.',
        { httpStatus: 409 }
      );
    }

    const currentHash = computeCartHash(currentItems, currentTotalPaise);
    if (currentHash !== token.cart_hash || Number(currentTotalPaise) !== Number(token.total_paise)) {
      throw new AppError(
        ERROR_CODES.CART_CHANGED,
        'Cart items or total changed since preview. Call preview_order again.',
        { httpStatus: 409 }
      );
    }

    if (Boolean(token.requires_second_confirmation) && !secondConfirmation) {
      throw new AppError(
        ERROR_CODES.SECOND_CONFIRMATION_REQUIRED,
        `Order total exceeds ₹${(thresholdPaise / 100).toFixed(0)}. Explicit second confirmation is required (pass secondConfirmation: true after user agrees again).`,
        { httpStatus: 409 }
      );
    }

    return token;
  }

  function consumeTokenInTx(confirmationId, userId, orderId) {
    const nowIso = clock().toISOString();
    const res = db
      .prepare(
        `UPDATE confirmation_tokens
         SET consumed_at = ?, order_id = ?
         WHERE id = ? AND user_id = ? AND consumed_at IS NULL`
      )
      .run(nowIso, orderId, confirmationId, userId);

    if (res.changes !== 1) {
      throw new AppError(
        ERROR_CODES.ALREADY_USED,
        'Confirmation id has already been used.',
        { httpStatus: 409 }
      );
    }
  }

  return {
    createConfirmation,
    validateTokenInTx,
    consumeTokenInTx,
    thresholdPaise,
    ttlSeconds: confirmTtlSec,
  };
}
