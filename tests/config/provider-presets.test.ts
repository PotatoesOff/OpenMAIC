import { WEB_FETCH_PROVIDERS } from '@/lib/web-fetch/registry';
import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '@/lib/ai/providers';
import { ASR_PROVIDERS, TTS_PROVIDERS } from '@/lib/audio/constants';
import { PDF_PROVIDERS } from '@/lib/pdf/constants';
import { WEB_SEARCH_PROVIDERS } from '@/lib/web-search/constants';
import { type SlotCapability } from '@/lib/config/model-slots';
import { PROVIDER_PRESETS, getProviderPreset } from '@/lib/config/provider-presets';

const REGISTRIES: Record<SlotCapability, Record<string, unknown>> = {
  chat: PROVIDERS,
  tts: TTS_PROVIDERS,
  asr: ASR_PROVIDERS,
  webSearch: WEB_SEARCH_PROVIDERS,
  webFetch: WEB_FETCH_PROVIDERS,
  document: PDF_PROVIDERS,
};

describe('provider presets', () => {
  it('has unique ids', () => {
    const ids = PROVIDER_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('serves every registry entry through at least one preset', () => {
    for (const [capability, registry] of Object.entries(REGISTRIES) as [SlotCapability, object][]) {
      for (const registryId of Object.keys(registry)) {
        const served = PROVIDER_PRESETS.some(
          (preset) => preset.capabilities[capability]?.registryId === registryId,
        );
        expect(served, `${capability}/${registryId}`).toBe(true);
      }
    }
  });

  it('only points at registry entries that exist', () => {
    for (const preset of PROVIDER_PRESETS) {
      for (const [capability, target] of Object.entries(preset.capabilities)) {
        const registry = REGISTRIES[capability as SlotCapability];
        expect(
          target!.registryId in registry,
          `${preset.id} → ${capability}/${target!.registryId}`,
        ).toBe(true);
      }
    }
  });

  it('offers Firecrawl search and fetch as one shared-account preset', () => {
    expect(PROVIDER_PRESETS.filter((preset) => preset.id === 'firecrawl')).toHaveLength(1);
    expect(getProviderPreset('firecrawl')).toMatchObject({
      kind: 'single',
      capabilities: {
        webSearch: { registryId: 'firecrawl' },
        webFetch: { registryId: 'firecrawl' },
      },
    });
    expect(Object.keys(getProviderPreset('firecrawl')!.capabilities).sort()).toEqual([
      'webFetch',
      'webSearch',
    ]);
  });

  it('offers Jina AI search and fetch as one shared-account preset', () => {
    expect(PROVIDER_PRESETS.filter((preset) => preset.id === 'jina')).toHaveLength(1);
    expect(getProviderPreset('jina')).toMatchObject({
      kind: 'single',
      capabilities: {
        webSearch: { registryId: 'jina' },
        webFetch: { registryId: 'jina' },
      },
    });
    expect(Object.keys(getProviderPreset('jina')!.capabilities).sort()).toEqual([
      'webFetch',
      'webSearch',
    ]);
  });
});

it('shares one DeepSeek account across search and fetch without recommending tool assignments', () => {
  expect(getProviderPreset('deepseek')?.capabilities).toEqual({
    webSearch: { registryId: 'deepseek' },
    webFetch: { registryId: 'deepseek', baseUrl: undefined },
  });
  expect(getProviderPreset('deepseek')?.recommended).toBeUndefined();
});
