import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { createAuthService, hashToken } from '../src/auth/service.js';
import { createConfirmService } from '../src/confirm/service.js';
import { createCommerceService } from '../src/commerce/service.js';

describe('Phase 2: Auth & User Isolation', () => {
  it('stores hashed scrypt passwords and SHA-256 token hashes only', () => {
    const db = openDatabase(':memory:');
    const auth = createAuthService(db);

    const { user, token } = auth.signup({
      email: 'alice@example.com',
      password: 'strong-password-1',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanuts'],
      budget: 500,
    });

    const userRow = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    assert.ok(userRow.password_hash.startsWith('scrypt$'));
    assert.ok(!userRow.password_hash.includes('strong-password-1'));

    const tokenRow = db.prepare('SELECT token_hash FROM auth_tokens WHERE user_id = ?').get(user.id);
    assert.equal(tokenRow.token_hash, hashToken(token));
    assert.notEqual(tokenRow.token_hash, token);

    const logged = auth.login({ email: 'alice@example.com', password: 'strong-password-1' });
    assert.equal(logged.user.id, user.id);

    assert.throws(() => auth.login({ email: 'alice@example.com', password: 'wrong' }), (err) => err.httpStatus === 401);
    assert.equal(auth.authenticateToken('wrong-token'), null);
    assert.equal(auth.authenticateToken(token).user.id, user.id);

    auth.revokeToken(token);
    assert.equal(auth.authenticateToken(token), null);
    db.close();
  });

  it('prevents user A from reading or cancelling user B cart/order (returns 404)', () => {
    const fixedClock = () => new Date('2026-06-01T12:00:00Z');
    const db = openDatabase(':memory:');
    seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock: fixedClock });
    const confirm = createConfirmService(db, { clock: fixedClock });
    const commerce = createCommerceService(db, confirm, { clock: fixedClock, useUtcClock: true });

    const a = auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const b = auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });

    const cartB = commerce.addToCart(b.userId, { dishId: 'D0001', quantity: 1 });
    const previewB = commerce.previewOrder(b.userId);
    const orderB = commerce.placeOrder(b.userId, { confirmationId: previewB.confirmationId });

    assert.throws(() => commerce.getCartById(a.userId, cartB.cartId), (err) => err.httpStatus === 404);
    assert.throws(() => commerce.trackOrder(a.userId, orderB.orderId), (err) => err.httpStatus === 404);
    assert.throws(() => commerce.cancelOrder(a.userId, orderB.orderId), (err) => err.httpStatus === 404);
    assert.throws(
      () => commerce.previewOrder(a.userId, { cartId: cartB.cartId }),
      (err) => err.httpStatus === 404
    );

    db.close();
  });
});
