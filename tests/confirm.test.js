import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { createAuthService } from '../src/auth/service.js';
import { createConfirmService } from '../src/confirm/service.js';
import { createCommerceService } from '../src/commerce/service.js';

describe('Phase 5: Confirmation Tokens & Atomic Transactions', () => {
  function setup() {
    let now = new Date('2026-06-01T12:00:00Z');
    const clock = () => now;
    const setNow = (iso) => {
      now = new Date(iso);
    };
    const db = openDatabase(':memory:');
    seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock });
    const confirm = createConfirmService(db, { clock, ttlSeconds: 300 });
    const commerce = createCommerceService(db, confirm, { clock, useUtcClock: true });
    const userA = auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const userB = auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    return { db, setNow, commerce, userA, userB };
  }

  it('rejects missing, expired, changed-cart, reused, and foreign-user tokens', () => {
    const { db, setNow, commerce, userA, userB } = setup();

    // Missing token
    commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    assert.throws(
      () => commerce.placeOrder(userA.userId, { confirmationId: '' }),
      (err) => err.code === 'CONFIRMATION_INVALID'
    );

    // Foreign user token
    const previewA = commerce.previewOrder(userA.userId);
    commerce.addToCart(userB.userId, { dishId: 'D0001', quantity: 1 });
    assert.throws(
      () => commerce.placeOrder(userB.userId, { confirmationId: previewA.confirmationId }),
      (err) => err.code === 'CONFIRMATION_INVALID'
    );

    // Expired token (>300s)
    setNow('2026-06-01T12:05:01Z');
    assert.throws(
      () => commerce.placeOrder(userA.userId, { confirmationId: previewA.confirmationId }),
      (err) => err.code === 'EXPIRED'
    );

    // Changed cart after preview
    setNow('2026-06-01T12:00:00Z');
    const previewA2 = commerce.previewOrder(userA.userId);
    commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    assert.throws(
      () => commerce.placeOrder(userA.userId, { confirmationId: previewA2.confirmationId }),
      (err) => err.code === 'CART_CHANGED'
    );

    // Reused token
    const previewA3 = commerce.previewOrder(userA.userId);
    const order = commerce.placeOrder(userA.userId, { confirmationId: previewA3.confirmationId });
    assert.equal(order.status, 'PLACED');
    assert.throws(
      () => commerce.placeOrder(userA.userId, { confirmationId: previewA3.confirmationId }),
      (err) => err.code === 'ALREADY_USED'
    );

    db.close();
  });

  it('requires secondConfirmation when order total exceeds Rs 2000', () => {
    const { db, commerce, userA } = setup();
    // D0001 is Rs 343; 7x = Rs 2401 > Rs 2000
    commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 7 });
    const preview = commerce.previewOrder(userA.userId);
    assert.equal(preview.requiresSecondConfirmation, true);
    assert.equal(preview.totalPaise, 240100);

    assert.throws(
      () => commerce.placeOrder(userA.userId, { confirmationId: preview.confirmationId, secondConfirmation: false }),
      (err) => err.code === 'SECOND_CONFIRMATION_REQUIRED'
    );

    const placed = commerce.placeOrder(userA.userId, {
      confirmationId: preview.confirmationId,
      secondConfirmation: true,
    });
    assert.equal(placed.status, 'PLACED');
    assert.equal(placed.totalPaise, 240100);
    db.close();
  });

  it('creates exactly one order when two concurrent place_order calls share one token', async () => {
    const { db, commerce, userA } = setup();
    commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    const preview = commerce.previewOrder(userA.userId);

    const attempt = () =>
      Promise.resolve().then(() =>
        commerce.placeOrder(userA.userId, { confirmationId: preview.confirmationId })
      );

    const outcomes = await Promise.allSettled([attempt(), attempt()]);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'ALREADY_USED');
    assert.equal(commerce.listOrders(userA.userId).length, 1);
    db.close();
  });
});
