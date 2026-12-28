/**
 * Chat providers.
 *
 * Every chat provider is an OpenAI-compatible endpoint, and pi-ai
 * (`@earendil-works/pi-ai`, its `openai-completions` API) makes the requests:
 * OpenAI itself, OpenRouter (which reaches the other vendors' models), or a
 * self-hosted or third-party server (the `openai-compatible` preset, Ollama,
 * Lemonade). How a server differs from OpenAI's chat API is a pi-ai `compat`
 * setting of the provider (lib/ai/pi/target.ts).
 *
 * Sources:
 * - https://platform.openai.com/docs/models
 * - https://openrouter.ai/docs
 */

import type { OpenAICompletionsCompat } from '@earendil-works/pi-ai';
import { piLanguageModel } from '@/lib/ai/pi/language-model';
import { attachPiTarget, piChatModel, piTargetOf, type PiChatTarget } from '@/lib/ai/pi/target';
import type { LanguageModel } from '@/lib/ai/core';
import type {
  ProviderId,
  ProviderConfig,
  ModelInfo,
  ModelConfig,
  ThinkingConfig,
} from '@/lib/types/provider';
import { applyModelMetadata, getCatalogThinkingCapability } from './model-metadata';
import { findModelById, getCatalogAliasModelId } from './model-aliases';
import {
  getDefaultThinkingConfig,
  getThinkingMode,
  pickThinkingBudget,
  pickThinkingEffort,
} from './thinking-config';
import { createLogger } from '@/lib/logger';
import { withAppAttributionInit } from '@/lib/config/app-attribution';
// NOTE: Do NOT import thinking-context.ts here — it uses node:async_hooks
// which is server-only, and this file is also used on the client via
// settings.ts. The thinking context is read from globalThis instead
// (set by thinking-context.ts at module load time on the server).

const log = createLogger('AIProviders');

// Re-export types for backward compatibility
export type { ProviderId, ProviderConfig, ModelInfo, ModelConfig };

/** Provider IDs whose logos are monochrome-dark and need `dark:invert` in dark mode */
export const MONO_LOGO_PROVIDERS: ReadonlySet<string> = new Set([
  'openai',
  'openrouter',
  'ollama',
  'chatgpt-plan',
]);

/**
 * Provider registry
 */
