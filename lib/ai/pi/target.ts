/**
 * Chat models served by pi-ai (`@earendil-works/pi-ai`) instead of the AI SDK.
 *
 * The migration moves chat to one wire layer, pi-ai, whose OpenAI-compatible
 * API (`openai-completions`) describes a server's quirks as data in its
 * `compat` settings rather than as code keyed by provider id. While both
 * layers exist, `getModel` still returns an AI SDK model for every provider,
 * and attaches a pi target to the ones pi-ai serves; a caller that can speak
 * pi (the agent loop) uses it, every other caller keeps the AI SDK model.
 *
 * Served by pi-ai: OpenRouter, a self-hosted or third-party OpenAI-compatible
 * endpoint (the `openai-compatible` preset), Ollama and Lemonade.
 * `OPENMAIC_CHAT_TRANSPORT=ai-sdk` turns it off while the migration settles.
 */
import type { Model, OpenAICompletionsCompat } from '@earendil-works/pi-ai';

import type { ThinkingConfig } from '@/lib/types/provider';

export type PiChatModel = Model<'openai-completions'>;

export interface PiChatTarget {
  model: PiChatModel;
  /** Empty for a server that takes no key. */
  apiKey: string;
  /**
   * The provider transport the AI SDK model uses too: the service call hook,
   * redirect validation, the extended-timeout dispatcher and app attribution.
   */
  fetch: typeof fetch;
  /**
   * The request fields a thinking setting becomes for this provider and model,
   * as the AI SDK path sends them (the model catalog's request adapters, and
   * the vLLM-style switch for a model it does not know). Undefined leaves it
   * to pi-ai's reasoning format. A provider whose `compat.thinkingFormat` is
   * set leaves it to pi-ai too.
   */
  thinkingBody?: (
    thinking: ThinkingConfig | undefined,
    hasTools: boolean,
  ) => { params: Record<string, unknown>; disablesThinking: boolean } | undefined;
}

const targets = new WeakMap<object, PiChatTarget>();

/** The registries whose chat pi-ai serves (see the module comment). */
const PI_CHAT_REGISTRIES = new Set(['openrouter', 'ollama', 'lemonade']);

/** Whether pi-ai serves chat for this registry and endpoint. */
export function piServesChat(registryId: string, customOpenAIEndpoint: boolean): boolean {
  if (process.env.OPENMAIC_CHAT_TRANSPORT?.trim() === 'ai-sdk') return false;
  return PI_CHAT_REGISTRIES.has(registryId) || (registryId === 'openai' && customOpenAIEndpoint);
}

/** Attach the pi target of an AI SDK model built for the same provider and model. */
export function attachPiTarget(model: unknown, target: PiChatTarget): void {
  if (model && typeof model === 'object') targets.set(model, target);
}

/** The pi target of a model, when pi-ai serves it. */
export function piTargetOf(model: unknown): PiChatTarget | undefined {
  return model && typeof model === 'object' ? targets.get(model) : undefined;
}

/**
 * Compat settings OpenMAIC knew a registry needs before they were settings.
 * The provider's own `compat` (openmaic.yml or the model settings) wins.
 */
function registryCompat(registryId: string): OpenAICompletionsCompat {
  switch (registryId) {
    // Lemonade refuses `stream_options` on its chat endpoint.
    case 'lemonade':
      return { supportsUsageInStreaming: false, supportsStore: false };
    // `store` is OpenAI's own; a local or third-party server gets none.
    case 'ollama':
    case 'openai-compatible':
      return { supportsStore: false };
    default:
      return {};
  }
}

/**
 * The provider id pi-ai sees. pi-ai treats `openai` as OpenAI's own API (the
 * developer role, `store`), so the OpenAI registry on another base URL is an
 * `openai-compatible` server; OpenAI's own host is still detected by its URL.
 */
export function piProviderId(registryId: string, baseUrl: string): string {
  if (registryId !== 'openai') return registryId;
  return /^https:\/\/api\.openai\.com(\/|$)/.test(baseUrl) ? 'openai' : 'openai-compatible';
}

export function piChatModel({
  registryId,
  modelId,
  baseUrl,
  contextWindow,
  maxTokens,
  reasoning,
  vision,
  compat,
  replaysReasoning,
}: {
  registryId: string;
  modelId: string;
  baseUrl: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning: boolean;
  vision: boolean;
  compat?: OpenAICompletionsCompat;
  /** The provider wants earlier reasoning back on assistant turns (DeepSeek-style models). */
  replaysReasoning?: boolean;
}): PiChatModel {
  const provider = piProviderId(registryId, baseUrl);
  const merged = {
    ...registryCompat(provider),
    ...(replaysReasoning ? { requiresReasoningContentOnAssistantMessages: true } : {}),
    ...(compat ?? {}),
  };
  return {
    id: modelId,
    name: modelId,
    api: 'openai-completions',
    // pi-ai detects OpenRouter by this id or by its host (prompt caching for
    // Anthropic models, its reasoning format, session affinity).
    provider,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    reasoning,
    input: vision ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: contextWindow ?? 128_000,
    maxTokens: maxTokens ?? 16_384,
    ...(Object.keys(merged).length ? { compat: merged } : {}),
  } as PiChatModel;
}
