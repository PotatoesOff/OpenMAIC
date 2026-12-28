import { describe, expect, it } from 'vitest';

import { getProvider } from '@/lib/ai/providers';
import {
  getThinkingConfigKey,
  getDefaultThinkingConfig,
  normalizeThinkingConfig,
  supportsConfigurableThinking,
  thinkingCapabilityWithoutEffort,
  withoutThinkingEffort,
} from '@/lib/ai/thinking-config';
import type { ProviderId } from '@/lib/types/provider';

function getThinking(providerId: ProviderId, modelId: string) {
  const model = getProvider(providerId)?.models.find((item) => item.id === modelId);
  return model?.capabilities?.thinking;
}

describe('thinking config normalization', () => {
  it('shares one settings key between GPT-5.6 Sol and its alias', () => {
    expect(getThinkingConfigKey('openai', 'gpt-5.6-sol')).toBe('openai:gpt-5.6');
    expect(getThinkingConfigKey('openai', 'gpt-5.6')).toBe('openai:gpt-5.6');
  });

  it('normalizes OpenAI effort defaults and selected effort values', () => {
    const thinking = getThinking('openai', 'gpt-5.4');

    expect(getDefaultThinkingConfig(thinking)).toEqual({
      mode: 'disabled',
      effort: 'none',
    });
    expect(normalizeThinkingConfig(thinking, { effort: 'high' })).toEqual({
      mode: 'enabled',
      effort: 'high',
    });
  });

  it.each(['gpt-5.6', 'gpt-5.6-terra', 'gpt-5.6-luna'])(
    'normalizes %s with medium default and max effort',
    (modelId) => {
      const thinking = getThinking('openai', modelId);

      expect(getDefaultThinkingConfig(thinking)).toEqual({
        mode: 'enabled',
        effort: 'medium',
      });
      expect(normalizeThinkingConfig(thinking, { mode: 'disabled' })).toEqual({
        mode: 'disabled',
        effort: 'none',
      });
      expect(normalizeThinkingConfig(thinking, { effort: 'max' })).toEqual({
        mode: 'enabled',
        effort: 'max',
      });
      expect(thinking?.effortValues).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    },
  );

  it('normalizes GPT-5.5 as non-toggleable effort levels', () => {
    const thinking = getThinking('openai', 'gpt-5.5');

    expect(getDefaultThinkingConfig(thinking)).toEqual({
      mode: 'enabled',
      effort: 'medium',
    });
    expect(normalizeThinkingConfig(thinking, { mode: 'disabled' })).toEqual({
      mode: 'enabled',
      effort: 'low',
    });
    expect(thinking?.effortValues).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('normalizes Lemonade reasoning models as disabled-by-default token budgets', () => {
    const thinking = getThinking('lemonade', 'Gemma-4-26B-A4B-it-GGUF');

    expect(supportsConfigurableThinking(thinking)).toBe(true);
    expect(thinking?.requestAdapter).toBe('lemonade');
    expect(getDefaultThinkingConfig(thinking)).toEqual({
      mode: 'disabled',
      budgetTokens: undefined,
    });
    expect(normalizeThinkingConfig(thinking, { mode: 'enabled', budgetTokens: 4096 })).toEqual({
      mode: 'enabled',
      budgetTokens: 4096,
    });
  });
});

describe('withoutThinkingEffort', () => {
  it('takes the effort out and keeps the rest', () => {
    expect(withoutThinkingEffort({ mode: 'enabled', effort: 'high', budgetTokens: 1024 })).toEqual({
      mode: 'enabled',
      budgetTokens: 1024,
    });
    expect(withoutThinkingEffort({ effort: 'high' })).toBeUndefined();
    expect(withoutThinkingEffort(undefined)).toBeUndefined();
  });

  it('keeps an effort of none as thinking off unless the mode already says', () => {
    expect(withoutThinkingEffort({ effort: 'none' })).toEqual({ mode: 'disabled' });
    expect(withoutThinkingEffort({ effort: 'none', enabled: true })).toEqual({ enabled: true });
  });
});

describe('thinkingCapabilityWithoutEffort', () => {
  it('turns an effort control that can be switched off into on/off', () => {
    expect(
      thinkingCapabilityWithoutEffort({
        control: 'effort',
        requestAdapter: 'deepseek',
        effortValues: ['none', 'high', 'max'],
        defaultEffort: 'high',
        defaultMode: 'enabled',
        toggleable: true,
      }),
    ).toEqual({
      control: 'toggle',
      requestAdapter: 'deepseek',
      defaultMode: 'enabled',
      toggleable: true,
    });
  });

  it('leaves nothing for an effort control that cannot be switched off, and other controls alone', () => {
    expect(
      thinkingCapabilityWithoutEffort({
        control: 'effort',
        requestAdapter: 'openai',
        effortValues: ['low', 'high'],
        defaultEffort: 'low',
      }),
    ).toBeUndefined();
    const toggle = { control: 'toggle', requestAdapter: 'kimi' } as const;
    expect(thinkingCapabilityWithoutEffort(toggle)).toBe(toggle);
    expect(thinkingCapabilityWithoutEffort(undefined)).toBeUndefined();
  });
});
