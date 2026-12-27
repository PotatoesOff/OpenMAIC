import type { WebSearchResult, WebSearchSource } from '@/lib/types/web-search';

/**
 * Characters of search results put into one prompt by default: about 10K
 * tokens, a small share of the 128K context the supported chat models have.
 */
export const DEFAULT_SEARCH_CONTEXT_CHARS = 40_000;

/**
 * Share `budget` characters among the sources' contents. A source that needs
 * less than its share gives the rest to the sources after it, so one short
 * snippet does not waste room a long page could use.
 */
export function fitSourcesToBudget(
  sources: readonly WebSearchSource[],
  budget: number,
): WebSearchSource[] {
  const fitted: WebSearchSource[] = [];
  let remaining = Math.max(0, Math.floor(budget));
  sources.forEach((source, index) => {
    const share = Math.floor(remaining / (sources.length - index));
    const content = source.content.trim();
    const kept = content.length <= share ? content : `${content.slice(0, share).trimEnd()} …`;
    remaining -= Math.min(content.length, share);
    fitted.push({ ...source, content: kept });
  });
  return fitted;
}

/** One source as a Markdown block: its number, title and address, then its content. */
export function formatSource(
  source: Pick<WebSearchSource, 'title' | 'url' | 'content'>,
  number: number,
): string {
  const body = source.content.trim();
  return [`### [${number}] ${source.title}`, source.url, ...(body ? ['', body] : [])].join('\n');
}

/**
 * Format search results into a Markdown context block for LLM prompts, with
 * as much of each source as `maxChars` allows.
 */
export function formatSearchResultsAsContext(
  result: WebSearchResult,
  options: { maxChars?: number } = {},
): string {
  if (!result.answer && result.sources.length === 0) {
    return '';
  }

  const lines: string[] = [];

  if (result.answer) {
    lines.push(result.answer);
    lines.push('');
  }

  if (result.sources.length > 0) {
    const budget = (options.maxChars ?? DEFAULT_SEARCH_CONTEXT_CHARS) - result.answer.length;
    lines.push('Sources:');
    lines.push('');
    lines.push(
      fitSourcesToBudget(result.sources, budget)
        .map((source, index) => formatSource(source, index + 1))
        .join('\n\n'),
    );
  }

  return lines.join('\n');
}