export const PROVIDERS: Record<ProviderId, ProviderConfig> = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    type: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    icon: '/logos/openai.svg',
    models: [
      {
        id: 'gpt-5.6',
        name: 'GPT-5.6 Sol',
        contextWindow: 1050000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: true,
          },
        },
      },
      {
        id: 'gpt-5.6-terra',
        name: 'GPT-5.6 Terra',
        contextWindow: 1050000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: true,
          },
        },
      },
      {
        id: 'gpt-5.6-luna',
        name: 'GPT-5.6 Luna',
        contextWindow: 1050000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: true,
          },
        },
      },
      {
        id: 'gpt-5.5',
        name: 'GPT-5.5',
        contextWindow: 1050000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: false,
            budgetAdjustable: true,
            defaultEnabled: true,
          },
        },
      },
      {
        id: 'gpt-5.4-pro',
        name: 'GPT-5.4 Pro',
        contextWindow: 1050000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: true,
          },
        },
      },
      {
        id: 'gpt-5.4',
        name: 'GPT-5.4',
        contextWindow: 1050000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: false,
          },
        },
      },
      {
        id: 'gpt-5.4-mini',
        name: 'GPT-5.4 Mini',
        contextWindow: 400000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: false,
          },
        },
      },
      {
        id: 'gpt-5.4-nano',
        name: 'GPT-5.4 Nano',
        contextWindow: 400000,
        outputWindow: 128000,
        capabilities: {
          streaming: true,
          tools: true,
          vision: true,
          thinking: {
            toggleable: true,
            budgetAdjustable: true,
            defaultEnabled: false,
          },
        },
      },
    ],
  },

  // ChatGPT plan usage (preview): the server signs in with ChatGPT and sends
  // Responses API requests on the user's plan. Its models come from the
  // signed-in account (lib/server/chatgpt-plan), so the catalogue lists none.

  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    icon: '/logos/openrouter.svg',
    models: [
      {
        id: 'deepseek/deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        contextWindow: 1048576,
        outputWindow: 131072,
        capabilities: { streaming: true, tools: true, vision: false },
      },
      {
        id: 'deepseek/deepseek-v4-flash',
        name: 'DeepSeek V4 Flash',
        contextWindow: 1048576,
        outputWindow: 131072,
        capabilities: { streaming: true, tools: true, vision: false },
      },
    ],
  },

  ollama: {
    id: 'ollama',
    name: 'Ollama',
    type: 'openai',
    defaultBaseUrl: 'http://localhost:11434/v1',
    requiresApiKey: false,
    icon: '/logos/ollama.svg',
    models: [
      {
        id: 'llama3.3',
        name: 'Llama 3.3 70B',
        contextWindow: 131072,
        outputWindow: 4096,
        capabilities: { streaming: true, tools: true, vision: false },
      },
      {
        id: 'gemma3',
        name: 'Gemma 3 12B',
        contextWindow: 131072,
        outputWindow: 8192,
        capabilities: { streaming: true, tools: true, vision: true },
      },
      {
        id: 'deepseek-r1',
        name: 'DeepSeek R1',
        contextWindow: 131072,
        outputWindow: 8192,
        capabilities: { streaming: true, tools: false, vision: false },
      },
    ],
  },

  lemonade: {
    id: 'lemonade',
    name: 'Lemonade',
    type: 'openai',
    defaultBaseUrl: 'http://localhost:13305/v1',
    requiresApiKey: false,
    icon: '/logos/lemonade.svg',
    models: [
      {
        id: 'Gemma-4-26B-A4B-it-GGUF',
        name: 'Gemma 4 26B A4B IT GGUF',
        capabilities: { streaming: true, tools: true, vision: false },
      },
    ],
  },
};

applyModelMetadata(PROVIDERS);

/**
 * Get provider config (from built-in or unified config in localStorage)
 */
function getProviderConfig(providerId: ProviderId): ProviderConfig | null {
  // Check built-in providers first
  if (PROVIDERS[providerId]) {
    return PROVIDERS[providerId];
  }

  // Check unified providersConfig in localStorage (browser only)
  if (typeof window !== 'undefined') {
    try {
      const storedConfig = localStorage.getItem('providersConfig');
      if (storedConfig) {
        const config = JSON.parse(storedConfig);
        const providerSettings = config[providerId];
        if (providerSettings) {
          return {
            id: providerId,
            name: providerSettings.name,
            type: providerSettings.type,
            defaultBaseUrl: providerSettings.defaultBaseUrl,
            icon: providerSettings.icon,
            requiresApiKey: providerSettings.requiresApiKey,
            models: providerSettings.models,
          };
        }
      }
    } catch (e) {
      log.error('Failed to load provider config:', e);
    }
  }

  return null;
}

/**
 * Model instance with its configuration info
 */
export interface ModelWithInfo {
  model: LanguageModel;
  modelInfo: ModelInfo | null;
}

/**
 * Whether the transport must keep a response's reasoning and send it back on
 * the next turn. Covers every model on DeepSeek's request adapter (deepseek and
 * the atlascloud deepseek models) plus Kimi K3, which each reject a multi-turn
 * request whose assistant messages drop the field. One predicate for both the
 * request-side gates below and the agent driver's includeReasoning gate, so the
 * two cannot drift apart again.
 */
export function preservesReasoning(providerId: string, modelId: string): boolean {
  if (PROVIDERS[providerId as ProviderId]?.replaysReasoning) return true;
  return getCatalogThinkingCapability(providerId, modelId)?.requestAdapter === 'deepseek';
}

