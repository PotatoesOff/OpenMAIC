import { describe, expect, it } from 'vitest';

import { PROMPT_CACHE_MIN_SYSTEM_CHARS, withPromptCache } from '@/lib/ai/prompt-cache';

const long = 's'.repeat(PROMPT_CACHE_MIN_SYSTEM_CHARS);

describe('withPromptCache', () => {
  it('marks a long system prompt for Anthropic', () => {
    expect(withPromptCache({ system: long, prompt: 'p' }, 'anthropic', 'claude-sonnet-5')).toEqual({
      system: {
        role: 'system',
        content: long,
        providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
      },
      prompt: 'p',
    });
  });

  it('adds a cache point for Claude on Bedrock only', () => {
    const marked = withPromptCache({ system: long }, 'bedrock', 'us.anthropic.claude-sonnet-5');
    expect(marked.system).toMatchObject({
      providerOptions: { bedrock: { cachePoint: { type: 'default' } } },
    });
    const other = { system: long };
    expect(withPromptCache(other, 'bedrock', 'amazon.nova-pro')).toBe(other);
  });

  it('leaves other providers and short prompts alone', () => {
    const openai = { system: long };
    expect(withPromptCache(openai, 'openai', 'gpt-5.5')).toBe(openai);
    const short = { system: 'short' };
    expect(withPromptCache(short, 'anthropic', 'claude-sonnet-5')).toBe(short);
    const messages: { system?: unknown; messages: never[] } = { messages: [] };
    expect(withPromptCache(messages, 'anthropic', 'claude-sonnet-5')).toBe(messages);
  });
});
