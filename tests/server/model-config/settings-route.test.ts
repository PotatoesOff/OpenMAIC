import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnerAuthMethod } from '@/lib/server/identity/types';
import { callModelSettings } from '@/tests/helpers/model-settings-handlers';

const accountModels = vi.hoisted(() => vi.fn(async () => []));
vi.mock('@/lib/server/chatgpt-plan/model', () => ({ listChatGPTPlanModels: accountModels }));

/**
 * The settings on the real handlers and the import on its real route, with the
 * owner seam and an in-memory PostgreSQL: a workspace reads and edits its own settings, keys never come
 * back, locks and revisions hold, and what it saves is what its calls use.
 */

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }
  on() {}

  async end() {
    await this.db.close();
  }
}

const sessionMethod: OwnerAuthMethod = {
  name: 'test-session',
  authenticate: async (req) => {
    const user = req.headers.get('x-test-session');
    if (!user) return { status: 'not-applicable' };
    if (user === 'bad') return { status: 'invalid', reason: 'unknown session' };
    return {
      status: 'authenticated',
      principal: {
        ownerId: `user:${user}`,
        kind: 'user',
        roles: new Set(),
        assurance: 'verified',
      },
    };
  },
};

const SECRET = 'sk-alice-workspace-secret-4321';

describe('model settings', () => {
  let pool: PGlitePool;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://model-config-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('PERSISTENCE_SHARED_OWNER_ID', '');
    vi.stubEnv('ACCESS_CODE', '');
    vi.stubEnv('OPENMAIC_SECRET_KEY', 'route-test-instance-secret');
    vi.stubEnv('ALLOW_LOCAL_NETWORKS', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const { configureOwnerAuthentication } = await import('@/lib/server/identity');
    configureOwnerAuthentication({ methods: [sessionMethod] });
    const { resetInstanceKeyForTests } = await import('@/lib/server/secret-box');
    resetInstanceKeyForTests();
    (await import('@/lib/server/model-config/runtime')).setDeploymentConfigForTests({
      layer: {
        source: 'deployment',
        config: {
          providers: {
            operator: {
              preset: 'openai',
              apiKey: 'sk-operator',
              models: ['gpt-5.6', 'gpt-5.5'],
            },
          },
          slots: { document: null },
          lock: ['document'],
        },
      },
      legacy: false,
      notices: [],
    });
  });

  afterEach(async () => {
    const { resetOwnerAuthenticationForTests } = await import('@/lib/server/identity/registry');
    resetOwnerAuthenticationForTests();
    (await import('@/lib/server/model-config/runtime')).setDeploymentConfigForTests();
    await pool.end();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const get = (user: string) => callModelSettings('getModelSettings', { ownerId: `user:${user}` });

  /** Apply a change; answers the settings after it, or the refusal. */
  async function put(user: string, expectedSeq: number, change: unknown) {
    const ownerId = `user:${user}`;
    const body = { expectedSeq, change };
    const response = await callModelSettings('updateModelSettings', { ownerId, body });
    return response.status === 202 ? get(user) : response;
  }

  it('reads and edits the workspace settings, keeping keys out of every answer', async () => {
    const initial = await (await get('alice')).json();
    expect(initial.seq).toBe(0);
    expect(initial.allowUserKeys).toBe(true);
    expect(initial).not.toHaveProperty('policy');

    let response = await put('alice', 0, {
      kind: 'provider',
      id: 'mine',
      preset: 'openai',
      apiKey: SECRET,
    });
    expect(response.status).toBe(200);
    let view = await response.json();
    expect(JSON.stringify(view)).not.toContain(SECRET);
    expect(view.seq).toBe(1);
    expect(view.providers).toContainEqual({
      capabilities: expect.any(Object),
      id: 'mine',
      preset: 'openai',
      presetName: 'OpenAI',
      presetKind: 'single',
      source: 'workspace',
      key: { set: true, mask: '…4321' },
    });

    response = await put('alice', 1, { kind: 'slots', set: { llm: 'mine:gpt-5.6' } });
    view = await response.json();
    expect(
      view.slots.find((slot: { slot: string }) => slot.slot === 'classroom').effective,
    ).toMatchObject({
      status: 'assigned',
      source: 'workspace',
      resolvedAt: 'llm',
      modelId: 'gpt-5.6',
    });

    // Stored sealed: neither column holds the key in plain text.
    const rows = await pool.query(
      'SELECT config::text AS c, secrets::text AS s FROM workspace_model_config',
    );
    expect(JSON.stringify(rows)).not.toContain(SECRET);

    // What the workspace saved is what its calls use.
    const { resolveModel } = await import('@/lib/server/resolve-model');
    const resolved = await resolveModel({ stage: 'quiz-grade', workspaceId: 'user:alice' });
    expect(resolved).toMatchObject({ providerId: 'openai', modelId: 'gpt-5.6', apiKey: SECRET });
  });

  it('keeps each workspace to its own settings', async () => {
    await put('alice', 0, { kind: 'slots', set: { asr: null } });
    const bob = await (await get('bob')).json();
    expect(bob.seq).toBe(0);
    expect(
      bob.slots.find((slot: { slot: string }) => slot.slot === 'asr').assignment,
    ).toBeUndefined();
  });

  it('refuses stale revisions and locked slots', async () => {
    await put('alice', 0, { kind: 'slots', set: { asr: null } });
    const stale = await put('alice', 0, { kind: 'slots', set: { tts: null } });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('CONFLICT');
    const locked = await put('alice', 1, { kind: 'slots', set: { document: 'operator:x' } });
    expect(locked.status).toBe(409);
    expect((await locked.json()).error.code).toBe('SLOT_LOCKED');
    // A slot below a locked one is fixed with it.
    (await import('@/lib/server/model-config/runtime')).setDeploymentConfigForTests({
      layer: {
        source: 'deployment',
        config: {
          providers: {
            operator: {
              preset: 'openai',
              apiKey: 'sk-operator',
              models: ['gpt-5.6', 'gpt-5.5'],
            },
          },
          slots: { llm: 'operator:gpt-5.6' },
          lock: ['llm'],
        },
      },
      legacy: false,
      notices: [],
    });
    const below = await put('alice', 1, {
      kind: 'slots',
      set: { 'course.content.slide': 'operator:gpt-5.5' },
    });
    expect(below.status).toBe(409);
    expect((await below.json()).error.code).toBe('SLOT_LOCKED');
  });

  it('refuses a thinking effort on the agent slot, and drops the one it inherits', async () => {
    const refused = await put('alice', 0, {
      kind: 'slots',
      set: { agent: { model: 'operator:gpt-5.5', thinking: { effort: 'high' } } },
    });
    expect(refused.status).toBe(400);
    const error = (await refused.json()).error;
    expect(error.code).toBe('INVALID_ASSIGNMENT');
    expect(error.message).toContain('the agent slot cannot set a thinking effort');
    expect((await get('alice')).status).toBe(200);
    expect((await (await get('alice')).json()).seq).toBe(0);

    // On/off without an effort is fine on the agent itself.
    const toggled = await put('alice', 0, {
      kind: 'slots',
      set: { agent: { model: 'operator:gpt-5.5', thinking: { mode: 'disabled' } } },
    });
    expect(toggled.status).toBe(200);

    // A level picked for the default model is saved, and the agent that
    // follows it runs without the effort.
    const saved = await put('alice', 1, {
      kind: 'slots',
      set: {
        llm: { model: 'operator:gpt-5.5', thinking: { mode: 'enabled', effort: 'max' } },
      },
      clear: ['agent'],
    });
    expect(saved.status).toBe(200);
    const { resolveAgentDriverModel } =
      await import('@/lib/server/agent-runtime/agent-driver-model');
    const driver = await resolveAgentDriverModel('user:alice');
    expect(driver.connection).toMatchObject({
      modelId: 'gpt-5.5',
      thinkingConfig: { mode: 'enabled' },
    });
  });

  it('refuses a model of the deployment that it does not authorize', async () => {
    const { ModelAuthorizationError } =
      await import('@/lib/server/model-config/model-authorization');
    const slots = {
      llm: 'openai',
      tts: 'openai-tts',
      asr: 'openai-whisper',
    };
    (await import('@/lib/server/model-config/runtime')).setDeploymentConfigForTests({
      layer: {
        source: 'deployment',
        config: {
          providers: Object.fromEntries(
            Object.values(slots).map((preset) => [
              preset,
              { preset, apiKey: 'server', models: ['allowed'] },
            ]),
          ),
        },
      },
      legacy: false,
      notices: [],
    });
    let seq = 0;
    for (const [slot, provider] of Object.entries(slots)) {
      const set = (model: string) => ({ kind: 'slots', set: { [slot]: `${provider}:${model}` } });
      const refused = await put('alice', seq, set('unlisted'));
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({
        error: { code: 'PROVIDER_DISABLED', message: new ModelAuthorizationError().message },
      });
      const saved = await put('alice', seq, set('allowed'));
      expect(saved.status).toBe(200);
      seq += 1;
      expect((await saved.json()).seq).toBe(seq);
    }
  });
});
