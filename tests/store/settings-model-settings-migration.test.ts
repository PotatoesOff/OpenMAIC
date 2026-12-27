/**
 * The settings store's migrations: version 5 drops the model settings this
 * browser kept (they live on the server now), version 7 merges the page lists.
 */
import { BrowserKVStore } from '@openmaic/storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const backing = new Map<string, string>();
/** Keys whose writes fail (a full storage). */
const failing = new Set<string>();
const localStorageStub: Storage = {
  get length() {
    return backing.size;
  },
  clear: () => backing.clear(),
  getItem: (k: string) => backing.get(k) ?? null,
  key: (i: number) => [...backing.keys()][i] ?? null,
  removeItem: (k: string) => void backing.delete(k),
  setItem: (k: string, v: string) => {
    if (failing.has(k)) {
      throw Object.assign(new Error('The quota has been exceeded.'), {
        name: 'QuotaExceededError',
      });
    }
    backing.set(k, v);
  },
};
vi.stubGlobal('localStorage', localStorageStub);
vi.stubGlobal('window', { localStorage: localStorageStub });

const kv = new BrowserKVStore({ storage: localStorageStub });

beforeEach(() => {
  backing.clear();
  failing.clear();
  vi.resetModules();
});

async function hydrate(state: Record<string, unknown>, version: number) {
  await kv.set('settings-storage', { state, version }, 'account');
  const { useSettingsStore } = await import('@/lib/store/settings');
  await useSettingsStore.persist.rehydrate();
  return useSettingsStore;
}

describe('settings store v6 → v7', () => {
  it('gives the shared page list the fold from Learn and the width from Edit', async () => {
    const store = await hydrate(
      { sidebarCollapsed: false, editRailCollapsed: true, editRailWidth: 300 },
      6,
    );
    expect(store.getState().sidebarCollapsed).toBe(false);
    expect(store.getState().sidebarWidth).toBe(300);
    expect(store.getState()).not.toHaveProperty('editRailCollapsed');
    expect(store.getState()).not.toHaveProperty('editRailWidth');
  });

  it('leaves the default width when Edit never stored one', async () => {
    const store = await hydrate({ sidebarCollapsed: true }, 6);
    expect(store.getState().sidebarWidth).toBe(220);
  });
});

describe('settings store v4 → v5', () => {
  it('leaves a fresh speech preference unset at the persisted version', async () => {
    const { useSettingsStore: store } = await import('@/lib/store/settings');
    await store.persist.rehydrate();
    expect(store.getState().asrLanguage).toBe('');
    store.getState().setPlaybackSpeed(1.25);
    await vi.waitFor(async () => {
      const blob = await kv.get<{ state: { asrLanguage: string }; version: number }>(
        'settings-storage',
        'account',
      );
      expect(blob?.version).toBe(7);
      expect(blob?.state.asrLanguage).toBe('');
    });
  });

  it.each([4, 5])('preserves a saved zh-CN speech choice at version %i', async (version) => {
    const store = await hydrate({ asrLanguage: 'zh-CN' }, version);
    expect(store.getState().asrLanguage).toBe('zh-CN');
  });

  it('drops every provider field and keeps the voice with the provider it was picked for', async () => {
    const store = await hydrate(
      {
        providerId: 'openai',
        modelId: 'gpt-5',
        providersConfig: { openai: { apiKey: 'sk-browser', baseUrl: '' } },
        llmStageRoutes: { 'scene-content:slide': { providerId: 'openai', modelId: 'gpt-5' } },
        tokenPlanEnrollments: {},
        ttsEnabled: true,
        ttsProviderId: 'qwen-tts',
        ttsVoice: 'Cherry',
        ttsSpeed: 1.2,
        ttsProvidersConfig: { 'qwen-tts': { apiKey: 'sk-tts', baseUrl: '' } },
        imageGenerationEnabled: true,
        asrLanguage: 'en',
        selectedAgentIds: ['default-1'],
      },
      4,
    );

    const state = store.getState() as unknown as Record<string, unknown>;
    expect(state).toMatchObject({
      ttsVoice: 'Cherry',
      ttsVoiceProviderId: 'qwen-tts',
      ttsSpeed: 1.2,
      asrLanguage: 'en',
      selectedAgentIds: ['default-1'],
    });
    for (const field of [
      'providerId',
      'modelId',
      'providersConfig',
      'llmStageRoutes',
      'tokenPlanEnrollments',
      'ttsEnabled',
      'ttsProviderId',
      'ttsProvidersConfig',
      'imageGenerationEnabled',
    ]) {
      expect(state).not.toHaveProperty(field);
    }

    // What is written back holds no key.
    store.getState().setPlaybackSpeed(1.25);
    await vi.waitFor(async () => {
      const blob = await kv.get<{ state: Record<string, unknown>; version: number }>(
        'settings-storage',
        'account',
      );
      expect(blob?.state.playbackSpeed).toBe(1.25);
      expect(blob?.version).toBe(7);
      expect(JSON.stringify(blob)).not.toContain('sk-');
    });
  });

  it('does not run again for a state already at version 5', async () => {
    const store = await hydrate(
      {
        providerId: 'openai',
        modelId: 'gpt-5',
        providersConfig: { openai: { apiKey: 'sk-browser', baseUrl: '' } },
      },
      5,
    );
    // Fields of earlier builds never reach the state.
    expect(store.getState()).not.toHaveProperty('providersConfig');
  });
});
