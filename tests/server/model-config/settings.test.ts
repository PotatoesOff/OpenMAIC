import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelConfigLayer } from '@/lib/server/model-config/resolve-slot';
import {
  applyModelSettingsChange,
  modelSettingsView,
  ModelSettingsError,
} from '@/lib/server/model-config/settings';
import { setDeploymentConfigForTests } from '@/lib/server/model-config/runtime';
import { assertDeploymentModelAuthorized } from '@/lib/server/model-config/model-authorization';

const deployment = (config: ModelConfigLayer['config']) =>
  setDeploymentConfigForTests({
    layer: { source: 'deployment', config },
    legacy: false,
    notices: [],
  });

beforeEach(() => {
  vi.stubEnv('ALLOW_LOCAL_NETWORKS', '');
  deployment({
    providers: {
      operator: {
        preset: 'openai',
        apiKey: 'sk-operator-secret-0001',
        models: ['gpt-5.6', 'gpt-5.5'],
      },
    },
    // llm is a server default the workspace may change; documents are locked off.
    slots: { llm: 'operator:gpt-5.6', document: null },
    lock: ['document'],
  });
});

afterEach(() => {
  setDeploymentConfigForTests();
  vi.unstubAllEnvs();
});

it('recovers stale workspace slots while adding a replacement provider', async () => {
  const current: ModelConfigLayer['config'] = {
    providers: { retired: { preset: 'veo' } },
    slots: {
      'course.research': 'former:old-model',
      'course.outline': { model: 'operator:gpt-5.6', fallback: 'former:old-model' },
      classroom: 'operator:gpt-5.6',
      video: 'retired:veo-3.1-generate-preview',
    },
  };
  const next = await applyModelSettingsChange(current, {
    kind: 'provider',
    id: 'replacement',
    preset: 'openai',
    apiKey: 'example-key',
  });
  expect(next.providers?.replacement?.preset).toBe('openai');
  expect(next.slots).toEqual({
    'course.outline': { model: 'operator:gpt-5.6' },
    classroom: 'operator:gpt-5.6',
  });
  await expect(
    applyModelSettingsChange(next, {
      kind: 'slots',
      set: { 'course.research': 'former:old-model' },
    }),
  ).rejects.toMatchObject({ code: 'INVALID_ASSIGNMENT' });
});

it.each([undefined, { preset: 'veo' }])(
  'preserves saved slots when restoring the original provider id (%j)',
  async (previous) => {
    const slots = {
      classroom: 'restored:gpt-5.5',
      'course.outline': { model: 'operator:gpt-5.6', fallback: 'restored:gpt-5.5' },
    };
    const next = await applyModelSettingsChange(
      { providers: previous ? { restored: previous } : {}, slots },
      { kind: 'provider', id: 'restored', preset: 'openai', apiKey: 'example-key' },
    );
    expect(next.slots).toEqual(slots);
    expect(next.providers?.restored.preset).toBe('openai');
  },
);

it('repairs missing builtin references only outside the webFetch slot', async () => {
  const next = await applyModelSettingsChange(
    {
      slots: {
        classroom: 'builtin:old-model',
        'course.outline': { model: 'operator:gpt-5.6', fallback: 'builtin:old-model' },
        webFetch: 'builtin',
      },
    },
    { kind: 'provider', id: 'replacement', preset: 'openai', apiKey: 'example-key' },
  );
  expect(next.slots).toEqual({
    'course.outline': { model: 'operator:gpt-5.6' },
    webFetch: 'builtin',
  });
});

