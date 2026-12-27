import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnerAuthMethod } from '@/lib/server/identity/types';

/**
 * The server resolver on the owner seam and an in-memory PostgreSQL: custom
 * agents are resolved for their owner alone. The commands:
 * `tests/kernel/server/agents.pg.test.ts`.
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
    return {
      status: 'authenticated',
      principal: { ownerId: `user:${user}`, kind: 'user', roles: new Set(), assurance: 'verified' },
    };
  },
};

function agent(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Agent ${id}`,
    role: 'student',
    persona: 'Asks good questions.',
    avatar: '/avatars/curious.png',
    color: '#ec4899',
    allowedActions: ['wb_open'],
    priority: 5,
    ...extra,
  };
}

describe('custom agents on the server', () => {
  let pool: PGlitePool;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://agents-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('PERSISTENCE_SHARED_OWNER_ID', '');
    vi.stubEnv('ACCESS_CODE', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const { configureOwnerAuthentication } = await import('@/lib/server/identity');
    configureOwnerAuthentication({ methods: [sessionMethod] });
  });

  afterEach(async () => {
    const { resetOwnerAuthenticationForTests } = await import('@/lib/server/identity/registry');
    resetOwnerAuthenticationForTests();
    await pool.end();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function create(user: string, body: object) {
    const { createOwnerAgent, ensureOwnerAgentSchema } = await import('@/lib/server/agents/store');
    await ensureOwnerAgentSchema(pool as never);
    await createOwnerAgent(pool as never, `user:${user}`, body as never);
  }

  describe('the server resolver', () => {
    it('resolves built-in and custom ids in order, and names every unknown one', async () => {
      await create('alice', agent('tutor'));
      const { resolveAgentsForOwner, listAgentsForOwner, UnknownAgentsError } =
        await import('@/lib/server/agents/registry');

      const resolved = await resolveAgentsForOwner('user:alice', ['tutor', 'default-1']);
      expect(resolved.map((a) => [a.id, a.isDefault])).toEqual([
        ['tutor', false],
        ['default-1', true],
      ]);
      expect(resolved[0]!.createdAt).toBeInstanceOf(Date);

      const refusal = resolveAgentsForOwner('user:bob', ['default-2', 'tutor', 'ghost']);
      await expect(refusal).rejects.toBeInstanceOf(UnknownAgentsError);
      await expect(refusal).rejects.toMatchObject({
        code: 'UNKNOWN_AGENTS',
        agentIds: ['tutor', 'ghost'],
      });

      expect((await listAgentsForOwner('user:alice')).map((a) => a.id)).toEqual([
        'default-1',
        'default-2',
        'default-3',
        'default-4',
        'default-5',
        'default-6',
        'tutor',
      ]);
    });

    it('resolves built-in ids without the database', async () => {
      const { resolveAgentsForOwner } = await import('@/lib/server/agents/registry');
      const query = vi.spyOn(pool, 'query');
      const resolved = await resolveAgentsForOwner('user:alice', ['default-3']);
      expect(resolved.map((a) => a.id)).toEqual(['default-3']);
      expect(query).not.toHaveBeenCalled();
    });
  });
});