/** {@link preservesReasoning} for the AI SDK model instance the driver holds. */
export function preservesReasoningForModel(model: LanguageModel | string): boolean {
  if (typeof model === 'string') return false;
  // A provider's own compat settings can say its server wants the reasoning
  // back (DeepSeek's API, or a self-hosted reasoning model behind vLLM).
  if (piTargetOf(model)?.model.compat?.requiresReasoningContentOnAssistantMessages) return true;
  const provider = (model as { provider?: string }).provider;
  const modelId = (model as { modelId?: string }).modelId;
  if (!provider || !modelId) return false;
  const separator = provider.indexOf('.');
  const providerId = separator > 0 ? provider.slice(0, separator) : provider;
  return providerId in PROVIDERS && preservesReasoning(providerId, modelId);
}

/** Warn once per model and mode, not on every request. */
const uncataloguedThinkingWarned = new Set<string>();

/**
 * Thinking params for a model with no catalog thinking capability (a custom
 * provider or an unlisted model behind an OpenAI-compatible server).
 *
 * Self-hosted servers such as vLLM and sglang render Qwen3-style chat
 * templates with thinking on by default, so the reasoning lands in the content
 * field unless the request toggles it off. When the thinking mode is stated
 * explicitly, send the generic `chat_template_kwargs` switch those servers
 * understand. With no explicit mode nothing is sent, so unconfigured requests
 * are unchanged.
 */
function getUncataloguedThinkingBodyParams(
  providerId: ProviderId,
  modelId: string,
  config: ThinkingConfig,
  mode: ReturnType<typeof getThinkingMode>,
): { params: Record<string, unknown>; disablesThinking: boolean } | undefined {
  // Deployments behind OpenAI-compatible gateways whose upstream rejects the
  // generic vLLM-style switch (it answers 502 for chat_template_kwargs) can opt
  // out of sending it to uncatalogued models entirely.
  if (process.env.OPENMAIC_UNCATALOGUED_THINKING_BODY_PARAMS === 'off') return undefined;

  if (mode !== 'enabled' && mode !== 'disabled') return undefined;

  const thinkingEnabled = mode === 'enabled';
  const chatTemplateKwargs: Record<string, unknown> = { enable_thinking: thinkingEnabled };
  if (
    thinkingEnabled &&
    typeof config.budgetTokens === 'number' &&
    Number.isFinite(config.budgetTokens) &&
    config.budgetTokens > 0
  ) {
    chatTemplateKwargs.thinking_budget = Math.round(config.budgetTokens);
  }
  const warnKey = `${providerId}:${modelId}:${mode}`;
  if (!uncataloguedThinkingWarned.has(warnKey)) {
    uncataloguedThinkingWarned.add(warnKey);
    log.warn(
      `Model ${providerId}:${modelId} has no catalog thinking capability; ` +
        `applying generic chat_template_kwargs.enable_thinking=${thinkingEnabled}`,
    );
  }
  return {
    params: { chat_template_kwargs: chatTemplateKwargs },
    disablesThinking: !thinkingEnabled,
  };
}

