/**
 * Prompt caching for long, fixed system prompts.
 *
 * Course generation sends the same large system prompt for every scene (the
 * slide instructions alone are about 8K tokens). Some providers reuse such a
 * prefix by themselves; Anthropic, and Claude on Amazon Bedrock, reuse it only
 * when the request marks where the cacheable part ends. This marks the system
 * prompt for those two and leaves every other request as it is.
 */

/** System prompts shorter than this are not marked: Anthropic caches 1,024 tokens or more. */
export const PROMPT_CACHE_MIN_SYSTEM_CHARS = 4_000;

/** Provider ids (as llm.ts normalizes them) whose prompt caching needs a marker. */
const MARKED_CACHE_PROVIDERS = new Set(['anthropic', 'bedrock']);

/**
 * The request with its system prompt marked as cacheable, when its provider
 * needs the marker and the prompt is long enough; otherwise the request itself.
 */
export function withPromptCache<T extends { system?: unknown }>(
  params: T,
  providerId: string | undefined,
  modelId: string,
): T {
  if (!providerId || !MARKED_CACHE_PROVIDERS.has(providerId)) return params;
  // On Bedrock only Anthropic's models take a cache point.
  if (providerId === 'bedrock' && !/anthropic|claude/i.test(modelId)) return params;
  const system = params.system;
  if (typeof system !== 'string' || system.length < PROMPT_CACHE_MIN_SYSTEM_CHARS) return params;
  return {
    ...params,
    system: {
      role: 'system' as const,
      content: system,
      providerOptions:
        providerId === 'anthropic'
          ? { anthropic: { cacheControl: { type: 'ephemeral' } } }
          : { bedrock: { cachePoint: { type: 'default' } } },
    },
  };
}
