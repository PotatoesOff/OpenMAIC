import { describe, expect, it } from 'vitest';

import { fitSourcesToBudget, formatSearchResultsAsContext } from '@/lib/web-search/format';

const source = (n: number, length: number) => ({
  title: `Source ${n}`,
  url: `https://example.com/${n}`,
  content: 'x'.repeat(length),
  score: 1,
});

describe('search results as prompt context', () => {
  it('keeps whole pages when they fit, far past 200 characters', () => {
    const context = formatSearchResultsAsContext({
      answer: '',
      query: 'q',
      responseTime: 0,
      sources: [source(1, 3000), source(2, 3000)],
    });
    expect(context).toContain('x'.repeat(3000));
    expect(context).toContain('### [2] Source 2\nhttps://example.com/2');
  });

  it('shares the budget, giving what a short source leaves to the long ones', () => {
    const fitted = fitSourcesToBudget(
      [source(1, 100), source(2, 10_000), source(3, 10_000)],
      4_100,
    );
    expect(fitted[0]!.content).toHaveLength(100);
    expect(fitted[1]!.content.startsWith('x'.repeat(2000))).toBe(true);
    expect(fitted[2]!.content.startsWith('x'.repeat(2000))).toBe(true);
    const total = fitted.reduce((sum, s) => sum + s.content.replace(' …', '').length, 0);
    expect(total).toBeLessThanOrEqual(4_100);
  });

  it('respects a smaller budget', () => {
    const context = formatSearchResultsAsContext(
      { answer: '', query: 'q', responseTime: 0, sources: [source(1, 50_000)] },
      { maxChars: 1_000 },
    );
    expect(context.length).toBeLessThan(1_200);
  });
});
