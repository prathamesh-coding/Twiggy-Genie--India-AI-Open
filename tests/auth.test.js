import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { createAuthService, hashToken } from '../src/auth/service.js';
import { createConfirmService } from '../src/confirm/service.js';
import { createCommerceService } from '../src/commerce/service.js';

describe('Phase 2: Auth & User Isolation', () => {
  it('stores hashed scrypt passwords and SHA-256 token hashes only', async () => {
    const db = await openDatabase(':memory:');
    const auth = createAuthService(db);

    const { user, token } = await auth.signup({
      email: 'alice@example.com',
      password: 'strong-password-1',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanuts'],
      budget: 500,
    });

    const userRow = await db.get('SELECT password_hash FROM users WHERE id = ?', [user.id]);
    assert.ok(userRow.password_hash.startsWith('scrypt$'));
    assert.ok(!userRow.password_hash.includes('strong-password-1'));

    const tokenRow = await db.get('SELECT token_hash FROM auth_tokens WHERE user_id = ?', [user.id]);
    assert.equal(tokenRow.token_hash, hashToken(token));
    assert.notEqual(tokenRow.token_hash, token);

    const logged = await auth.login({ email: 'alice@example.com', password: 'strong-password-1' });
    assert.equal(logged.user.id, user.id);

    await assert.rejects(
      () => auth.login({ email: 'alice@example.com', password: 'wrong' }),
      (err) => err.httpStatus === 401
    );
    assert.equal(await auth.authenticateToken('wrong-token'), null);
    assert.equal((await auth.authenticateToken(token)).user.id, user.id);

    await auth.revokeToken(token);
    assert.equal(await auth.authenticateToken(token), null);
    await db.close();
  });

  it('prevents user A from reading or cancelling user B cart/order (returns 404)', async () => {
    const fixedClock = () => new Date('2026-06-01T12:00:00Z');
    const db = await openDatabase(':memory:');
    await seedDatabase(db, { writeCityCentres: false });
    const auth = createAuthService(db, { clock: fixedClock });
    const confirm = createConfirmService(db, { clock: fixedClock });
    const commerce = createCommerceService(db, confirm, { clock: fixedClock, useUtcClock: true });

    const a = await auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const b = await auth.createEvalUserAndToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 });

    const cartB = await commerce.addToCart(b.userId, { dishId: 'D0001', quantity: 1 });
    const previewB = await commerce.previewOrder(b.userId);
    const orderB = await commerce.placeOrder(b.userId, { confirmationId: previewB.confirmationId });

    await assert.rejects(() => commerce.getCartById(a.userId, cartB.cartId), (err) => err.httpStatus === 404);
    await assert.rejects(() => commerce.trackOrder(a.userId, orderB.orderId), (err) => err.httpStatus === 404);
    await assert.rejects(() => commerce.cancelOrder(a.userId, orderB.orderId), (err) => err.httpStatus === 404);
    await assert.rejects(
      () => commerce.previewOrder(a.userId, { cartId: cartB.cartId }),
      (err) => err.httpStatus === 404
    );

    await db.close();
  });
});
