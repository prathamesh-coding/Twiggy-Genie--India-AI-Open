import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { jsonSchema, tool } from 'ai';

const CART_SYNC_TOOLS = new Set([
  'add_to_cart',
  'update_cart_item',
  'clear_cart',
  'place_order',
  'view_cart',
  'preview_order',
]);

export function summariseArgs(args) {
  if (!args || typeof args !== 'object') return '{}';
  const entries = Object.entries(args).map(([k, v]) => {
    const val = typeof v === 'string' && v.length > 40 ? `${v.slice(0, 37)}...` : v;
    return `${k}=${JSON.stringify(val)}`;
  });
  return entries.join(', ').slice(0, 120);
}

/**
 * Compact verbose MCP outputs before feeding them back to the LLM to stay well
 * within free-tier TPM limits (e.g. Groq 8,000 TPM) without altering the typed
 * MCP protocol response seen by external clients.
 */
export function compactToolResultForLlm(toolName, data) {
  if (!data || typeof data !== 'object') return data;

  if (toolName === 'search_restaurants' && Array.isArray(data.restaurants)) {
    return {
      city: data.city,
      count: data.count,
      restaurants: data.restaurants.slice(0, 6).map((r) => ({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        eta: r.estimatedEtaMinutes,
        open: r.isOpen,
        safeDishes: r.safeDishCount,
        desc: {
          untrusted: true,
          text: String(r.description?.text || '').slice(0, 120),
        },
      })),
    };
  }

  if (toolName === 'get_menu' && Array.isArray(data.dishes)) {
    const safe = data.dishes.filter((d) => d.flags?.available !== false);
    const unsafe = data.dishes.filter((d) => d.flags?.available === false);
    const picked = [...safe.slice(0, 10), ...unsafe.slice(0, 2)];
    return {
      restaurant: data.restaurant
        ? { id: data.restaurant.id, name: data.restaurant.name, isOpen: data.restaurant.isOpen }
        : null,
      totalDishes: data.dishes.length,
      safeCount: safe.length,
      dishes: picked.map((d) => {
        const row = {
          id: d.id,
          name: d.name,
          veg: d.vegType,
          jain: d.jainFriendly,
          spice: d.spiceLevel,
          price: d.priceRupees,
          prep: d.prepMinutes,
          ok: d.flags?.available !== false,
        };
        if (d.flags?.allergenConflict) {
          row.blocked = `allergen:${(d.flags.conflictingAllergens || []).join(',')}`;
        } else if (d.flags?.dietConflict) {
          row.blocked = `diet:${d.flags.dietReason || 'conflict'}`;
        }
        return row;
      }),
    };
  }

  if ((toolName === 'add_to_cart' || toolName === 'update_cart_item' || toolName === 'view_cart' || toolName === 'clear_cart') && Array.isArray(data.items)) {
    return {
      cartId: data.cartId,
      rest: data.restaurantName || data.restaurantId,
      items: data.items.map((i) => ({
        dishId: i.dishId,
        name: i.name,
        qty: i.quantity,
        total: i.lineTotalRupees,
      })),
      subtotal: data.subtotalRupees,
      eta: data.estimatedEtaMinutes,
    };
  }

  return data;
}

export async function connectMcpClient({ mcpUrl, bearerToken }) {
  const client = new Client({ name: 'twiggy-genie-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });
  await client.connect(transport);
  return { client, transport };
}

const TOOL_LABELS = Object.freeze({
  search_restaurants: 'Searching restaurants...',
  get_menu: 'Checking menu...',
  add_to_cart: 'Adding item to cart...',
  update_cart_item: 'Updating cart...',
  clear_cart: 'Clearing cart...',
  view_cart: 'Checking your cart...',
  preview_order: 'Preparing order preview...',
  place_order: 'Placing your order...',
  track_order: 'Checking order status...',
  cancel_order: 'Cancelling order...',
});

export function getToolStatusLabel(name) {
  return TOOL_LABELS[name] || `Working (${name})...`;
}

export function buildAiToolsFromMcp({
  mcpClient,
  mcpToolsList,
  onToolStart,
  onToolTrace,
  onCartSnapshot,
  toolCallCounter,
  maxToolCalls = 12,
}) {
  const tools = {};

  for (const mcpTool of mcpToolsList.tools) {
    const schema =
      mcpTool.inputSchema && mcpTool.inputSchema.type === 'object'
        ? mcpTool.inputSchema
        : { type: 'object', properties: {} };

    tools[mcpTool.name] = tool({
      description: mcpTool.description || mcpTool.title || mcpTool.name,
      parameters: jsonSchema(schema),
      execute: async (args) => {
        if (toolCallCounter.count >= maxToolCalls) {
          const capError = {
            code: 'TURN_CAP_REACHED',
            message: `Reached maximum of ${maxToolCalls} tool calls for this turn. Stop calling tools and summarise progress.`,
            retryable: false,
          };
          onToolTrace?.({
            name: mcpTool.name,
            argsSummary: summariseArgs(args),
            status: 'skipped',
            durationMs: 0,
            error: capError.code,
          });
          return { isError: true, error: capError };
        }

        toolCallCounter.count += 1;
        const callId = `tc_${toolCallCounter.count}_${mcpTool.name}`;
        const argsSummary = summariseArgs(args);
        onToolStart?.({
          id: callId,
          name: mcpTool.name,
          argsSummary,
          label: getToolStatusLabel(mcpTool.name),
          status: 'running',
        });
        const start = Date.now();
        try {
          const result = await mcpClient.callTool({
            name: mcpTool.name,
            arguments: args || {},
          });
          const durationMs = Date.now() - start;
          const textContent = (result.content || [])
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('\n');

          let parsed = null;
          try {
            parsed = textContent ? JSON.parse(textContent) : null;
          } catch {
            parsed = textContent;
          }

          const isError = Boolean(result.isError);
          onToolTrace?.({
            id: callId,
            name: mcpTool.name,
            argsSummary,
            status: isError ? 'error' : 'ok',
            durationMs,
            ...(isError && parsed?.code ? { error: parsed.code } : {}),
          });

          const fullData = result.structuredContent || parsed;
          if (!isError && CART_SYNC_TOOLS.has(mcpTool.name)) {
            if (
              mcpTool.name === 'add_to_cart' ||
              mcpTool.name === 'update_cart_item' ||
              mcpTool.name === 'clear_cart' ||
              mcpTool.name === 'view_cart'
            ) {
              onCartSnapshot?.(fullData);
            } else if (mcpTool.name === 'place_order') {
              try {
                const cartRes = await mcpClient.callTool({ name: 'view_cart', arguments: {} });
                const cartText = (cartRes.content || []).find((c) => c.type === 'text')?.text;
                onCartSnapshot?.(
                  cartRes.structuredContent || (cartText ? JSON.parse(cartText) : null)
                );
              } catch {
                // Non-fatal UI sync
              }
            }
          }

          return isError
            ? { isError: true, error: parsed }
            : compactToolResultForLlm(mcpTool.name, fullData);
        } catch (err) {
          const durationMs = Date.now() - start;
          onToolTrace?.({
            id: callId,
            name: mcpTool.name,
            argsSummary,
            status: 'error',
            durationMs,
            error: err.message,
          });
          return {
            isError: true,
            error: { code: 'MCP_CALL_ERROR', message: err.message, retryable: true },
          };
        }
      },
    });
  }

  return tools;
}
