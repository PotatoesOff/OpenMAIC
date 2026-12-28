/**
 * A chat model on an OpenAI-compatible endpoint, served by pi-ai, for tests
 * that answer its HTTP requests themselves (the shape the AI SDK's
 * `createOpenAI` had, so those tests read as before).
 */
import { getModel } from '@/lib/ai/providers';
import type { LanguageModel } from '@/lib/ai/core';

export function createOpenAI({
  apiKey = 'test-key',
  baseURL,
  fetch,
}: {
  apiKey?: string;
  baseURL?: string;
  fetch?: typeof globalThis.fetch;
} = {}) {
  const model = (modelId: string): LanguageModel =>
    getModel({
      providerId: 'openai',
      modelId,
      apiKey,
      ...(baseURL ? { baseUrl: baseURL } : {}),
      ...(fetch ? { fetchImpl: fetch } : {}),
    }).model;
  return Object.assign(model, { chat: model, responses: model });
}
