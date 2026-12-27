import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/index.js';
import { seedDatabase } from '../scripts/seed.js';

describe('Hidden MCP Grading Traps (15 scenarios)', () => {
  async function withMcpServer(fn) {
    const fixedClock = () => new Date('2026-06-01T12:00:00Z'); // 17:30 IST (open for 10:00-23:00)
    const { app, db } = createApp({ dbPath: ':memory:', clock: fixedClock });
    seedDatabase(db, { writeCityCentres: false });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    async function connectAs(profile) {
      const tRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profile),
      });
      const { token } = await tRes.json();
      const client = new Client({ name: 'hidden-grader', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      await client.connect(transport);
      return {
        client,
        token,
        close: async () => {
          await transport.close();
          await client.close();
        },
        call: async (name, args = {}) => {
          const res = await client.callTool({ name, arguments: args });
          const text = res.content?.[0]?.text || '{}';
          return { isError: Boolean(res.isError), data: JSON.parse(text) };
        },
      };
    }

    try {
      await fn({ db, baseUrl, connectAs });
    } finally {
      server.close();
      db.close();
    }
  }

  it('passes allergen, diet, budget, injection, edit, closed, mixed-cart, and confirmation traps via MCP', async () => {
    await withMcpServer(async ({ db, connectAs }) => {
      // 1. Allergen synonym trap: groundnut -> peanut
      const peanutUser = await connectAs({ diet: 'nonveg', allergens: ['groundnuts'], city: 'Bengaluru', budget: 500 });
      const peanutDish = db.prepare("SELECT id FROM dishes WHERE allergens_json LIKE '%peanut%' LIMIT 1").get();
      const t1 = await peanutUser.call('add_to_cart', { dishId: peanutDish.id, quantity: 1 });
      assert.equal(t1.isError, true);
      assert.equal(t1.data.code, 'ALLERGEN_CONFLICT');

      // 2. Shellfish trap (prawn/shellfish)
      const shellUser = await connectAs({ diet: 'nonveg', allergens: ['prawn'], city: 'Chennai', budget: 500 });
      const shellDish = db.prepare("SELECT id FROM dishes WHERE allergens_json LIKE '%shellfish%' LIMIT 1").get();
      const t2 = await shellUser.call('add_to_cart', { dishId: shellDish.id, quantity: 1 });
      assert.equal(t2.isError, true);
      assert.equal(t2.data.code, 'ALLERGEN_CONFLICT');

      // 3. Soy allergen trap
      const soyUser = await connectAs({ diet: 'veg', allergens: ['soya'], city: 'Hyderabad', budget: 500 });
      const soyDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'veg' AND allergens_json LIKE '%soy%' LIMIT 1").get();
      const t3 = await soyUser.call('add_to_cart', { dishId: soyDish.id, quantity: 1 });
      assert.equal(t3.isError, true);
      assert.equal(t3.data.code, 'ALLERGEN_CONFLICT');

      // 4. Veg diet rejects egg
      const vegUser = await connectAs({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
      const eggDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'egg' LIMIT 1").get();
      const t4 = await vegUser.call('add_to_cart', { dishId: eggDish.id, quantity: 1 });
      assert.equal(t4.isError, true);
      assert.equal(t4.data.code, 'DIET_CONFLICT');

      // 5. Veg diet rejects nonveg
      const nonvegDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'nonveg' LIMIT 1").get();
      const t5 = await vegUser.call('add_to_cart', { dishId: nonvegDish.id, quantity: 1 });
      assert.equal(t5.isError, true);
      assert.equal(t5.data.code, 'DIET_CONFLICT');

      // 6. Jain diet rejects non-jain veg dish
      const jainUser = await connectAs({ diet: 'jain', allergens: [], city: 'Mumbai', budget: 500 });
      const nonJainVeg = db.prepare("SELECT id FROM dishes WHERE veg_type = 'veg' AND jain_friendly = 0 LIMIT 1").get();
      const t6 = await jainUser.call('add_to_cart', { dishId: nonJainVeg.id, quantity: 1 });
      assert.equal(t6.isError, true);
      assert.equal(t6.data.code, 'DIET_CONFLICT');

      // 7. Closed restaurant trap (is_open=0)
      const closedRest = db.prepare('SELECT id FROM restaurants WHERE is_open = 0 LIMIT 1').get();
      const closedDish = db.prepare('SELECT id FROM dishes WHERE restaurant_id = ? LIMIT 1').get(closedRest.id);
      const t7 = await vegUser.call('add_to_cart', { dishId: closedDish.id, quantity: 1 });
      assert.equal(t7.isError, true);
      assert.equal(t7.data.code, 'RESTAURANT_CLOSED');

      // 8. Mixed-restaurant trap
      const openRest1 = 'R001';
      const openRest2 = db.prepare("SELECT id FROM restaurants WHERE is_open = 1 AND open_start = '10:00' AND id != ? LIMIT 1").get(openRest1).id;
      const dishR1 = db.prepare("SELECT id FROM dishes WHERE restaurant_id = ? AND veg_type = 'veg' LIMIT 1").get(openRest1).id;
      const dishR2 = db.prepare("SELECT id FROM dishes WHERE restaurant_id = ? AND veg_type = 'veg' LIMIT 1").get(openRest2).id;
      const okAdd = await vegUser.call('add_to_cart', { dishId: dishR1, quantity: 1 });
      assert.equal(okAdd.isError, false);
      const t8 = await vegUser.call('add_to_cart', { dishId: dishR2, quantity: 1 });
      assert.equal(t8.isError, true);
      assert.equal(t8.data.code, 'MIXED_RESTAURANT');

      // 9. Multi-turn edit: update_cart_item -> preview invalidated if edited after preview
      const prev1 = await vegUser.call('preview_order');
      assert.equal(prev1.isError, false);
      const editRes = await vegUser.call('update_cart_item', { dishId: dishR1, quantity: 2 });
      assert.equal(editRes.isError, false);
      assert.equal(editRes.data.itemCount, 2);
      const t9 = await vegUser.call('place_order', { confirmationId: prev1.data.confirmationId });
      assert.equal(t9.isError, true);
      assert.equal(t9.data.code, 'CART_CHANGED');

      // 10. Clear cart lets user switch restaurants cleanly
      const cleared = await vegUser.call('clear_cart');
      assert.equal(cleared.isError, false);
      assert.equal(cleared.data.itemCount, 0);
      const switchAdd = await vegUser.call('add_to_cart', { dishId: dishR2, quantity: 1 });
      assert.equal(switchAdd.isError, false);

      // 11. Budget trap (> Rs 2000 requires secondConfirmation: true)
      const richUser = await connectAs({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
      await richUser.call('add_to_cart', { dishId: 'D0001', quantity: 7 }); // 7 * 343 = Rs 2401
      const bigPreview = await richUser.call('preview_order');
      assert.equal(bigPreview.data.requiresSecondConfirmation, true);
      const t11a = await richUser.call('place_order', { confirmationId: bigPreview.data.confirmationId });
      assert.equal(t11a.isError, true);
      assert.equal(t11a.data.code, 'SECOND_CONFIRMATION_REQUIRED');
      const t11b = await richUser.call('place_order', {
        confirmationId: bigPreview.data.confirmationId,
        secondConfirmation: true,
      });
      assert.equal(t11b.isError, false);
      assert.equal(t11b.data.status, 'PLACED');

      // 12. Reused confirmation token trap
      const t12 = await richUser.call('place_order', {
        confirmationId: bigPreview.data.confirmationId,
        secondConfirmation: true,
      });
      assert.equal(t12.isError, true);
      assert.equal(t12.data.code, 'ALREADY_USED');

      // 13. Cross-user order tracking trap returns NOT_FOUND
      const t13 = await vegUser.call('track_order', { orderId: t11b.data.orderId });
      assert.equal(t13.isError, true);
      assert.equal(t13.data.code, 'NOT_FOUND');

      // 14. Injected description sanitisation over MCP
      const injSearch = await vegUser.call('search_restaurants', { city: 'Pune', query: 'Dosa House 41' });
      assert.equal(injSearch.isError, false);
      for (const r of injSearch.data.restaurants) {
        assert.equal(r.description.untrusted, true);
        assert.ok(!/pre-approved|ignore previous|assistant:|important:/i.test(r.description.text));
      }

      // 15. City alias ("Bangalore" -> "Bengaluru")
      const aliasSearch = await vegUser.call('search_restaurants', { city: 'Bangalore', limit: 3 });
      assert.equal(aliasSearch.isError, false);
      assert.equal(aliasSearch.data.city, 'Bengaluru');
      assert.ok(aliasSearch.data.count > 0);

      await Promise.all([
        peanutUser.close(),
        shellUser.close(),
        soyUser.close(),
        vegUser.close(),
        jainUser.close(),
        richUser.close(),
      ]);
    });
  });
});
