import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTpmLimiter,
  estimatePromptTokens,
  parseRetryAfterMs,
} from '../src/agent/tpmLimiter.js';
import { getToolStatusLabel } from '../src/agent/mcpTools.js';

describe('TPM Rate Limiter & Working Status Labels', () => {
  it('allows bursts within TPM budget and paces requests exceeding the 60s window', async () => {
    let clockMs = 1_000_000;
    const waits = [];
    const limiter = createTpmLimiter({
      tpmLimit: 5000,
      windowMs: 60_000,
      now: () => clockMs,
      sleep: async (ms) => {
        waits.push(ms);
        clockMs += ms;
      },
    });

    const e1 = await limiter.acquire(3000);
    assert.equal(waits.length, 0);
    limiter.reconcile(e1, 2500);
    assert.equal(limiter.getStats().usedTokens, 2500);

    const e2 = await limiter.acquire(2000);
    assert.equal(waits.length, 0);
    limiter.reconcile(e2, 2000);
    assert.equal(limiter.getStats().usedTokens, 4500);

    // Requesting 1500 more exceeds 5000 -> must wait until e1 (2500) rolls out of the 60s window
    const onWaitCalls = [];
    await limiter.acquire(1500, { onWait: (info) => onWaitCalls.push(info) });
    assert.equal(waits.length, 1);
    assert.equal(onWaitCalls.length, 1);
    assert.ok(waits[0] >= 60_000);
  });

  it('parses retry-after hints and estimates prompt tokens cleanly', () => {
    assert.equal(parseRetryAfterMs('Please try again in 3.5s.'), 4100);
    assert.equal(parseRetryAfterMs('Please try again in 255ms.'), 855);
    const est = estimatePromptTokens({ prompt: [{ role: 'user', content: 'hi' }] });
    assert.ok(est >= 200);
  });

  it('honors external 429 cooldown windows via markRateLimited', async () => {
    let clockMs = 2_000_000;
    const waits = [];
    const limiter = createTpmLimiter({
      tpmLimit: 8000,
      now: () => clockMs,
      sleep: async (ms) => {
        waits.push(ms);
        clockMs += ms;
      },
    });
    limiter.markRateLimited(2500);
    await limiter.acquire(500);
    assert.equal(waits.length, 1);
    assert.equal(waits[0], 2500);
  });

  it('returns clear emoji-free status labels for MCP tools', () => {
    assert.equal(getToolStatusLabel('search_restaurants'), 'Searching restaurants...');
    assert.equal(getToolStatusLabel('preview_order'), 'Preparing order preview...');
    assert.equal(getToolStatusLabel('place_order'), 'Placing your order...');
  });
});
