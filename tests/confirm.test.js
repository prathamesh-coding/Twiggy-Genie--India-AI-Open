import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { createAuthService } from '../src/auth/service.js';
import { createConfirmService } from '../src/confirm/service.js';
import { createCommerceService } from '../src/commerce/service.js';

describe('Phase 5: Confirmation Tokens & Atomic Transactions', () => {
  async function setup() {
    let now = new Date('2026-06-01T12:00:00Z');
    const clock = () => now;
    const setNow = (iso) => {
      now = new Date(iso);
    };
    const db = await openDatabase(':memory:');
    await seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock });
    const confirm = createConfirmService(db, { clock, ttlSeconds: 300 });
    const commerce = createCommerceService(db, confirm, { clock, useUtcClock: true });
    const userA = await auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const userB = await auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    return { db, setNow, commerce, userA, userB };
  }

  it('rejects missing, expired, changed-cart, reused, and foreign-user tokens', async () => {
    const { db, setNow, commerce, userA, userB } = await setup();

    await commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    await assert.rejects(
      () => commerce.placeOrder(userA.userId, { confirmationId: '' }),
      (err) => err.code === 'CONFIRMATION_INVALID'
    );

    const previewA = await commerce.previewOrder(userA.userId);
    await commerce.addToCart(userB.userId, { dishId: 'D0001', quantity: 1 });
    await assert.rejects(
      () => commerce.placeOrder(userB.userId, { confirmationId: previewA.confirmationId }),
      (err) => err.code === 'CONFIRMATION_INVALID'
    );

    setNow('2026-06-01T12:05:01Z');
    await assert.rejects(
      () => commerce.placeOrder(userA.userId, { confirmationId: previewA.confirmationId }),
      (err) => err.code === 'EXPIRED'
    );

    setNow('2026-06-01T12:00:00Z');
    const previewA2 = await commerce.previewOrder(userA.userId);
    await commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    await assert.rejects(
      () => commerce.placeOrder(userA.userId, { confirmationId: previewA2.confirmationId }),
      (err) => err.code === 'CART_CHANGED'
    );

    const previewA3 = await commerce.previewOrder(userA.userId);
    const order = await commerce.placeOrder(userA.userId, { confirmationId: previewA3.confirmationId });
    assert.equal(order.status, 'PLACED');
    await assert.rejects(
      () => commerce.placeOrder(userA.userId, { confirmationId: previewA3.confirmationId }),
      (err) => err.code === 'ALREADY_USED'
    );

    await db.close();
  });

  it('requires secondConfirmation when order total exceeds Rs 2000', async () => {
    const { db, commerce, userA } = await setup();
    await commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 7 });
    const preview = await commerce.previewOrder(userA.userId);
    assert.equal(preview.requiresSecondConfirmation, true);
    assert.equal(preview.totalPaise, 240100);

    await assert.rejects(
      () => commerce.placeOrder(userA.userId, { confirmationId: preview.confirmationId, secondConfirmation: false }),
      (err) => err.code === 'SECOND_CONFIRMATION_REQUIRED'
    );

    const placed = await commerce.placeOrder(userA.userId, {
      confirmationId: preview.confirmationId,
      secondConfirmation: true,
    });
    assert.equal(placed.status, 'PLACED');
    assert.equal(placed.totalPaise, 240100);
    await db.close();
  });

  it('creates exactly one order when two concurrent place_order calls share one token', async () => {
    const { db, commerce, userA } = await setup();
    await commerce.addToCart(userA.userId, { dishId: 'D0001', quantity: 1 });
    const preview = await commerce.previewOrder(userA.userId);

    const outcomes = await Promise.allSettled([
      commerce.placeOrder(userA.userId, { confirmationId: preview.confirmationId }),
      commerce.placeOrder(userA.userId, { confirmationId: preview.confirmationId }),
    ]);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'ALREADY_USED');
    assert.equal((await commerce.listOrders(userA.userId)).length, 1);
    await db.close();
  });
});
