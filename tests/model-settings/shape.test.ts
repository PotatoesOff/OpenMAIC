import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelConfigLayer } from '@/lib/server/model-config/resolve-slot';
import { setDeploymentConfigForTests } from '@/lib/server/model-config/runtime';
import { modelSettingsView } from '@/lib/server/model-config/settings';
import {
  canAddService,
  narrationVoicesManageable,
  canChangeDefaultModel,
  canResetToServerDefault,
  capabilityEditable,
  settingsSections,
  settingsShape,
  slotEditable,
} from '@/lib/model-settings/shape';
import type { ModelSettingsView } from '@/lib/model-settings/client';

// The views come from the real settings service over a deployment layer, so
// the shape is derived from what the server would answer.
const providers = {
  operator: { preset: 'openai', apiKey: 'sk-operator-secret-0001' },
  voice: { preset: 'minimax-tts', apiKey: 'sk-operator-secret-0002' },
};

function viewFor(config: ModelConfigLayer['config'] | null): ModelSettingsView {
  setDeploymentConfigForTests({
    layer: config ? { source: 'deployment', config } : null,
    legacy: false,
    notices: [],
  });
  return modelSettingsView(null);
}

const slot = (view: ModelSettingsView, id: string) =>
  view.slots.find((entry) => entry.slot === id)!;

beforeEach(() => vi.stubEnv('ALLOW_LOCAL_NETWORKS', ''));
afterEach(() => {
  setDeploymentConfigForTests();
  vi.unstubAllEnvs();
});

describe('settingsShape', () => {
  it('is "set it up yourself" with nothing configured, and with server defaults', () => {
    for (const config of [null, { providers, slots: { llm: 'operator:gpt-5.6' } }]) {
      const view = viewFor(config);
      expect(settingsShape(view)).toBe('yourself');
      const sections = settingsSections(view);
      expect(sections.modelServices).toEqual([
        'chat',
        'tts',
        'asr',
        'document',
        'webFetch',
        'webSearch',
      ]);
    }
  });

  it('is "choose a model" without user keys: only the map', () => {
    const view = viewFor({
      providers,
      slots: { llm: 'operator:gpt-5.6', document: null },
      allowUserKeys: false,
      lock: ['document'],
    });
    expect(settingsShape(view)).toBe('choose');
    expect(settingsSections(view)).toEqual({
      shape: 'choose',
      modelServices: [],
    });
    expect(canAddService(view, 'chat')).toBe(false);
    // The deployment's providers are still there to choose among.
    expect(slotEditable(slot(view, 'llm'))).toBe(true);
    expect(slotEditable(slot(view, 'document'))).toBe(false);
  });

  it('is "configured by the administrator" when every slot is locked', () => {
    const view = viewFor({ providers, slots: { llm: 'operator:gpt-5.6' }, lock: 'all' });
    expect(settingsShape(view)).toBe('admin');
    expect(settingsSections(view)).toEqual({
      shape: 'admin',
      modelServices: [],
    });
    // Unwritten roots resolve to nothing, and are shown so.
    expect(slot(view, 'asr')).toMatchObject({
      locked: true,
      effective: { status: 'unassigned' },
    });
  });

  it('is "configured by the administrator" whatever allowUserKeys says once all is locked', () => {
    const view = viewFor({ lock: 'all', allowUserKeys: true });
    expect(settingsShape(view)).toBe('admin');
  });
});

describe('a mixed deployment (llm locked, user keys allowed)', () => {
  const config = {
    providers,
    slots: { llm: 'operator:gpt-5.6' },
    lock: ['llm'],
  } satisfies ModelConfigLayer['config'];

  it('locks the whole language model tree, children included', () => {
    const view = viewFor(config);
    for (const id of ['llm', 'course.outline', 'course.content.slide', 'agent', 'classroom']) {
      expect(slotEditable(slot(view, id))).toBe(false);
    }
    expect(capabilityEditable(view, 'chat')).toBe(false);
    expect(capabilityEditable(view, 'tts')).toBe(true);
  });

  it('offers adding a service only where a slot can still be set', () => {
    const view = viewFor(config);
    expect(canAddService(view, 'chat')).toBe(false);
    expect(canAddService(view, 'tts')).toBe(true);
    expect(settingsSections(view).modelServices).not.toContain('chat');
    expect(settingsSections(view).modelServices).toContain('tts');
  });
});