function getCompatThinkingBodyParams(
  providerId: ProviderId,
  modelId: string,
  config: ThinkingConfig,
  options: { hasTools?: boolean } = {},
): { params: Record<string, unknown>; disablesThinking: boolean } | undefined {
  // This model is served through an OpenAI-compatible gateway even when the
  // deployment uses the `openai` provider slot. The gateway's chat template
  // toggle is neither OpenAI's `reasoning_effort` nor DeepSeek's native
  // `thinking` object: it requires this exact vLLM template argument.
  const mode = getThinkingMode(config);
  if (providerId === 'openai' && modelId === 'deepseek-v4-flash-vision-exp') {
    if (mode === undefined) return undefined;
    const gatewayThinkingEnabled = mode === 'enabled';
    return {
      params: { chat_template_kwargs: { thinking: gatewayThinkingEnabled } },
      disablesThinking: !gatewayThinkingEnabled,
    };
  }

  const capability = getCatalogThinkingCapability(providerId, modelId);
  if (!capability) return getUncataloguedThinkingBodyParams(providerId, modelId, config, mode);
  if (capability.control === 'none') return undefined;

  const budget = pickThinkingBudget(capability, config);

  switch (capability.requestAdapter) {
    case 'openai': {
      const effort = pickThinkingEffort(capability, config);
      // An effort value never disables thinking on this transport.
      return effort ? { params: { reasoning_effort: effort }, disablesThinking: false } : undefined;
    }

    case 'kimi':
    case 'xiaomi':
      if (mode === 'disabled')
        return { params: { thinking: { type: 'disabled' } }, disablesThinking: true };
      if (mode === 'enabled')
        return { params: { thinking: { type: 'enabled' } }, disablesThinking: false };
      return undefined;

    case 'glm': {
      if (capability.control === 'effort') {
        if (mode === 'disabled' || config.effort === 'none') {
          // Forced-thinking models (GLM-5.3/5.3-Flash) reject
          // {type:'disabled'} ("该模型始终思考,不支持关闭思考"); use the
          // lightest effort instead of failing the whole request.
          if (capability.toggleable === false) {
            const lightest = capability.effortValues?.[0];
            return lightest
              ? {
                  params: { thinking: { type: 'enabled' }, reasoning_effort: lightest },
                  disablesThinking: false,
                }
              : undefined;
          }
          return { params: { thinking: { type: 'disabled' } }, disablesThinking: true };
        }

        const effort =
          config.effort && capability.effortValues?.includes(config.effort)
            ? config.effort
            : mode === 'enabled'
              ? capability.defaultEffort
              : undefined;
        const body: Record<string, unknown> = {};
        if (mode === 'enabled' || effort) body.thinking = { type: 'enabled' };
        if (effort) body.reasoning_effort = effort;
        return Object.keys(body).length > 0 ? { params: body, disablesThinking: false } : undefined;
      }
      if (mode === 'disabled')
        return { params: { thinking: { type: 'disabled' } }, disablesThinking: true };
      if (mode === 'enabled')
        return { params: { thinking: { type: 'enabled' } }, disablesThinking: false };
      return undefined;
    }

    case 'deepseek': {
      if (mode === 'disabled' || config.effort === 'none') {
        return { params: { thinking: { type: 'disabled' } }, disablesThinking: true };
      }
      // Current DeepSeek endpoints accept explicit low effort with tools.
      // Preserve the existing toggle-only path for other tool requests.
      if (options.hasTools && config.effort !== 'low') {
        return { params: { thinking: { type: 'enabled' } }, disablesThinking: false };
      }
      const effort =
        config.effort === 'low'
          ? 'low'
          : config.effort === 'max' || config.effort === 'xhigh'
            ? 'max'
            : 'high';
      return {
        params: {
          thinking: { type: 'enabled' },
          reasoning_effort: effort,
        },
        disablesThinking: false,
      };
    }

    case 'qwen': {
      if (mode === 'disabled')
        return { params: { enable_thinking: false }, disablesThinking: true };
      const body: Record<string, unknown> = {};
      if (mode === 'enabled') body.enable_thinking = true;
      if (budget !== undefined) body.thinking_budget = budget;
      return Object.keys(body).length > 0 ? { params: body, disablesThinking: false } : undefined;
    }

    case 'siliconflow': {
      const body: Record<string, unknown> = {};
      let disablesThinking = false;
      if (capability.control === 'toggle-budget') {
        if (mode === 'disabled') {
          body.enable_thinking = false;
          disablesThinking = true;
        }
        if (mode === 'enabled') body.enable_thinking = true;
      }
      if (budget !== undefined && budget > 0) body.thinking_budget = budget;
      return Object.keys(body).length > 0 ? { params: body, disablesThinking } : undefined;
    }

    case 'doubao': {
      if (capability.control === 'effort') {
        const effort =
          mode === 'disabled'
            ? 'minimal'
            : config.effort && capability.effortValues?.includes(config.effort)
              ? config.effort
              : mode === 'enabled'
                ? capability.defaultEffort
                : undefined;
        // 'minimal' is the floor below 'disabled': the model still reasons.
        return effort
          ? { params: { reasoning_effort: effort }, disablesThinking: false }
          : undefined;
      }
      if (mode === 'auto')
        return { params: { thinking: { type: 'auto' } }, disablesThinking: false };
      if (mode === 'disabled')
        return { params: { thinking: { type: 'disabled' } }, disablesThinking: true };
      if (mode === 'enabled')
        return { params: { thinking: { type: 'enabled' } }, disablesThinking: false };
      return undefined;
    }

    case 'openrouter': {
      const reasoning: Record<string, unknown> = {};
      if (mode === 'disabled') reasoning.enabled = false;
      if (mode === 'enabled') reasoning.enabled = true;
      if (config.effort) reasoning.effort = config.effort;
      if (budget !== undefined) reasoning.max_tokens = budget;
      if (typeof config.excludeReasoningOutput === 'boolean') {
        reasoning.exclude = config.excludeReasoningOutput;
      }
      return Object.keys(reasoning).length > 0
        ? { params: { reasoning }, disablesThinking: mode === 'disabled' }
        : undefined;
    }

    case 'hunyuan': {
      let reasoningEffort: 'no_think' | 'low' | 'high' | undefined;
      if (mode === 'disabled' || config.effort === 'none') {
        reasoningEffort = 'no_think';
      } else if (config.effort === 'high' || config.effort === 'max' || config.effort === 'xhigh') {
        reasoningEffort = 'high';
      } else if (
        config.effort === 'low' ||
        config.effort === 'medium' ||
        config.effort === 'minimal'
      ) {
        reasoningEffort = 'low';
      } else if (mode === 'enabled') {
        reasoningEffort = capability.defaultEffort === 'high' ? 'high' : 'low';
      }
      return reasoningEffort
        ? {
            params: { chat_template_kwargs: { reasoning_effort: reasoningEffort } },
            disablesThinking: reasoningEffort === 'no_think',
          }
        : undefined;
    }

    case 'lemonade': {
      const chatTemplateKwargs: Record<string, unknown> = {};
      const thinkingEnabled = mode === 'enabled';
      chatTemplateKwargs.enable_thinking = thinkingEnabled;
      if (thinkingEnabled && budget !== undefined) {
        chatTemplateKwargs.thinking_budget = budget;
      }
      return {
        params: { chat_template_kwargs: chatTemplateKwargs },
        disablesThinking: !thinkingEnabled,
      };
    }

    default:
      return undefined;
  }
}

