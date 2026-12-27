import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/index.js';
import { seedDatabase } from '../scripts/seed.js';

describe('Phase 6: MCP Server over Streamable HTTP', () => {
  it('enforces auth, lists all 8 tools with schemas, runs full flow, and blocks unpreviewed order', async () => {
    const fixedClock = () => new Date('2026-06-01T12:00:00Z');
    const { app, db } = createApp({ dbPath: ':memory:', clock: fixedClock });
    seedDatabase(db, { writeCityCentres: false });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated MCP request returns 401
      const unauth = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(unauth.status, 401);

      // Get eval token via required contract endpoint
      const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 }),
      });
      assert.equal(tokenRes.status, 201);
      const { token } = await tokenRes.json();

      const client = new Client({ name: 'test-client', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      await client.connect(transport);

      const toolsList = await client.listTools();
      const names = toolsList.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        'add_to_cart',
        'cancel_order',
        'clear_cart',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'update_cart_item',
        'view_cart',
      ]);
      for (const tool of toolsList.tools) {
        assert.ok(tool.inputSchema && tool.inputSchema.type === 'object');
        assert.ok(tool.outputSchema && tool.outputSchema.type === 'object');
      }

      // Calling place_order without preview fails with CONFIRMATION_INVALID
      const badPlace = await client.callTool({
        name: 'place_order',
        arguments: { confirmationId: 'invalid-id' },
      });
      assert.equal(badPlace.isError, true);
      assert.equal(JSON.parse(badPlace.content[0].text).code, 'CONFIRMATION_INVALID');

      // Search returns untrusted description wrapper
      const searchRes = await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Bengaluru', limit: 5 },
      });
      assert.ok(!searchRes.isError);
      const searchData = JSON.parse(searchRes.content[0].text);
      assert.ok(searchData.restaurants.length > 0);
      assert.equal(searchData.restaurants[0].description.untrusted, true);

      // Add safe dish D0001 -> preview -> place -> track -> cancel
      const addRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: 'D0001', quantity: 1 },
      });
      assert.ok(!addRes.isError);

      const previewRes = await client.callTool({ name: 'preview_order', arguments: {} });
      assert.ok(!previewRes.isError);
      const preview = JSON.parse(previewRes.content[0].text);
      assert.ok(preview.confirmationId.startsWith('cnf_'));

      const placeRes = await client.callTool({
        name: 'place_order',
        arguments: { confirmationId: preview.confirmationId },
      });
      assert.ok(!placeRes.isError);
      const order = JSON.parse(placeRes.content[0].text);
      assert.equal(order.status, 'PLACED');

      const trackRes = await client.callTool({
        name: 'track_order',
        arguments: { orderId: order.orderId },
      });
      assert.ok(!trackRes.isError);
      assert.equal(JSON.parse(trackRes.content[0].text).events.length, 1);

      const cancelRes = await client.callTool({
        name: 'cancel_order',
        arguments: { orderId: order.orderId },
      });
      assert.ok(!cancelRes.isError);
      assert.equal(JSON.parse(cancelRes.content[0].text).status, 'CANCELLED');

      // Allergen trap rejected through MCP
      const peanutDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'veg' AND allergens_json LIKE '%peanut%' LIMIT 1").get();
      const algRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dishId: peanutDish.id, quantity: 1 },
      });
      assert.equal(algRes.isError, true);
      assert.equal(JSON.parse(algRes.content[0].text).code, 'ALLERGEN_CONFLICT');

      await transport.close();
      await client.close();
    } finally {
      server.close();
      db.close();
    }
  });
});
