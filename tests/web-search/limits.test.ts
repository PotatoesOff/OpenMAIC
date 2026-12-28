import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ proxyFetch: vi.fn(), callLLM: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/proxy-fetch', () => ({ proxyFetch: mocks.proxyFetch }));
vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM }));

import { buildWebSearchTool } from '@/lib/server/agent-runtime/web-search';
import type { WebSearchProviderId } from '@/lib/web-search/types';

const STOP = /Do not call web_search again before the user's next message/;

const search = (providerId: WebSearchProviderId) =>
  buildWebSearchTool({
    providerId,
    apiKey: 'test-key',
    ...(providerId === 'searxng' ? { baseUrl: 'https://search.example.com' } : {}),
  }).execute('call_1', { query: 'tides' } as never, undefined);

const PROVIDERS: WebSearchProviderId[] = [
  'tavily',
  'exa',
  'firecrawl',
  'jina',
  'brave',
  'searxng',
  'bocha',
  'baidu',
  'kimi',
  'deepseek',
];

describe('web_search when the provider refuses for a limit', () => {
  beforeEach(() => {
    mocks.proxyFetch.mockReset();
    mocks.callLLM.mockReset();
  });

  // The body has no 429 in it: only the status says what it is.
  it.each(PROVIDERS)('%s: HTTP 429 tells the model to stop searching', async (providerId) => {
    mocks.proxyFetch.mockImplementation(async () =>
      Response.json({ code: 'RateLimitExceeded', message: 'Too many requests' }, { status: 429 }),
    );
    await expect(search(providerId)).rejects.toThrow(STOP);
  });

  it.each(PROVIDERS)('%s: another failure is left as it is', async (providerId) => {
    mocks.proxyFetch.mockImplementation(async () => new Response('id 429', { status: 500 }));
    const failure = await search(providerId).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toMatch(STOP);
  });

  it.each<[WebSearchProviderId, string, number, unknown]>([
    ['bocha', 'rate limit', 200, { code: '429', message: 'Too many requests' }],
    ['bocha', 'balance', 403, { code: '403', message: 'You do not have enough money' }],
    ['tavily', 'plan limit', 432, { detail: { error: 'plan limit' } }],
    ['tavily', 'pay-as-you-go limit', 433, { detail: { error: 'paygo limit' } }],
    ['exa', 'credit', 402, { tag: 'NO_MORE_CREDITS' }],
  ])('%s: its own way to report the %s', async (providerId, _limit, status, body) => {
    mocks.proxyFetch.mockImplementation(async () => Response.json(body, { status }));
    await expect(search(providerId)).rejects.toThrow(STOP);
  });
});
