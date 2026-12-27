import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_RESEARCH_TOPICS,
  parsePlannedTopics,
  research,
  RESEARCH_RESULTS_PER_TOPIC,
} from '@/lib/server/generation/steps/research';
import type { WebSearchConfig } from '@/lib/server/web-search-config';
import { ServiceCallRefusedError } from '@/lib/server/service-calls/refusal';
import { SEARCH_QUERY_REWRITE_EXCERPT_LENGTH } from '@/lib/server/search-query-builder';

import { fakeModel, testLogger } from './helpers';

const mocks = vi.hoisted(() => ({
  searchWeb: vi.fn(),
  callLLM: vi.fn(),
}));

vi.mock('@/lib/web-search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/web-search')>()),
  searchWeb: mocks.searchWeb,
}));
vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM }));

const config = { providerId: 'firecrawl', apiKey: 'search-key' } as WebSearchConfig;

/** The search result for a query: one page named after it. */
const resultFor = (query: string) => ({
  answer: '',
  sources: [
    {
      title: `Page about ${query}`,
      url: `https://example.com/${encodeURIComponent(query)}`,
      content: `${query} explained. `.repeat(50),
      score: 1,
    },
  ],
  query,
  responseTime: 0.2,
});

const plan = (topics: Array<{ question: string; query: string }>) => JSON.stringify({ topics });

/** callLLM answers by prompt: the plan, then notes for each question. */
function modelAnswers(planText: string) {
  mocks.callLLM.mockImplementation(async (params: { messages: Array<{ content: string }> }) => {
    const system = params.messages[0]!.content;
    if (system.includes('Web Research Planner')) return { text: planText };
    const question = /## Research Question\n\n(.+)/.exec(params.messages[1]!.content)?.[1];
    return { text: `Notes on ${question} [1]` };
  });
}