describe('modelSettingsView', () => {
  it('offers only deployment slot models when the provider has no model list', async () => {
    const config: ModelConfigLayer['config'] = {
      providers: {
        operator: { preset: 'openai', apiKey: 'operator-key' },
        other: { preset: 'openai', apiKey: 'other-key' },
      },
      slots: {
        llm: 'operator:gpt-5.6',
        classroom: { model: 'operator:gpt-5.6', fallback: 'operator:custom:regional' },
        agent: 'other:other-model',
      },
    };
    deployment(config);
    const view = modelSettingsView({
      config: { slots: { 'course.outline': 'operator:workspace-only-model' } },
      revision: 1,
      unreadableSecrets: [],
    });
    const models = view.providers.find((provider) => provider.id === 'operator')!.capabilities.chat!
      .models;
    expect(models.map((model) => model.id)).toEqual(['gpt-5.6', 'custom:regional']);
    expect(models[0]).toMatchObject({ name: expect.stringContaining('GPT-5.6') });
    expect(view.slots.find((slot) => slot.slot === 'course.outline')!.effective.status).toBe(
      'invalid',
    );
    for (const model of models) {
      expect(() => assertDeploymentModelAuthorized(config, 'operator', model.id)).not.toThrow();
      await expect(
        applyModelSettingsChange(null, {
          kind: 'slots',
          set: { classroom: `operator:${model.id}` },
        }),
      ).resolves.toMatchObject({ slots: { classroom: `operator:${model.id}` } });
    }
  });

  it('offers an empty chat list without authorization and keeps workspace model catalogues', () => {
    deployment({ providers: { operator: { preset: 'openai', apiKey: 'operator-key' } } });
    const view = modelSettingsView({
      config: { providers: { mine: { preset: 'openai', apiKey: 'own-key' } } },
      revision: 1,
      unreadableSecrets: [],
    });
    expect(
      view.providers.find((provider) => provider.id === 'operator')!.capabilities.chat!.models,
    ).toEqual([]);
    expect(
      view.providers.find((provider) => provider.id === 'mine')!.capabilities.chat!.models.length,
    ).toBeGreaterThan(0);
    expect(
      view.presets.find((preset) => preset.id === 'openai')!.capabilities.chat!.models.length,
    ).toBeGreaterThan(0);
  });

  it('offers the union of listed models and deployment primary/fallback models', () => {
    deployment({
      providers: {
        operator: { preset: 'openai', apiKey: 'operator-key', models: ['listed', 'primary'] },
      },
      slots: { llm: { model: 'operator:primary', fallback: 'operator:backup' } },
    });
    const view = modelSettingsView(null);
    expect(view.providers[0].capabilities.chat!.models.map((model) => model.id)).toEqual([
      'listed',
      'primary',
      'backup',
    ]);
  });

  it('shows the tree with effective models, locks and masked keys, and no secrets', () => {
    const view = modelSettingsView({
      config: {
        providers: { mine: { preset: 'openai', apiKey: 'sk-workspace-secret-9876' } },
        slots: { 'course.content': 'mine:gpt-5.6' },
      },
      revision: 3,
      unreadableSecrets: [],
    });
    const json = JSON.stringify(view);
    expect(json).not.toContain('sk-operator-secret');
    expect(json).not.toContain('sk-workspace-secret');
    expect(view.revision).toBe(3);
    expect(view.providers.map(({ capabilities: _capabilities, ...rest }) => rest)).toEqual([
      {
        id: 'operator',
        models: ['gpt-5.6', 'gpt-5.5'],
        preset: 'openai',
        presetName: 'OpenAI',
        presetKind: 'single',
        source: 'deployment',
      },
      {
        id: 'mine',
        preset: 'openai',
        presetName: 'OpenAI',
        presetKind: 'single',
        source: 'workspace',
        key: { set: true, mask: '…9876' },
      },
      {
        id: 'builtin',
        preset: 'builtin',
        presetName: 'Built-in reader',
        presetKind: 'single',
        source: 'deployment',
      },
    ]);
    // Each provider lists the models it serves per capability, for the pickers.
    expect(view.providers[0].capabilities.chat?.models).toContainEqual(
      expect.objectContaining({ id: 'gpt-5.6', name: 'GPT-5.6 Sol' }),
    );
    // With what the registry knows of each model, and the entry that serves it.
    expect(view.providers[0].capabilities.chat?.registryId).toBe('openai');
    expect(
      view.providers[0].capabilities.chat?.models.find((model) => model.id === 'gpt-5.6')
        ?.capabilities,
    ).toMatchObject({ tools: true });
    const slot = (id: string) => view.slots.find((entry) => entry.slot === id)!;
    expect(view.allowUserKeys).toBe(true);
    expect(view).not.toHaveProperty('policy');
    expect(slot('llm')).toMatchObject({
      locked: false,
      source: { kind: 'default' },
      serverDefault: 'operator:gpt-5.6',
      effective: { source: 'default' },
    });
    expect(slot('document')).toMatchObject({
      locked: true,
      source: { kind: 'locked' },
      effective: { status: 'disabled', source: 'locked' },
    });
    expect(slot('course.content.slide')).toMatchObject({
      locked: false,
      source: { kind: 'inherited', from: 'course.content' },
      effective: { status: 'assigned', resolvedAt: 'course.content', modelId: 'gpt-5.6' },
    });
    expect(slot('course.content')).toMatchObject({
      assignment: 'mine:gpt-5.6',
      source: { kind: 'workspace' },
    });
    expect(slot('course.content')).not.toHaveProperty('serverDefault');
    // Unset, web fetch uses the built-in reader, offered as the server default.
    expect(slot('webFetch')).toMatchObject({
      source: { kind: 'default' },
      serverDefault: 'builtin',
      effective: { status: 'assigned', providerId: 'builtin' },
    });
    expect(slot('asr')).toMatchObject({ locked: false, source: { kind: 'unconfigured' } });
    expect(slot('agent.title')).toMatchObject({ configOnly: true });
  });

  it('leaves dormant workspace providers and their assignments out without user keys', () => {
    deployment({
      providers: {
        operator: {
          preset: 'openai',
          apiKey: 'sk-operator-secret-0001',
          models: ['gpt-5.6', 'gpt-5.5'],
        },
      },
      slots: { llm: 'operator:gpt-5.6' },
      allowUserKeys: false,
    });
    const view = modelSettingsView({
      config: {
        providers: { mine: { preset: 'openai', apiKey: 'sk-workspace-secret-9876' } },
        slots: { llm: 'mine:gpt-5.6', 'course.outline': 'operator:gpt-5.5' },
      },
      revision: 2,
      unreadableSecrets: [],
    });
    expect(view.providers.map((provider) => provider.id)).toEqual(['operator', 'builtin']);
    const slot = (id: string) => view.slots.find((entry) => entry.slot === id)!;
    // The dormant llm choice is neither shown nor used: the server default is.
    expect(slot('llm')).not.toHaveProperty('assignment');
    expect(slot('llm')).toMatchObject({ source: { kind: 'default' } });
    // A choice among the deployment's providers stays.
    expect(slot('course.outline')).toMatchObject({
      assignment: 'operator:gpt-5.5',
      source: { kind: 'workspace' },
    });
  });

  it('lists the presets a workspace may add, without deployment-only ones', () => {
    const presets = modelSettingsView(null).presets;
    const ids = presets.map((preset) => preset.id);
    expect(ids).toContain('openai');
    expect(ids).toContain('tavily');
    for (const deploymentOnly of ['bedrock', 'searxng', 'mineru', 'funasr-asr', 'alidocmind']) {
      expect(ids).not.toContain(deploymentOnly);
    }
    const compatible = presets.find((preset) => preset.id === 'openai-compatible')!;
    expect(compatible).toMatchObject({ requiresBaseUrl: true, customEndpoint: true });
    expect(presets.find((preset) => preset.id === 'tavily')).toMatchObject({
      customEndpoint: false,
    });

    deployment({ allowUserKeys: false });
    expect(modelSettingsView(null).presets).toEqual([]);
  });

  it('names no deployment endpoint anywhere in the view', () => {
    deployment({
      providers: {
        operator: {
          preset: 'openai-compatible',
          apiKey: 'sk-operator',
          baseUrl: 'https://gateway.internal.example/v1?token=endpoint-secret',
          models: ['m1', 'm2'],
        },
      },
      slots: { llm: { model: 'operator:m1', fallback: 'operator:m2' } },
    });
    const json = JSON.stringify(modelSettingsView(null));
    expect(json).not.toContain('gateway.internal');
    expect(json).not.toContain('endpoint-secret');
  });

  it("offers an OpenAI-compatible deployment provider's listed models for chat", () => {
    deployment({
      providers: {
        gateway: {
          preset: 'openai-compatible',
          apiKey: 'sk-operator',
          baseUrl: 'https://gateway.example/v1',
          models: ['gpt-5.1', 'gpt-5.4-mini', 'deepseek-v4-flash-0731'],
        },
      },
    });
    const gateway = modelSettingsView(null).providers.find((entry) => entry.id === 'gateway')!;
    expect(gateway).toMatchObject({ source: 'deployment', preset: 'openai-compatible' });
    expect(gateway.capabilities.chat?.models.map((model) => model.id)).toEqual([
      'gpt-5.1',
      'gpt-5.4-mini',
      'deepseek-v4-flash-0731',
    ]);
  });

  it('shows declared windows on chat rows the catalogue does not describe', () => {
    deployment({
      providers: {
        gateway: {
          preset: 'openai-compatible',
          apiKey: 'sk-operator',
          baseUrl: 'https://gateway.example/v1',
          models: ['mystery', 'gpt-5.6'],
          modelContextWindows: { mystery: 1_000_000, 'gpt-5.6': 400_000 },
        },
      },
    });
    const gateway = modelSettingsView(null).providers.find((entry) => entry.id === 'gateway')!;
    const rows = gateway.capabilities.chat?.models ?? [];
    // A row without catalogue metadata shows the declared window; on an
    // endpoint the catalogue does not cover, the declaration also wins a
    // name-colliding catalogue value.
    expect(rows.find((model) => model.id === 'mystery')?.contextWindow).toBe(1_000_000);
    expect(rows.find((model) => model.id === 'gpt-5.6')?.contextWindow).toBe(400_000);
    expect(gateway.modelContextWindows).toEqual({ mystery: 1_000_000, 'gpt-5.6': 400_000 });
  });

  it('keeps the catalogue window on a trusted provider the catalogue covers', () => {
    deployment({
      providers: {
        operator: {
          preset: 'openai',
          apiKey: 'sk-operator-secret-0001',
          models: ['gpt-5.6'],
          modelContextWindows: { 'gpt-5.6': 100_000 },
        },
      },
    });
    const operator = modelSettingsView(null).providers.find((entry) => entry.id === 'operator')!;
    const row = operator.capabilities.chat?.models.find((model) => model.id === 'gpt-5.6');
    expect(row?.contextWindow).not.toBe(100_000);
  });

  it('never shows credentials a stored endpoint carries', () => {
    const view = modelSettingsView({
      config: {
        providers: {
          oc: {
            preset: 'openai-compatible',
            apiKey: 'sk-k',
            baseUrl: 'https://u:hunter2@1.1.1.1/v1',
          },
        },
        slots: { llm: 'oc:m1' },
      },
      revision: 1,
      unreadableSecrets: [],
    });
    expect(JSON.stringify(view)).not.toContain('hunter2');
  });

  it("offers a workspace provider's models only where the calls can reach them", () => {
    const view = modelSettingsView({
      config: {
        providers: {
          mm: { preset: 'openrouter', apiKey: 'sk-k', baseUrl: 'https://1.1.1.1/v1' },
          oc: { preset: 'openai-compatible', apiKey: 'sk-k', baseUrl: 'https://1.1.1.1/v1' },
        },
      },
      revision: 1,
      unreadableSecrets: [],
    });
    const provider = (id: string) => view.providers.find((entry) => entry.id === id)!;
    // Its own endpoint serves chat only.
    expect(Object.keys(provider('mm').capabilities)).toEqual(['chat']);
    // An OpenAI-compatible server's models are the ones the provider lists.
    expect(provider('oc').capabilities.chat?.models).toEqual([]);
  });

  it('neither offers nor accepts a provider the operator switched off', async () => {
    vi.stubEnv('TTS_OPENAI_ENABLED', 'false');
    vi.stubEnv('TTS_MINIMAX_ENABLED', 'false');
    // The switch is read once per module load.
    vi.resetModules();
    const { modelSettingsView, applyModelSettingsChange } =
      await import('@/lib/server/model-config/settings');
    (await import('@/lib/server/model-config/runtime')).setDeploymentConfigForTests({
      layer: null,
      legacy: false,
      notices: [],
    });
    const view = modelSettingsView(null);
    expect(
      view.presets.find((preset) => preset.id === 'openai-tts')?.capabilities.tts,
    ).toBeUndefined();
    // Nor does a plan recommend a capability it no longer offers.
    for (const preset of view.presets) {
      if (!preset.capabilities.tts) expect(preset.recommended).not.toHaveProperty('tts');
    }
    const withProvider = await applyModelSettingsChange(null, {
      kind: 'provider',
      id: 'voice',
      preset: 'openai-tts',
      apiKey: 'sk-k',
    });
    await expect(
      applyModelSettingsChange(withProvider, { kind: 'slots', set: { tts: 'voice' } }),
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNMENT' });
  });

  it('flags a key that no longer opens', () => {
    const view = modelSettingsView({
      config: { providers: { mine: { preset: 'openai' } } },
      revision: 1,
      unreadableSecrets: ['mine'],
    });
    expect(view.providers.find((provider) => provider.id === 'mine')?.key).toEqual({
      set: true,
      unreadable: true,
    });
  });
});

describe('applyModelSettingsChange', () => {
  it('refuses a slot the deployment locks, and every slot below it', async () => {
    await expect(
      applyModelSettingsChange(null, { kind: 'slots', set: { document: 'operator:x' } }),
    ).rejects.toMatchObject({ code: 'SLOT_LOCKED' });
    deployment({
      providers: {
        operator: {
          preset: 'openai',
          apiKey: 'sk-operator-secret-0001',
          models: ['gpt-5.6', 'gpt-5.5'],
        },
      },
      slots: { llm: 'operator:gpt-5.6' },
      lock: ['llm'],
    });
    for (const slot of ['llm', 'course.content', 'course.content.slide', 'agent.title']) {
      await expect(
        applyModelSettingsChange(null, { kind: 'slots', set: { [slot]: null } }),
      ).rejects.toMatchObject({ code: 'SLOT_LOCKED' });
    }
    // Clearing a stale assignment made before the lock is allowed.
    expect(
      await applyModelSettingsChange(
        { slots: { 'course.outline': 'operator:gpt-5.5', asr: null } },
        { kind: 'slots', clear: ['course.outline'] },
      ),
    ).toEqual({ slots: { asr: null } });
    await expect(
      applyModelSettingsChange(null, {
        kind: 'slots',
        set: { 'course.content.slide': 'operator:gpt-5.5' },
      }),
    ).rejects.toMatchObject({
      code: 'SLOT_LOCKED',
      message: 'course.content.slide is fixed by the administrator (with llm)',
    });
    // Other trees stay the workspace's.
    expect(await applyModelSettingsChange(null, { kind: 'slots', set: { asr: null } })).toEqual({
      slots: { asr: null },
    });
    deployment({ lock: 'all' });
    await expect(
      applyModelSettingsChange(null, { kind: 'slots', set: { asr: null } }),
    ).rejects.toMatchObject({ code: 'SLOT_LOCKED' });
  });

  it('lets the workspace replace a server default, and reset it by clearing', async () => {
    const changed = await applyModelSettingsChange(null, {
      kind: 'slots',
      set: { llm: 'operator:gpt-5.5' },
    });
    const view = modelSettingsView({ config: changed, revision: 1, unreadableSecrets: [] });
    expect(view.slots.find((slot) => slot.slot === 'llm')).toMatchObject({
      source: { kind: 'workspace' },
      serverDefault: 'operator:gpt-5.6',
      effective: { modelId: 'gpt-5.5' },
    });
    const reset = await applyModelSettingsChange(changed, { kind: 'slots', clear: ['llm'] });
    expect(reset).toEqual({});
  });

  it('assigns, turns off and clears slots, over deployment providers too', async () => {
    const next = await applyModelSettingsChange(null, {
      kind: 'slots',
      set: { 'course.outline': 'operator:gpt-5.5', asr: null },
    });
    expect(next).toEqual({
      slots: { 'course.outline': 'operator:gpt-5.5', asr: null },
    });
    expect(await applyModelSettingsChange(next, { kind: 'slots', clear: ['asr'] })).toEqual({
      slots: { 'course.outline': 'operator:gpt-5.5' },
    });
  });

  it('refuses a thinking effort on the agent slot, whatever else the change sets', async () => {
    await expect(
      applyModelSettingsChange(null, {
        kind: 'slots',
        set: {
          'course.outline': 'operator:gpt-5.5',
          agent: {
            model: 'operator:gpt-5.5',
            thinking: { mode: 'enabled', effort: 'high' },
          },
        },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_ASSIGNMENT',
      message: expect.stringContaining('slots.agent.thinking.effort'),
    });
    // The same effort on another slot, or no effort on the agent, is saved.
    expect(
      await applyModelSettingsChange(null, {
        kind: 'slots',
        set: {
          classroom: { model: 'operator:gpt-5.5', thinking: { effort: 'high' } },
          agent: { model: 'operator:gpt-5.5', thinking: { mode: 'enabled' } },
        },
      }),
    ).toMatchObject({ slots: { agent: { thinking: { mode: 'enabled' } } } });
  });

  it('refuses an assignment that does not resolve', async () => {
    await expect(
      applyModelSettingsChange(null, { kind: 'slots', set: { tts: 'operator' } }),
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNMENT' });
    await expect(
      applyModelSettingsChange(null, { kind: 'slots', set: { 'course.outline': 'ghost:m' } }),
    ).rejects.toBeInstanceOf(ModelSettingsError);
  });

  it('adds a provider, keeps its key when omitted and removes it when emptied', async () => {
    let config = await applyModelSettingsChange(null, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      apiKey: 'sk-1',
    });
    config = await applyModelSettingsChange(config, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      models: ['gpt-5.6'],
    });
    expect(config.providers?.mine).toEqual({
      preset: 'openai',
      apiKey: 'sk-1',
      models: ['gpt-5.6'],
    });
    config = await applyModelSettingsChange(config, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      apiKey: '',
    });
    expect(config.providers?.mine).toEqual({ preset: 'openai', models: ['gpt-5.6'] });
  });

  it('stores declared windows with the model list, pruned to it', async () => {
    let config = await applyModelSettingsChange(null, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      apiKey: 'sk-1',
    });
    config = await applyModelSettingsChange(config, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      models: ['gpt-5.6', 'mystery'],
      modelContextWindows: { 'gpt-5.6': 100_000, mystery: 1_000_000 },
    });
    expect(config.providers?.mine.modelContextWindows).toEqual({
      'gpt-5.6': 100_000,
      mystery: 1_000_000,
    });
    // Editing the list alone prunes the windows of models it dropped.
    config = await applyModelSettingsChange(config, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      models: ['mystery'],
    });
    expect(config.providers?.mine.modelContextWindows).toEqual({ mystery: 1_000_000 });
    // A window for a model the list does not hold is refused, not stored.
    await expect(
      applyModelSettingsChange(config, {
        kind: 'provider',
        id: 'mine',
        preset: 'openai',
        modelContextWindows: { other: 1_000 },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_PROVIDER',
      message: expect.stringContaining("not in this provider's model list"),
    });
    // Removing the list removes the windows with it.
    config = await applyModelSettingsChange(config, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      models: null,
      modelContextWindows: null,
    });
    expect(config.providers?.mine).toEqual({ preset: 'openai', apiKey: 'sk-1' });
  });

  it('keeps a custom name when editing the provider', async () => {
    const provider = { kind: 'provider', id: 'qa', preset: 'openai-compatible' } as const;
    const saved = await applyModelSettingsChange(null, {
      ...provider,
      name: 'QA Service',
      baseUrl: 'https://1.1.1.1/v1',
    });
    const config = await applyModelSettingsChange(saved, { ...provider, models: ['large'] });
    const view = modelSettingsView({ config, revision: 2, unreadableSecrets: [] });
    expect(view.providers.find((p) => p.id === 'qa')?.name).toBe('QA Service');
  });

  it('stores declared vision flags with the model list, pruned to it, and keeps catalogue precedence in view', async () => {
    let config = await applyModelSettingsChange(null, {
      kind: 'provider',
      id: 'relay',
      preset: 'openai-compatible',
      apiKey: 'sk-1',
      baseUrl: 'https://1.1.1.1/v1',
      models: ['custom-vlm', 'custom-text'],
      modelVision: { 'custom-vlm': true },
    });
    expect(config.providers?.relay.modelVision).toEqual({ 'custom-vlm': true });

    const view = modelSettingsView({ config, revision: 1, unreadableSecrets: [] });
    const relayView = view.providers.find((p) => p.id === 'relay')!;
    expect(relayView.modelVision).toEqual({ 'custom-vlm': true });
    expect(
      relayView.capabilities.chat?.models.find((m) => m.id === 'custom-vlm')?.capabilities?.vision,
    ).toBe(true);
    expect(
      relayView.capabilities.chat?.models.find((m) => m.id === 'custom-text')?.capabilities?.vision,
    ).toBeUndefined();

    // Dropping a model from the list prunes its vision flag.
    config = await applyModelSettingsChange(config, {
      kind: 'provider',
      id: 'relay',
      preset: 'openai-compatible',
      models: ['custom-text'],
    });
    expect(config.providers?.relay.modelVision).toBeUndefined();

    // A vision flag for a model not in the list is refused.
    await expect(
      applyModelSettingsChange(config, {
        kind: 'provider',
        id: 'relay',
        preset: 'openai-compatible',
        modelVision: { other: true },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_PROVIDER',
      message: expect.stringContaining("not in this provider's model list"),
    });

    // Catalogue vision: false still wins on a trusted provider in the view.
    const trusted = await applyModelSettingsChange(null, {
      kind: 'provider',
      id: 'ac',
      preset: 'openrouter',
      apiKey: 'sk-1',
      models: ['deepseek/deepseek-v4-pro'],
      modelVision: { 'deepseek/deepseek-v4-pro': true },
    });
    const trustedView = modelSettingsView({
      config: trusted,
      revision: 1,
      unreadableSecrets: [],
    }).providers.find((p) => p.id === 'ac')!;
    expect(
      trustedView.capabilities.chat?.models.find((m) => m.id === 'deepseek/deepseek-v4-pro')
        ?.capabilities?.vision,
    ).toBe(false);
  });

  it('keeps workspace providers out of what only the deployment may set', async () => {
    for (const [provider, message] of [
      [{ id: 'operator', preset: 'openai' }, /deployment declares this provider id/],
      [
        { id: 'l', preset: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1' },
        /Local\/private/,
      ],
      [{ id: 'z', preset: 'openai-compatible' }, /needs a base URL/],
      [{ id: 'c', preset: 'funasr-asr' }, /server's own network/],
      [{ id: 'o', preset: 'ollama' }, /needs a base URL/],
      [
        { id: 'u', preset: 'openai-compatible', baseUrl: 'https://user:pw@1.1.1.1/v1' },
        /not in the base URL/,
      ],
      [{ id: 'a', preset: 'alidocmind', apiKey: 'k' }, /key pair/],
      [{ id: 'bad_id', preset: 'openai', apiKey: 'sk-k' }, /lowercase letters/],
      [{ id: '__proto__', preset: 'openai', apiKey: 'sk-k' }, /lowercase letters/],
    ] as const) {
      await expect(
        applyModelSettingsChange(null, { kind: 'provider', ...provider }),
      ).rejects.toThrow(message);
    }
  });

  it('keeps custom endpoints to chat: media, search and document services use the preset', async () => {
    for (const provider of [
      { id: 's', preset: 'searxng', baseUrl: 'https://searx.example' },
      { id: 't', preset: 'tavily', apiKey: 'k', baseUrl: 'https://search.example' },
    ]) {
      await expect(
        applyModelSettingsChange(null, { kind: 'provider', ...provider }),
      ).rejects.toThrow(/can only be configured by the deployment/);
    }
    const plan = await applyModelSettingsChange(null, {
      kind: 'provider',
      id: 'mm',
      preset: 'openrouter',
      apiKey: 'k',
      baseUrl: 'https://1.1.1.1/v1',
    });
    await expect(
      applyModelSettingsChange(plan, {
        kind: 'slots',
        set: { 'course.content': 'mm:minimax/minimax-m2' },
      }),
    ).resolves.toBeTruthy();
    await expect(
      applyModelSettingsChange(plan, { kind: 'slots', set: { tts: 'mm:speech-2.8-turbo' } }),
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNMENT' });
  });

  it('refuses providers when the deployment policy does not allow them', async () => {
    deployment({ allowUserKeys: false });
    await expect(
      applyModelSettingsChange(null, { kind: 'provider', id: 'mine', preset: 'openai' }),
    ).rejects.toMatchObject({ code: 'PROVIDERS_NOT_ALLOWED' });
  });

  it('refuses an assignment to a kept workspace provider once the policy forbids them', async () => {
    const kept = {
      providers: { mine: { preset: 'openai', apiKey: 'sk-mine-0000000000' } },
      slots: { 'course.outline': 'mine:gpt-5.6' },
    };
    deployment({ allowUserKeys: false });
    await expect(
      applyModelSettingsChange(kept, { kind: 'slots', set: { llm: 'mine:gpt-5.6' } }),
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNMENT' });
    // A dormant assignment is not checked, even on a provider switched off since.
    vi.stubEnv('TAVILY_ENABLED', 'false');
    vi.resetModules();
    const fresh = await import('@/lib/server/model-config/settings');
    (await import('@/lib/server/model-config/runtime')).setDeploymentConfigForTests({
      layer: { source: 'deployment', config: { allowUserKeys: false } },
      legacy: false,
      notices: [],
    });
    const dormantSearch = {
      providers: { tv: { preset: 'tavily', apiKey: 'tvly-kept-000000' } },
      slots: { webSearch: 'tv' },
    };
    await expect(
      fresh.applyModelSettingsChange(dormantSearch, { kind: 'slots', set: { asr: null } }),
    ).resolves.toMatchObject({ slots: { webSearch: 'tv', asr: null } });
    // Other edits still save, leaving the dormant assignment as it is.
    await expect(
      applyModelSettingsChange(kept, { kind: 'slots', set: { asr: null } }),
    ).resolves.toMatchObject({ slots: { 'course.outline': 'mine:gpt-5.6', asr: null } });
  });

  it('drops the assignments a provider can no longer serve once its key is removed', async () => {
    const current = {
      providers: {
        plan: { preset: 'openrouter', apiKey: 'sk-plan-key-0001' },
        local: { preset: 'ollama', baseUrl: 'https://1.1.1.1/v1', models: ['llama4'] },
      },
      slots: {
        classroom: 'plan:deepseek/deepseek-v4-pro',
        'course.outline': { model: 'operator:gpt-5.6', fallback: 'plan:deepseek/deepseek-v4-pro' },
        'agent.title': 'local:llama4',
        asr: null,
      },
    };
    // A new key keeps them.
    await expect(
      applyModelSettingsChange(current, {
        kind: 'provider',
        id: 'plan',
        preset: 'openrouter',
        apiKey: 'sk-plan-key-0002',
      }),
    ).resolves.toMatchObject({ slots: current.slots });
    // No key: the slots that used the plan follow their parents again.
    const next = await applyModelSettingsChange(current, {
      kind: 'provider',
      id: 'plan',
      preset: 'openrouter',
      apiKey: '',
    });
    expect(next.providers?.plan).toEqual({ preset: 'openrouter' });
    expect(next.slots).toEqual({ 'agent.title': 'local:llama4', asr: null });
    // A provider that needs no key keeps what it serves.
    const keyless = await applyModelSettingsChange(next, {
      kind: 'provider',
      id: 'local',
      preset: 'ollama',
      apiKey: '',
    });
    expect(keyless.slots).toEqual({ 'agent.title': 'local:llama4', asr: null });
  });

  it('drops the assignments of a removed provider', async () => {
    const next = await applyModelSettingsChange(
      {
        providers: { mine: { preset: 'openai', apiKey: 'k' } },
        slots: {
          classroom: 'mine:gpt-5.6',
          'course.outline': { model: 'operator:gpt-5.6', fallback: 'mine:gpt-5.6' },
          asr: null,
        },
      },
      { kind: 'remove-provider', id: 'mine' },
    );
    expect(next).toEqual({ slots: { asr: null } });
  });
});

describe('settings a workspace saved before AI image and video generation were removed', () => {
  beforeEach(() => deployment({}));

  const before = {
    providers: {
      plan: { preset: 'openrouter', apiKey: 'sk-or', unsupportedCapabilities: ['video'] },
      voice: { preset: 'minimax-tts', apiKey: 'sk-voice' },
      sd: { preset: 'seedream', apiKey: 'sk-img' },
    },
    slots: {
      llm: 'plan:deepseek/deepseek-v4-pro',
      image: 'plan:image-01',
      video: 'sd:old-model',
    },
  } as unknown as Parameters<typeof applyModelSettingsChange>[0];

  it('drops the image and video assignments with any change, and keeps the rest', async () => {
    const next = await applyModelSettingsChange(before, {
      kind: 'slots',
      set: { tts: 'voice:speech-2.8-hd' },
    });
    expect(next.slots).toEqual({
      llm: 'plan:deepseek/deepseek-v4-pro',
      tts: 'voice:speech-2.8-hd',
    });
    expect(next.providers?.plan?.preset).toBe('openrouter');
  });

  it('lets the image and video slots be cleared, but not set', async () => {
    const cleared = await applyModelSettingsChange(before, { kind: 'slots', clear: ['image'] });
    expect(cleared.slots).toEqual({ llm: 'plan:deepseek/deepseek-v4-pro' });
    await expect(
      applyModelSettingsChange(before, { kind: 'slots', set: { image: 'plan:image-01' } } as never),
    ).rejects.toMatchObject({ code: 'UNKNOWN_SLOT' });
  });

  it('still shows the view and resolves the remaining slots', () => {
    const view = modelSettingsView({ config: before!, revision: 1, unreadableSecrets: [] });
    expect(view.slots.map((slot) => slot.slot)).not.toContain('image');
    expect(view.slots.find((slot) => slot.slot === 'llm')?.effective).toMatchObject({
      status: 'assigned',
      providerId: 'plan',
    });
  });
});