/**
 * Non-streaming LLM completions only receive response headers once the whole
 * completion exists, and thinking models routinely think for more than five
 * minutes on a large prompt (observed: glm-5.2 at reasoning_effort=max on
 * scene generation). undici's default 300 s headers timeout turns that into
 * `Cannot connect to API: Headers Timeout Error` at exactly 300 s, before the
 * model ever answers. LLM-bound fetches attach this dispatcher instead, with
 * a budget that covers the slowest thinking model.
 */
export const LLM_FETCH_TIMEOUT_MS = 15 * 60 * 1000;

/** V3 conversations opt out per call; other model requests keep their policy. */
export function llmFetchTimeoutMs(): number {
  const context = (
    globalThis as typeof globalThis & {
      __llmExecutionContext?: { getStore(): { unbounded: boolean } | undefined };
    }
  ).__llmExecutionContext;
  return context?.getStore()?.unbounded ? 0 : LLM_FETCH_TIMEOUT_MS;
}
let unboundedDispatcherPromise: Promise<unknown> | undefined;
let llmDispatcherPromise: Promise<unknown> | undefined;
let warnedLlmDispatcherFailure = false;

function getLlmDispatcher(): Promise<unknown> {
  if (llmFetchTimeoutMs() === 0) {
    unboundedDispatcherPromise ??= import(/* webpackIgnore: true */ 'undici')
      .then(({ Agent }) => new Agent({ headersTimeout: 0, bodyTimeout: 0 }))
      .catch((error: unknown) => {
        unboundedDispatcherPromise = undefined;
        throw error;
      });
    return unboundedDispatcherPromise;
  }
  // `??=` caches whatever promise this produces — including a rejected one.
  // Drop the cache on failure so a single transient undici import (or Agent
  // construction) error can't brick every transportFetch call for the life
  // of the worker; the next call retries instead of reusing the rejection.
  llmDispatcherPromise ??= import(/* webpackIgnore: true */ 'undici')
    .then(
      ({ Agent }) =>
        new Agent({
          headersTimeout: LLM_FETCH_TIMEOUT_MS,
          bodyTimeout: LLM_FETCH_TIMEOUT_MS,
        }),
    )
    .catch((error: unknown) => {
      llmDispatcherPromise = undefined;
      throw error;
    });
  return llmDispatcherPromise;
}