describe('research step', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    mocks.searchWeb.mockReset();
    mocks.searchWeb.mockImplementation(async ({ query }: { query: string }) => resultFor(query));
    mocks.callLLM.mockReset();
  });

  it('searches the raw requirement, with the pages, without a research model', async () => {
    const result = await research(
      { query: 'Teach fractions', pdfText: 'Chapter 1', config },
      { log: testLogger() },
    );
    expect(mocks.callLLM).not.toHaveBeenCalled();
    expect(mocks.searchWeb).toHaveBeenCalledTimes(1);
    expect(mocks.searchWeb).toHaveBeenCalledWith({
      ...config,
      query: 'Teach fractions',
      maxResults: RESEARCH_RESULTS_PER_TOPIC,
      fullContent: true,
    });
    expect(result.topics).toHaveLength(1);
    expect(result.topics![0]!.digest).toBeUndefined();
    // The page itself reaches the outline, far past the old 200 characters.
    expect(result.context).toContain('Teach fractions explained.');
    expect(result.context.length).toBeGreaterThan(500);
  });

  it('splits the request into sub-questions, searched and summarized side by side', async () => {
    modelAnswers(
      plan([
        { question: 'What is a limit?', query: 'limit of a function intuition' },
        { question: 'How do one-sided limits work?', query: 'one-sided limits examples' },
        { question: 'When does a limit not exist?', query: 'limit does not exist cases' },
      ]),
    );
    let running = 0;
    let most = 0;
    mocks.searchWeb.mockImplementation(async ({ query }: { query: string }) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
      return resultFor(query);
    });

    const result = await research(
      { query: 'Teach me limits', config, rewriteModel: fakeModel({ serverManaged: true }) },
      { log: testLogger() },
    );

    expect(mocks.searchWeb).toHaveBeenCalledTimes(3);
    expect(most).toBe(3);
    expect(result.topics!.map((topic) => topic.question)).toEqual([
      'What is a limit?',
      'How do one-sided limits work?',
      'When does a limit not exist?',
    ]);
    expect(result.topics!.map((topic) => topic.digest)).toEqual([
      'Notes on What is a limit? [1]',
      'Notes on How do one-sided limits work? [1]',
      'Notes on When does a limit not exist? [1]',
    ]);
    expect(result.sources).toHaveLength(3);
    expect(result.context).toContain('## When does a limit not exist?');
    expect(result.context).toContain('Notes on What is a limit? [1]');
  });

  it('gives the planner only an excerpt of the material', async () => {
    modelAnswers(plan([{ question: 'Fractions', query: 'fractions' }]));
    await research(
      {
        query: 'Teach fractions',
        pdfText: 'x'.repeat(SEARCH_QUERY_REWRITE_EXCERPT_LENGTH + 500),
        config,
        rewriteModel: fakeModel({ serverManaged: true }),
      },
      { log: testLogger() },
    );
    const [params, source, , , fallback] = mocks.callLLM.mock.calls[0]!;
    expect(source).toBe('web-search-query-rewrite');
    expect(fallback).toEqual({ serverManaged: true });
    expect(JSON.stringify(params.messages)).not.toContain(
      'x'.repeat(SEARCH_QUERY_REWRITE_EXCERPT_LENGTH + 1),
    );
  });

  it('searches the raw requirement after a failed plan, but not after a refused one', async () => {
    const input = {
      query: 'Teach fractions',
      pdfText: 'Chapter 1',
      config,
      rewriteModel: fakeModel({ serverManaged: true }),
    };
    mocks.callLLM.mockRejectedValueOnce(new Error('overloaded'));
    mocks.callLLM.mockResolvedValue({ text: 'Notes' });
    await research(input, { log: testLogger() });
    expect(mocks.searchWeb).toHaveBeenCalledTimes(1);
    expect(mocks.searchWeb.mock.calls[0]![0]).toMatchObject({ query: 'Teach fractions' });

    mocks.searchWeb.mockClear();
    const refusal = new ServiceCallRefusedError(402, 'QUOTA_USED_UP', 'Used up', new Headers());
    mocks.callLLM.mockRejectedValueOnce(new Error('call failed', { cause: refusal }));
    await expect(research(input, { log: testLogger() })).rejects.toMatchObject({ cause: refusal });
    expect(mocks.searchWeb).not.toHaveBeenCalled();
  });

  it('keeps the other sub-questions when one search fails, and fails when all do', async () => {
    modelAnswers(
      plan([
        { question: 'A', query: 'alpha' },
        { question: 'B', query: 'beta' },
      ]),
    );
    mocks.searchWeb.mockImplementation(async ({ query }: { query: string }) => {
      if (query === 'beta') throw new Error('timeout');
      return resultFor(query);
    });
    const result = await research(
      { query: 'Teach it', config, rewriteModel: fakeModel() },
      { log: testLogger() },
    );
    expect(result.topics!.map((topic) => topic.query)).toEqual(['alpha']);

    mocks.searchWeb.mockRejectedValue(new Error('down'));
    await expect(
      research({ query: 'Teach it', config, rewriteModel: fakeModel() }, { log: testLogger() }),
    ).rejects.toThrow('down');
  });

  it('uses the pages as found when a note fails', async () => {
    mocks.callLLM.mockImplementation(async (params: { messages: Array<{ content: string }> }) => {
      if (params.messages[0]!.content.includes('Web Research Planner')) {
        return { text: plan([{ question: 'A', query: 'alpha' }]) };
      }
      throw new Error('overloaded');
    });
    const result = await research(
      { query: 'Teach it', config, rewriteModel: fakeModel() },
      { log: testLogger() },
    );
    expect(result.topics![0]!.digest).toBeUndefined();
    expect(result.context).toContain('alpha explained.');
  });
});

describe('parsePlannedTopics', () => {
  it('drops empty and repeated queries and keeps at most the limit', () => {
    const topics = parsePlannedTopics(
      plan([
        { question: 'One', query: 'q1' },
        { question: 'Again', query: 'Q1' },
        { question: 'Empty', query: '  ' },
        ...Array.from({ length: 10 }, (_, i) => ({ question: `T${i}`, query: `t${i}` })),
      ]),
    );
    expect(topics[0]).toEqual({ question: 'One', query: 'q1' });
    expect(topics).toHaveLength(MAX_RESEARCH_TOPICS);
    expect(topics.map((topic) => topic.query)).not.toContain('Q1');
  });

  it('answers no topics for text that is not a plan', () => {
    expect(parsePlannedTopics('no json here')).toEqual([]);
  });
});