describe('canResetToServerDefault', () => {
  it('offers the reset only once the workspace replaced a default on the slot itself', () => {
    setDeploymentConfigForTests({
      layer: {
        source: 'deployment',
        config: { providers, slots: { llm: 'operator:gpt-5.6' } },
      },
      legacy: false,
      notices: [],
    });
    const untouched = modelSettingsView(null);
    expect(canResetToServerDefault(slot(untouched, 'llm'))).toBe(false);
    const changed = modelSettingsView({
      config: { slots: { llm: 'operator:gpt-5.5', 'course.outline': null } },
      revision: 1,
      unreadableSecrets: [],
    });
    expect(canResetToServerDefault(slot(changed, 'llm'))).toBe(true);
    // No default on the outline itself: it follows its parent instead.
    expect(canResetToServerDefault(slot(changed, 'course.outline'))).toBe(false);
  });
});

describe('canChangeDefaultModel', () => {
  it('holds while llm is not locked and some provider serves chat', () => {
    expect(canChangeDefaultModel(viewFor({ providers, slots: { llm: 'operator:gpt-5.6' } }))).toBe(
      true,
    );
    expect(
      canChangeDefaultModel(
        viewFor({ providers, slots: { llm: 'operator:gpt-5.6' }, allowUserKeys: false }),
      ),
    ).toBe(true);
  });

  it('fails when llm is locked, everything is locked, or nothing offers a language model', () => {
    const fixed = { providers, slots: { llm: 'operator:gpt-5.6' } };
    expect(canChangeDefaultModel(viewFor({ ...fixed, lock: ['llm'] }))).toBe(false);
    expect(canChangeDefaultModel(viewFor({ ...fixed, lock: 'all' }))).toBe(false);
    expect(
      canChangeDefaultModel(viewFor({ providers: { tts: { preset: 'qwen-tts', apiKey: 'k' } } })),
    ).toBe(false);
    expect(canChangeDefaultModel(viewFor({}))).toBe(false);
  });
});

describe('narration voices', () => {
  const qwen = { preset: 'qwen-tts', apiKey: 'sk-operator-secret-0003' };

  it('keeps the Text-to-Speech tab for user voices while a slot can be set', () => {
    const view = viewFor({
      providers: { ...providers, qwen },
      slots: { llm: 'operator:gpt-5.6', tts: 'qwen:qwen3-tts-flash' },
      allowUserKeys: false,
    });
    expect(narrationVoicesManageable(view)).toBe(true);
    expect(settingsSections(view).modelServices).toEqual(['tts']);
  });

  it('hides Model Services when everything is locked, user voices included', () => {
    const view = viewFor({
      providers: { ...providers, qwen },
      slots: { llm: 'operator:gpt-5.6', tts: 'qwen:qwen3-tts-flash' },
      lock: 'all',
    });
    expect(narrationVoicesManageable(view)).toBe(true);
    expect(settingsSections(view).modelServices).toEqual([]);
  });

  it('does not for narration without user voices', () => {
    const view = viewFor({
      providers,
      slots: { llm: 'operator:gpt-5.6', tts: 'voice:speech-2.8-turbo' },
      lock: 'all',
    });
    expect(narrationVoicesManageable(view)).toBe(false);
    expect(settingsSections(view).modelServices).toEqual([]);
  });
});

describe('reset to server default', () => {
  it('is not offered when the workspace value says the same as the default', () => {
    setDeploymentConfigForTests({
      layer: {
        source: 'deployment',
        config: {
          providers,
          slots: { llm: { model: 'operator:gpt-5.6', thinking: { enabled: false } } },
        },
      },
      legacy: false,
      notices: [],
    });
    const same = modelSettingsView({
      config: {
        slots: { llm: { thinking: { enabled: false }, model: 'operator:gpt-5.6' } },
      },
      revision: 1,
      unreadableSecrets: [],
    });
    expect(canResetToServerDefault(slot(same, 'llm'))).toBe(false);
    const different = modelSettingsView({
      config: { slots: { llm: 'operator:gpt-5.6' } },
      revision: 1,
      unreadableSecrets: [],
    });
    // Same model, but the default turns thinking off: a difference.
    expect(canResetToServerDefault(slot(different, 'llm'))).toBe(true);
  });
});