/** A request's headers without an `Authorization` that carries no credential (`Bearer `). */
export function withoutEmptyBearer(init: RequestInit | undefined): RequestInit | undefined {
  if (!init?.headers) return init;
  const headers = new Headers(init.headers);
  let empty = false;
  headers.forEach((value, name) => {
    if (name === 'authorization' && /^bearer\s*$/i.test(value)) empty = true;
  });
  if (!empty) return init;
  headers.delete('authorization');
  return { ...init, headers };
}

/** Returns true if the provider requires an API key (defaults to true for unknown providers). */
export function isProviderKeyRequired(providerId: string): boolean {
  return getProviderConfig(providerId as ProviderId)?.requiresApiKey ?? true;
}

/**
 * Get a configured language model instance with its info
 * Accepts individual parameters for flexibility and security
 */
/**
 * The transport of a provider with an HTTP proxy: undici's ProxyAgent, with
 * the same extended timeout as the direct dispatcher (http and https proxies
 * only; undici's Socks5ProxyAgent drops these options, so a socks5:// proxy
 * keeps undici's default 300 s cap).
 */
function proxiedFetch(
  proxy: string,
  wrapFetch: (send: typeof fetch) => typeof fetch,
  apiKey: string,
): typeof fetch {
  const agents = new Map<number, unknown>();
  return wrapFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const { ProxyAgent, fetch: undiciFetch } = (await import(
      /* webpackIgnore: true */ 'undici'
    )) as {
      ProxyAgent: new (options: { uri: string } & Record<string, unknown>) => unknown;
      fetch: (input: string | URL | Request, init?: Record<string, unknown>) => Promise<unknown>;
    };
    const timeout = llmFetchTimeoutMs();
    let agent = agents.get(timeout);
    if (!agent) {
      agent = new ProxyAgent({ uri: proxy, headersTimeout: timeout, bodyTimeout: timeout });
      agents.set(timeout, agent);
    }
    let sent = withAppAttributionInit(input, init);
    if (!apiKey) sent = withoutEmptyBearer(sent);
    const response = await undiciFetch(input as string | URL | Request, {
      ...(sent as Record<string, unknown>),
      dispatcher: agent,
    });
    return response as Response;
  }) as typeof fetch);
}

