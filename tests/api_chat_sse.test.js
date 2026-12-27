import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { ApiClient } from '../src/api/client.js';
import { ENDPOINTS } from '../src/api/endpoints.js';

describe('Phase 7 & 10: Streaming Chat, SSE Order Events, Preference Memory & ApiClient', () => {
  it('streams order lifecycle events via SSE and builds preference memory summary', async () => {
    const fixedClock = () => new Date('2026-06-01T12:00:00Z');
    const { app, db, commerceService } = createApp({ dbPath: ':memory:', clock: fixedClock });
    seedDatabase(db, { writeCityCentres: false });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const api = new ApiClient({ baseUrl, timeoutMs: 8000 });

    try {
      const signup = await api.post(ENDPOINTS.AUTH.SIGNUP(), {
        email: 'sse@example.com',
        password: 'password123',
        city: 'Bengaluru',
        diet: 'nonveg',
        allergens: [],
        budget: 1000,
      });
      assert.equal(signup.status, 201);
      const token = signup.data.token;
      const headers = { Authorization: `Bearer ${token}` };

      const add = await api.post(ENDPOINTS.CART.ADD(), { dishId: 'D0001', quantity: 2 }, { headers });
      assert.equal(add.status, 201);
      const preview = await api.post(ENDPOINTS.CART.PREVIEW(), {}, { headers });
      assert.equal(preview.status, 200);
      const placed = await api.post(
        ENDPOINTS.ORDERS.PLACE(),
        { confirmationId: preview.data.confirmationId },
        { headers }
      );
      assert.equal(placed.status, 201);

      // Preference memory reflects placed order (G2)
      const me = await api.get(ENDPOINTS.AUTH.ME(), { headers });
      assert.equal(me.status, 200);
      assert.equal(me.data.preferences.orderCount, 1);

      // Cancel order so SSE emits initial snapshot + done event cleanly
      await api.post(ENDPOINTS.ORDERS.CANCEL(placed.data.orderId), {}, { headers });

      const sseRes = await fetch(`${baseUrl}${ENDPOINTS.ORDERS.EVENTS(placed.data.orderId)}`, {
        headers,
      });
      assert.equal(sseRes.status, 200);
      assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));
      const sseText = await sseRes.text();
      assert.ok(sseText.includes('event: order'));
      assert.ok(sseText.includes('CANCELLED'));
      assert.ok(sseText.includes('event: done'));

      // Ensure commerceService still isolated
      assert.equal(commerceService.listOrders(signup.data.user.id).length, 1);
    } finally {
      server.close();
      db.close();
    }
  });
});
