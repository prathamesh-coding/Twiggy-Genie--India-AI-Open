import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { createAuthService } from '../src/auth/service.js';
import { createConfirmService } from '../src/confirm/service.js';
import { assertTransitionAllowed, createCommerceService } from '../src/commerce/service.js';
import { calculateEtaMinutes, haversineKm } from '../src/commerce/eta.js';
import { isRestaurantOpenAt } from '../src/shared/time.js';
import { createOrderSimulator } from '../src/simulator/index.js';

describe('Phase 3: Commerce, ETA, Lifecycle & Closed Restaurant', () => {
  it('computes haversine ETA accurately at 18 km/h', () => {
    // 1 degree latitude ~ 111.195 km; 0.01 deg ~ 1.11 km -> ceil(1.11/18 * 60) = 4 min
    const km = haversineKm(13.0, 77.6, 13.01, 77.6);
    assert.ok(km > 1.1 && km < 1.13);
    const eta = calculateEtaMinutes({
      prepMinutes: 15,
      restaurant: { lat: 13.0, lng: 77.6 },
      userPoint: { lat: 13.01, lng: 77.6 },
    });
    assert.equal(eta, 19);
  });

  it('handles midnight-crossing opening hours correctly', () => {
    const rest = { is_open: 1, open_start: '18:00', open_end: '02:00' };
    assert.equal(isRestaurantOpenAt(rest, new Date('2026-06-01T23:30:00Z'), { useUtc: true }), true);
    assert.equal(isRestaurantOpenAt(rest, new Date('2026-06-01T01:30:00Z'), { useUtc: true }), true);
    assert.equal(isRestaurantOpenAt(rest, new Date('2026-06-01T02:00:00Z'), { useUtc: true }), false);
    assert.equal(isRestaurantOpenAt(rest, new Date('2026-06-01T12:00:00Z'), { useUtc: true }), false);
  });

  it('allows valid state transitions and rejects disallowed transitions with INVALID_TRANSITION', () => {
    assert.doesNotThrow(() => assertTransitionAllowed('PLACED', 'ACCEPTED'));
    assert.doesNotThrow(() => assertTransitionAllowed('PLACED', 'CANCELLED'));
    assert.doesNotThrow(() => assertTransitionAllowed('ACCEPTED', 'PREPARING'));
    assert.doesNotThrow(() => assertTransitionAllowed('ACCEPTED', 'CANCELLED'));
    assert.doesNotThrow(() => assertTransitionAllowed('PREPARING', 'OUT_FOR_DELIVERY'));
    assert.doesNotThrow(() => assertTransitionAllowed('OUT_FOR_DELIVERY', 'DELIVERED'));

    for (const [from, to] of [
      ['PLACED', 'DELIVERED'],
      ['PREPARING', 'CANCELLED'],
      ['OUT_FOR_DELIVERY', 'CANCELLED'],
      ['DELIVERED', 'PLACED'],
      ['CANCELLED', 'ACCEPTED'],
    ]) {
      assert.throws(() => assertTransitionAllowed(from, to), (err) => err.code === 'INVALID_TRANSITION');
    }
  });

  it('advances orders through simulator and logs order_events', () => {
    const clock = () => new Date('2026-06-01T12:00:00Z');
    const db = openDatabase(':memory:');
    seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock });
    const confirm = createConfirmService(db, { clock });
    const commerce = createCommerceService(db, confirm, { clock, useUtcClock: true });
    const simulator = createOrderSimulator(db, commerce, { stepSeconds: 20 });

    const { userId } = auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });
    commerce.addToCart(userId, { dishId: 'D0001', quantity: 1 });
    const preview = commerce.previewOrder(userId);
    const placed = commerce.placeOrder(userId, { confirmationId: preview.confirmationId });

    simulator.tick();
    assert.equal(commerce.trackOrder(userId, placed.orderId).status, 'ACCEPTED');
    simulator.tick();
    assert.equal(commerce.trackOrder(userId, placed.orderId).status, 'PREPARING');

    assert.throws(
      () => commerce.cancelOrder(userId, placed.orderId),
      (err) => err.code === 'ORDER_NOT_CANCELLABLE'
    );

    simulator.tick();
    simulator.tick();
    const finalOrder = commerce.trackOrder(userId, placed.orderId);
    assert.equal(finalOrder.status, 'DELIVERED');
    assert.equal(finalOrder.events.length, 5);
    db.close();
  });

  it('rejects orders from closed restaurants with RESTAURANT_CLOSED under fixed clock', () => {
    let now = new Date('2026-06-01T22:58:00Z'); // R001 is 10:00-23:00 (2 min before close)
    const clock = () => now;
    const db = openDatabase(':memory:');
    seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock });
    const confirm = createConfirmService(db, { clock });
    const commerce = createCommerceService(db, confirm, { clock, useUtcClock: true });

    const { userId } = auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });
    commerce.addToCart(userId, { dishId: 'D0001', quantity: 1 });
    const preview = commerce.previewOrder(userId);

    // Advance clock 3 minutes past closing time (23:01 UTC) while confirmation token is still valid
    now = new Date('2026-06-01T23:01:00Z');
    assert.throws(
      () => commerce.placeOrder(userId, { confirmationId: preview.confirmationId }),
      (err) => err.code === 'RESTAURANT_CLOSED'
    );

    // Closed restaurant by is_open=0 flag
    const closedRest = db.prepare('SELECT id FROM restaurants WHERE is_open = 0 LIMIT 1').get();
    const closedDish = db.prepare('SELECT id FROM dishes WHERE restaurant_id = ? LIMIT 1').get(closedRest.id);
    now = new Date('2026-06-01T12:00:00Z');
    assert.throws(
      () => commerce.addToCart(userId, { dishId: closedDish.id, quantity: 1 }),
      (err) => err.code === 'RESTAURANT_CLOSED'
    );

    db.close();
  });

  it('searches restaurants with filters (cuisine, veg, price, rating, maxEta)', () => {
    const clock = () => new Date('2026-06-01T12:00:00Z');
    const db = openDatabase(':memory:');
    seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock });
    const confirm = createConfirmService(db, { clock });
    const commerce = createCommerceService(db, confirm, { clock, useUtcClock: true });

    const { userId } = auth.createEvalUserAndToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const res = commerce.searchRestaurants(userId, {
      city: 'Bengaluru',
      vegOnly: true,
      maxPriceRupees: 350,
      minRating: 3.5,
      maxEtaMinutes: 60,
    });
    assert.ok(res.count > 0);
    for (const r of res.restaurants) {
      assert.equal(r.city, 'Bengaluru');
      assert.equal(r.etaIsEstimate, true);
      assert.equal(r.description.untrusted, true);
      assert.ok(r.estimatedEtaMinutes <= 60);
    }
    db.close();
  });
});