export function getModel(config: ModelConfig): ModelWithInfo {
  // providerType can come from client for custom providers; fall back to registry.
  let providerType = config.providerType;
  const provider = getProviderConfig(config.providerId);
  const requiresApiKey = config.requiresApiKey ?? provider?.requiresApiKey ?? true;

  if (provider && providerType && providerType !== provider.type) {
    throw new Error(
      `Provider type mismatch for ${config.providerId}: expected ${provider.type}, received ${providerType}.`,
    );
  }

  if (!providerType) {
    if (provider) {
      providerType = provider.type;
    } else {
      throw new Error(`Unknown provider: ${config.providerId}. Please provide providerType.`);
    }
  }

  // Validate API key if required
  if (requiresApiKey && !config.apiKey) {
    throw new Error(`API key required for provider: ${config.providerId}`);
  }

  // Use provided API key, or empty string for providers that don't require one
  const effectiveApiKey = config.apiKey || '';

  // Resolve base URL: explicit > provider default > SDK default
  const effectiveBaseUrl = config.baseUrl || provider?.defaultBaseUrl || undefined;

  // The outbound transport. resolveModel installs a redirect-validating fetch
  // here so every hop of a request to a client-supplied base URL is re-checked;
  // without one, requests go through the global fetch exactly as before
  // (resolved at call time, so tests that stub it keep working).
  const wrapFetch = config.wrapFetch ?? ((send: typeof fetch) => send);
  const baseTransportFetch: typeof fetch = wrapFetch(
    config.fetchImpl ?? ((fetchInput, fetchInit) => globalThis.fetch(fetchInput, fetchInit)),
  );
  // See LLM_FETCH_TIMEOUT_MS: every outbound LLM request — whatever transport
  // it ends up on — carries the extended-timeout dispatcher.
  const transportFetch: typeof fetch = async (fetchInput, fetchInit) => {
    // App attribution first: gateways that support it (TokenDance) receive
    // X-App-URL on every outbound request; every other provider is untouched.
    fetchInit = withAppAttributionInit(fetchInput, fetchInit);
    // Without a key (a local or self-hosted server) the SDK still sends an
    // empty bearer token: send no Authorization header instead.
    if (!effectiveApiKey) fetchInit = withoutEmptyBearer(fetchInit);
    // A caller-supplied dispatcher (config.fetchImpl may carry one) wins over
    // ours; only inject ours when the request doesn't already carry one.
    if ((fetchInit as (RequestInit & { dispatcher?: unknown }) | undefined)?.dispatcher) {
      return baseTransportFetch(fetchInput, fetchInit);
    }
    let dispatcher: unknown;
    try {
      dispatcher = await getLlmDispatcher();
      warnedLlmDispatcherFailure = false;
    } catch (error) {
      // No dispatcher still beats failing the call outright — the request
      // just rides undici's default 300 s cap, as it did before this seam.
      // Warn once per failure episode so a persistent failure (not just a
      // transient one) stays visible: this mitigation silently disengaging
      // looks exactly like the original 300 s incident.
      if (!warnedLlmDispatcherFailure) {
        warnedLlmDispatcherFailure = true;
        log.warn(
          '[LLM transport] dispatcher unavailable — requests fall back to undici defaults (300 s headers timeout):',
          error,
        );
      }
      return baseTransportFetch(fetchInput, fetchInit);
    }
    return baseTransportFetch(fetchInput, {
      ...fetchInit,
      dispatcher,
    } as RequestInit);
  };

  if (providerType !== 'openai') {
    throw new Error(
      `Unsupported provider type: ${providerType}. Chat goes to an OpenAI-compatible endpoint.`,
    );
  }
  if (!effectiveBaseUrl) throw new Error(`No base URL for provider: ${config.providerId}`);

  // Catalog metadata only. config.modelId is still the id sent on the wire.
  const modelInfo = getModelInfo(config.providerId, config.modelId) ?? null;

  // Every chat model is an OpenAI-compatible endpoint, and pi-ai makes its
  // requests (lib/ai/pi/target.ts).
  const target: PiChatTarget = {
    model: piChatModel({
      registryId: config.providerId,
      modelId: config.modelId,
      baseUrl: effectiveBaseUrl,
      contextWindow: modelInfo?.contextWindow,
      maxTokens: modelInfo?.outputWindow,
      reasoning: modelInfo?.capabilities?.thinking?.control !== 'none',
      vision: modelInfo?.capabilities?.vision === true,
      compat: config.compat as OpenAICompletionsCompat | undefined,
      replaysReasoning: preservesReasoning(config.providerId, config.modelId),
    }),
    apiKey: effectiveApiKey,
    fetch: config.proxy ? proxiedFetch(config.proxy, wrapFetch, effectiveApiKey) : transportFetch,
    thinkingBody: (thinking, hasTools) => {
      const catalog = getCatalogThinkingCapability(config.providerId, config.modelId);
      // Lemonade and the providers whose reasoning round-trips state their
      // thinking mode explicitly.
      const stated =
        thinking ??
        (config.providerId === 'lemonade' || preservesReasoning(config.providerId, config.modelId)
          ? getDefaultThinkingConfig(catalog)
          : undefined);
      return stated
        ? getCompatThinkingBodyParams(config.providerId, config.modelId, stated, { hasTools })
        : undefined;
    },
  };
  // The AI SDK calls of the server (callLLM, streamLLM, tool loops) take this
  // model; the agent loop speaks to the target itself.
  const model: LanguageModel = piLanguageModel(target, `${config.providerId}.chat`);
  attachPiTarget(model, target);

  return { model, modelInfo };
}

