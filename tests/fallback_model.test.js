import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFallbackLanguageModel } from '../src/agent/service.js';

describe('LLM fallback model', () => {
  it('switches to the fallback when the primary generate call fails', async () => {
    let fallbackCalls = 0;
    const primary = {
      doGenerate: async () => {
        throw Object.assign(new Error('rate limited'), { statusCode: 429 });
      },
    };
    const fallback = {
      doGenerate: async (params) => {
        fallbackCalls += 1;
        return { text: 'fallback response', params };
      },
    };
    const model = createFallbackLanguageModel(primary, fallback);
    const params = { prompt: 'hello' };

    assert.deepEqual(await model.doGenerate(params), {
      text: 'fallback response',
      params,
    });
    assert.equal(fallbackCalls, 1);
  });

  it('switches to the fallback when the primary stream request fails', async () => {
    const fallback = {
      doStream: async () => ({ stream: 'fallback stream' }),
    };
    const model = createFallbackLanguageModel(
      { doStream: async () => { throw new Error('provider unavailable'); } },
      fallback
    );

    assert.deepEqual(await model.doStream({}), { stream: 'fallback stream' });
  });

  it('does not fallback after the request is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = new Error('aborted');
    let fallbackCalls = 0;
    const model = createFallbackLanguageModel(
      { doGenerate: async () => { throw error; } },
      { doGenerate: async () => { fallbackCalls += 1; } }
    );

    await assert.rejects(model.doGenerate({ abortSignal: controller.signal }), error);
    assert.equal(fallbackCalls, 0);
  });
});
