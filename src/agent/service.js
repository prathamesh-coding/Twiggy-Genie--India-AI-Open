import { generateText, streamText } from 'ai';
import { createGroq } from '@ai-sdk/groq';
import { buildSystemPrompt } from './prompt.js';
import { buildAiToolsFromMcp, connectMcpClient } from './mcpTools.js';
import { getSharedTpmLimiter, wrapModelWithTpmLimiter } from './tpmLimiter.js';
import { getConfig } from '../utils/env.js';
import { AppError } from '../shared/errors.js';
import { ERROR_CODES } from '../shared/enums.js';

export const MAX_TOOL_CALLS_PER_TURN = 12;

export function resolveLanguageModel(config = getConfig()) {
  if (!config.llmApiKey) {
    throw new AppError(
      ERROR_CODES.LLM_ERROR,
      `LLM API key is not configured. Set LLM_API_KEY or GROQ_API_KEY in .env (provider=${config.llmProvider}).`,
      { httpStatus: 503, retryable: false }
    );
  }

  if (config.llmProvider === 'groq') {
    const groq = createGroq({ apiKey: config.llmApiKey });
    const modelId = config.llmModel || 'openai/gpt-oss-20b';
    return {
      model: groq(modelId),
      provider: 'groq',
      modelId,
    };
  }

  throw new AppError(
    ERROR_CODES.LLM_ERROR,
    `Unsupported LLM_PROVIDER "${config.llmProvider}". Currently configured provider adapter: groq.`,
    { httpStatus: 500, retryable: false }
  );
}

export async function runGenieTurnStream({
  user,
  bearerToken,
  messages,
  mcpUrl,
  preferenceSummary = null,
  pendingPreview = null,
  maxToolCalls = MAX_TOOL_CALLS_PER_TURN,
  temperature = 0.2,
  modelOverride = null,
  tpmLimiter = null,
  onEvent,
}) {
  const cfg = getConfig();
  const targetMcpUrl = mcpUrl || cfg.mcpUrl;
  const baseModel = modelOverride || resolveLanguageModel(cfg).model;
  const activeLimiter = modelOverride ? tpmLimiter : tpmLimiter || getSharedTpmLimiter(cfg.llmTpmLimit);
  const model = wrapModelWithTpmLimiter(baseModel, activeLimiter, {
    onWait: ({ waitMs, usedTokens, tpmLimit, retryAttempt }) => {
      const waitSec = Math.max(1, Math.ceil(waitMs / 1000));
      onEvent?.({
        type: 'status',
        phase: 'rate_limit',
        waitMs,
        usedTokens,
        tpmLimit,
        message: retryAttempt
          ? `Rate limit hit; retrying in ~${waitSec}s...`
          : `Pacing request for rate limit (~${waitSec}s)...`,
      });
    },
  });

  onEvent?.({ type: 'status', phase: 'thinking', message: 'Thinking...' });

  const { client: mcpClient, transport } = await connectMcpClient({
    mcpUrl: targetMcpUrl,
    bearerToken,
  });

  const toolCallCounter = { count: 0 };
  const traces = [];

  try {
    const mcpToolsList = await mcpClient.listTools();
    const tools = buildAiToolsFromMcp({
      mcpClient,
      mcpToolsList,
      toolCallCounter,
      maxToolCalls,
      onToolStart: (trace) => {
        onEvent?.({
          type: 'status',
          phase: 'tool',
          tool: trace.name,
          message: trace.label,
        });
        onEvent?.({ type: 'tool', trace });
      },
      onToolTrace: (trace) => {
        traces.push(trace);
        onEvent?.({ type: 'tool', trace });
        if (trace.status === 'ok' || trace.status === 'error') {
          onEvent?.({ type: 'status', phase: 'thinking', message: 'Working on your order...' });
        }
      },
      onCartSnapshot: (cart) => {
        if (cart) onEvent?.({ type: 'cart', cart });
      },
    });

    const system = buildSystemPrompt({ user, preferenceSummary, pendingPreview });

    const streamResult = streamText({
      model,
      system,
      messages: messages.slice(-12),
      tools,
      maxSteps: maxToolCalls + 2,
      temperature,
      maxRetries: 2,
    });

    let fullText = '';
    let sentStreaming = false;
    for await (const delta of streamResult.textStream) {
      if (!sentStreaming && delta) {
        sentStreaming = true;
        onEvent?.({ type: 'status', phase: 'streaming', message: 'Responding...' });
      }
      fullText += delta;
      onEvent?.({ type: 'text', delta });
    }

    if (toolCallCounter.count >= maxToolCalls) {
      const capNotice = `\n\n[INFO] Reached the ${maxToolCalls}-tool-call limit for this turn. Reply to continue.`;
      fullText += capNotice;
      onEvent?.({ type: 'text', delta: capNotice });
    }

    const usage = await streamResult.usage.catch(() => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }));

    return {
      text: fullText,
      toolCalls: toolCallCounter.count,
      traces,
      usage,
    };
  } finally {
    await transport.close().catch(() => {});
    await mcpClient.close().catch(() => {});
  }
}

export async function runGenieTurnOnce({
  user,
  bearerToken,
  messages,
  mcpUrl,
  preferenceSummary = null,
  pendingPreview = null,
  maxToolCalls = MAX_TOOL_CALLS_PER_TURN,
  temperature = 0,
  modelOverride = null,
  tpmLimiter = null,
}) {
  const cfg = getConfig();
  const targetMcpUrl = mcpUrl || cfg.mcpUrl;
  const resolved = modelOverride
    ? { model: modelOverride, provider: 'override', modelId: 'override' }
    : resolveLanguageModel(cfg);
  const { provider, modelId } = resolved;
  const activeLimiter = modelOverride ? tpmLimiter : tpmLimiter || getSharedTpmLimiter(cfg.llmTpmLimit);
  const model = wrapModelWithTpmLimiter(resolved.model, activeLimiter);

  const { client: mcpClient, transport } = await connectMcpClient({
    mcpUrl: targetMcpUrl,
    bearerToken,
  });

  const toolCallCounter = { count: 0 };
  const traces = [];
  const startMs = Date.now();

  try {
    const mcpToolsList = await mcpClient.listTools();
    const tools = buildAiToolsFromMcp({
      mcpClient,
      mcpToolsList,
      toolCallCounter,
      maxToolCalls,
      onToolTrace: (trace) => traces.push(trace),
    });

    const system = buildSystemPrompt({ user, preferenceSummary, pendingPreview });

    const result = await generateText({
      model,
      system,
      messages,
      tools,
      maxSteps: maxToolCalls + 2,
      temperature,
      maxRetries: 2,
    });

    return {
      text: result.text || '',
      toolCalls: toolCallCounter.count,
      traces,
      latencyMs: Date.now() - startMs,
      usage: result.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      provider,
      modelId,
    };
  } finally {
    await transport.close().catch(() => {});
    await mcpClient.close().catch(() => {});
  }
}
