/**
 * Firecrawl Web Search integration.
 *
 * Uses Firecrawl Search (`/v2/search`). By default it returns result
 * descriptions only; with `fullContent` it asks Firecrawl to scrape each
 * result page in the same call and returns the page's main content as
 * Markdown, so the model reads the source rather than a search snippet. Shares the `firecrawl` provider (key and
 * base URL) with Firecrawl web fetch.
 * Docs: https://docs.firecrawl.dev/features/search?utm_source=openmaic&utm_medium=integration
 */

import { proxyFetch } from '@/lib/server/proxy-fetch';
import type { WebSearchResult, WebSearchSource } from '@/lib/types/web-search';
import { FIRECRAWL_DEFAULT_BASE_URL, firecrawlEndpoint } from './firecrawl-endpoint';
import { normalizeWebSearchQuery } from './utils';
import { searchRefusal } from './errors';

type FirecrawlSearchResult = {
  title?: string | null;
  url?: string | null;
  description?: string | null;
  /** The scraped page, present when the search asked for scrapeOptions. */
  markdown?: string | null;
};

/** Longest page content kept from one result, in characters. */
export const FIRECRAWL_MAX_PAGE_CHARS = 20_000;

function mapFirecrawlResult(
  result: FirecrawlSearchResult,
  index: number,
): WebSearchSource | undefined {
  const url = (result.url || '').trim();
  if (!url) return undefined;

  return {
    title: result.title?.trim() || url,
    url,
    content: pageContent(result),
    score: Number((1 - index * 0.05).toFixed(2)),
  };
}

function pageContent(result: FirecrawlSearchResult): string {
  const markdown = (result.markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (markdown) return markdown.slice(0, FIRECRAWL_MAX_PAGE_CHARS);
  return (result.description || '').replace(/\s+/g, ' ').trim();
}

export async function searchWithFirecrawl(params: {
  query: string;
  apiKey: string;
  maxResults?: number;
  baseUrl?: string;
  /** Scrape each result page and return its main content as Markdown. */
  fullContent?: boolean;
  signal?: AbortSignal;
}): Promise<WebSearchResult> {
  const { query: rawQuery, apiKey, maxResults = 5, baseUrl, fullContent, signal } = params;
  const query = normalizeWebSearchQuery(rawQuery);
  const limit = Number.isFinite(maxResults)
    ? Math.max(1, Math.min(Math.floor(maxResults), 100))
    : 5;
  const startedAt = Date.now();

  const res = await proxyFetch(firecrawlEndpoint(baseUrl || FIRECRAWL_DEFAULT_BASE_URL, 'search'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      limit,
      origin: 'openmaic',
      ...(fullContent ? { scrapeOptions: { formats: ['markdown'], onlyMainContent: true } } : {}),
    }),
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    // Do not relay vendor messages, which can echo credentials or request data.
    throw searchRefusal('Firecrawl', res.status, `Firecrawl API error (HTTP ${res.status})`);
  }

  const data = (await res.json()) as { data?: { web?: FirecrawlSearchResult[] } };
  const rawResults = Array.isArray(data.data?.web) ? data.data.web : [];
  const sources = rawResults
    .map((result, index) => mapFirecrawlResult(result, index))
    .filter((source): source is WebSearchSource => !!source)
    .slice(0, limit);

  return {
    answer: '',
    sources,
    query,
    responseTime: (Date.now() - startedAt) / 1000,
  };
}