/**
 * Deprecation notice for bare model ids (no `provider:` prefix). parseModelString
 * keeps defaulting them to `openai` for backward compatibility, but that fallback
 * is deprecated: configs should write `provider:model` explicitly. Emitted only
 * by the boot-time config validation for config-derived sites — never for
 * request-derived strings, which would let clients drive log volume.
 */
export const BARE_MODEL_ID_DEPRECATION_MSG =
  'bare model ids default to openai for backward compatibility; this fallback is deprecated — write provider:model';

/** Bare model ids already surfaced, so the deprecation fires once per unique id. */
const warnedBareModelIds = new Set<string>();

/**
 * Warn once per unique bare model id. `where` names the config site (e.g.
 * `DEFAULT_MODEL`). Callers must pass only
 * config-derived ids (the config surface is finite, so the dedupe set is
 * bounded); request-derived strings must never reach this function.
 */
export function warnBareModelIdDeprecation(bareModelId: string, where?: string): boolean {
  if (warnedBareModelIds.has(bareModelId)) return false;
  warnedBareModelIds.add(bareModelId);
  const context = where ? `${where}: ` : '';
  console.warn(`[config] ${context}${BARE_MODEL_ID_DEPRECATION_MSG} (bare id "${bareModelId}")`);
  return true;
}

/**
 * Parse model string in format "providerId:modelId" or just "modelId" (defaults to OpenAI)
 */
export function parseModelString(modelString: string): {
  providerId: ProviderId;
  modelId: string;
} {
  // Split only on the first colon to handle model IDs that contain colons
  const colonIndex = modelString.indexOf(':');

  if (colonIndex > 0) {
    return {
      providerId: modelString.slice(0, colonIndex) as ProviderId,
      modelId: modelString.slice(colonIndex + 1),
    };
  }

  // Default to OpenAI for backward compatibility (deprecated; boot-time config
  // validation warns for config-derived bare ids). Deliberately no warning
  // here: this path is reachable with request-controlled strings, which must
  // not drive logging or dedupe-set growth.
  return {
    providerId: 'openai',
    modelId: modelString,
  };
}

/**
 * Get all available models grouped by provider
 */
export function getAllModels(): {
  provider: ProviderConfig;
  models: ModelInfo[];
}[] {
  return Object.values(PROVIDERS).map((provider) => ({
    provider,
    models: provider.models,
  }));
}

/**
 * Get provider by ID
 */
export function getProvider(providerId: ProviderId): ProviderConfig | undefined {
  return PROVIDERS[providerId];
}

/**
 * Get model info
 */
export function getModelInfo(providerId: ProviderId, modelId: string): ModelInfo | undefined {
  const provider = PROVIDERS[providerId];
  const local = findModelById(providerId, provider?.models, modelId);
  if (local) return local;

  const borrowedId = getCatalogAliasModelId(providerId, modelId);
  if (!borrowedId) return undefined;

  // Native catalogs are declared before gateway copies (TokenDance), so the
  // first exact id keeps the row that stores output windows.
  for (const candidate of Object.values(PROVIDERS)) {
    const match = candidate.models.find((model) => model.id === borrowedId);
    if (match) return match;
  }
  return undefined;
}
