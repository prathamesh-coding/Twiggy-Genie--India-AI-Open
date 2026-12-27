import { wrapLanguageModel } from 'ai';
import { logger } from '../utils/logger.js';

const WINDOW_MS = 60_000;
const MIN_WAIT_MS = 100;

export function estimatePromptTokens(params) {
  let chars = 0;
  try {
    if (params?.prompt) {
      chars += JSON.stringify(params.prompt).length;
    }
    if (params?.mode?.tools) {
      chars += JSON.stringify(params.mode.tools).length;
    }
  } catch {
    chars = 4000;
  }
  const estimatedInput = Math.ceil(chars / 3.8);
  const outputReserve = Math.min(400, Number(params?.maxTokens || 350));
  return Math.max(200, estimatedInput + outputReserve);
}

export function parseRetryAfterMs(message) {
  const match = String(message || '').match(/try again in\s+([\d.]+)\s*(ms|s)/i);
  if (!match) return 4000;
  const val = Number(match[1]);
  const ms = match[2].toLowerCase() === 'ms' ? val : val * 1000;
  return Math.max(500, Math.ceil(ms) + 600);
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(signal.reason || new Error('Aborted'));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createTpmLimiter({
  tpmLimit = 7500,
  windowMs = WINDOW_MS,
  now = () => Date.now(),
  sleep = defaultSleep,
} = {}) {
  const entries = []; // { ts, tokens }
  let cooldownUntil = 0;
  let queue = Promise.resolve();

  function prune(t) {
    const cutoff = t - windowMs;
    while (entries.length > 0 && entries[0].ts <= cutoff) {
      entries.shift();
    }
  }

  function usedTokens(t) {
    prune(t);
    let sum = 0;
    for (const e of entries) sum += e.tokens;
    return sum;
  }

  function computeWaitMs(requested, t) {
    if (cooldownUntil > t) {
      return cooldownUntil - t;
    }
    if (tpmLimit <= 0) return 0;

    prune(t);
    const used = usedTokens(t);
    if (used + requested <= tpmLimit || entries.length === 0) {
      return 0;
    }

    let freable = 0;
    const needed = used + requested - tpmLimit;
    for (const entry of entries) {
      freable += entry.tokens;
      if (freable >= needed) {
        return Math.max(MIN_WAIT_MS, entry.ts + windowMs - t + 150);
      }
    }
    return Math.max(MIN_WAIT_MS, entries[0].ts + windowMs - t + 150);
  }

  async function acquire(estimatedTokens, { onWait, signal } = {}) {
    const effective = tpmLimit > 0 ? Math.min(Math.max(1, Math.ceil(estimatedTokens)), tpmLimit) : 0;

    let release;
    const prev = queue;
    queue = new Promise((res) => {
      release = res;
    });
    await prev;

    try {
      while (true) {
        const t = now();
        const waitMs = computeWaitMs(effective, t);
        if (waitMs <= 0) {
          const entry = { ts: t, tokens: effective };
          if (tpmLimit > 0) {
            entries.push(entry);
          }
          return entry;
        }
        const currentUsed = usedTokens(t);
        logger.debug(`TPM limiter waiting ${waitMs}ms`, {
          used: currentUsed,
          requested: effective,
          limit: tpmLimit,
        });
        onWait?.({
          waitMs,
          usedTokens: currentUsed,
          requestedTokens: effective,
          tpmLimit,
        });
        await sleep(waitMs, signal);
      }
    } finally {
      release();
    }
  }

  function reconcile(entry, actualTokens) {
    if (!entry || tpmLimit <= 0) return;
    if (Number.isFinite(actualTokens) && actualTokens >= 0) {
      entry.tokens = Math.ceil(actualTokens);
    }
  }

  function markRateLimited(retryAfterMs) {
    const until = now() + Math.max(500, retryAfterMs);
    if (until > cooldownUntil) {
      cooldownUntil = until;
    }
  }

  function getStats() {
    const t = now();
    const used = usedTokens(t);
    return {
      tpmLimit,
      usedTokens: used,
      availableTokens: tpmLimit > 0 ? Math.max(0, tpmLimit - used) : null,
      inFlightEntries: entries.length,
      cooldownMs: Math.max(0, cooldownUntil - t),
    };
  }

  return {
    tpmLimit,
    acquire,
    reconcile,
    markRateLimited,
    getStats,
  };
}

let sharedLimiter = null;
let sharedLimiterLimit = null;

export function getSharedTpmLimiter(tpmLimit) {
  if (!sharedLimiter || sharedLimiterLimit !== tpmLimit) {
    sharedLimiter = createTpmLimiter({ tpmLimit });
    sharedLimiterLimit = tpmLimit;
  }
  return sharedLimiter;
}

function isRateLimitError(err) {
  const msg = String(err?.message || '');
  const status = err?.statusCode ?? err?.status;
  return status === 429 || /rate limit|tokens per minute|\bTPM\b|\b429\b/i.test(msg);
}

export function wrapModelWithTpmLimiter(
  model,
  limiter,
  { onWait, maxRateLimitRetries = 2, sleep = defaultSleep } = {}
) {
  if (!limiter || limiter.tpmLimit <= 0) {
    return model;
  }

  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        const estimated = estimatePromptTokens(params);
        let attempt = 0;

        while (true) {
          const entry = await limiter.acquire(estimated, {
            onWait,
            signal: params?.abortSignal,
          });
          try {
            const result = await doGenerate();
            const promptTok = Number(result?.usage?.promptTokens || 0);
            const compTok = Number(result?.usage?.completionTokens || 0);
            const total = promptTok + compTok;
            if (total > 0) {
              limiter.reconcile(entry, total);
            }
            return result;
          } catch (err) {
            if (isRateLimitError(err) && attempt < maxRateLimitRetries) {
              attempt += 1;
              const waitMs = parseRetryAfterMs(err?.message);
              limiter.markRateLimited(waitMs);
              onWait?.({
                waitMs,
                usedTokens: limiter.getStats().usedTokens,
                requestedTokens: estimated,
                tpmLimit: limiter.tpmLimit,
                retryAttempt: attempt,
              });
              await sleep(waitMs, params?.abortSignal);
              continue;
            }
            throw err;
          }
        }
      },

      wrapStream: async ({ doStream, params }) => {
        const estimated = estimatePromptTokens(params);
        let attempt = 0;

        while (true) {
          const entry = await limiter.acquire(estimated, {
            onWait,
            signal: params?.abortSignal,
          });
          try {
            const streamResult = await doStream();
            const transform = new TransformStream({
              transform(chunk, controller) {
                if (chunk?.type === 'finish' && chunk?.usage) {
                  const total =
                    Number(chunk.usage.promptTokens || 0) +
                    Number(chunk.usage.completionTokens || 0);
                  if (total > 0) {
                    limiter.reconcile(entry, total);
                  }
                }
                controller.enqueue(chunk);
              },
            });
            return {
              ...streamResult,
              stream: streamResult.stream.pipeThrough(transform),
            };
          } catch (err) {
            if (isRateLimitError(err) && attempt < maxRateLimitRetries) {
              attempt += 1;
              const waitMs = parseRetryAfterMs(err?.message);
              limiter.markRateLimited(waitMs);
              onWait?.({
                waitMs,
                usedTokens: limiter.getStats().usedTokens,
                requestedTokens: estimated,
                tpmLimit: limiter.tpmLimit,
                retryAttempt: attempt,
              });
              await sleep(waitMs, params?.abortSignal);
              continue;
            }
            throw err;
          }
        }
      },
    },
  });
}
