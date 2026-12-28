/**
 * Research: look up a course requirement on the web before the outline.
 *
 * With a research model, the request is first split into sub-questions sized
 * to its scope (one narrow concept: one or two; several chapters: up to six).
 * Every sub-question is then searched at the same time, asking the provider
 * for each result's page content (Firecrawl scrapes it in the same call), and
 * the research model turns each question's pages into teaching notes, again
 * all at once. A bigger request therefore means more searches running side by
 * side, not a longer wait.
 *
 * Without a research model, or when planning fails, the requirement is
 * searched as one query, as in 1.1.x's POST /api/web-search.
 */
import { parseJsonResponse, type AICallFn } from '@openmaic/generation';

import { callLLM } from '@/lib/ai/llm';
import { PROMPT_IDS, buildPrompt } from '@/lib/prompts';
import { fitSourcesToBudget, formatSource, searchWeb } from '@/lib/web-search';
import type { WebSearchResult, WebSearchSource } from '@/lib/types/web-search';
import {
  buildSearchQuery,
  SEARCH_QUERY_REWRITE_EXCERPT_LENGTH,
} from '@/lib/server/search-query-builder';
import { serviceCallRefusal } from '@/lib/server/service-calls/refusal';
import type { WebSearchConfig } from '@/lib/server/web-search-config';

import type { StepContext, StepLanguageModel } from './context';
import { formatResearchContext, type ResearchTopic } from '../research-format';

export type { ResearchTopic } from '../research-format';

/** Most sub-questions one request is split into. */
export const MAX_RESEARCH_TOPICS = 6;
/** Results asked for per sub-question. */
export const RESEARCH_RESULTS_PER_TOPIC = 4;
/** Searches (and note-writing calls) that run at once. */
export const RESEARCH_CONCURRENCY = 4;
/** Characters of one question's pages the note writer reads. */
export const RESEARCH_DIGEST_INPUT_CHARS = 48_000;
/** Characters of one page kept in the run's checkpoint, for the scenes. */
export const RESEARCH_STORED_SOURCE_CHARS = 8_000;

export interface ResearchInput {
  /** The course requirement to research. */
  query: string;
  /** The material's text, of which an excerpt informs the plan. */
  pdfText?: string;
  /** The resolved webSearch slot. */
  config: WebSearchConfig;
  /** The model that plans the searches and writes the notes; without one the raw requirement is searched. */
  rewriteModel?: Pick<StepLanguageModel, 'model' | 'thinkingConfig' | 'serverManaged'>;
}

export interface ResearchResult extends WebSearchResult {
  /** The research formatted as prompt context for the outline. */
  context: string;
  /** The sub-questions, for the scenes to take their own part from. */
  topics?: ResearchTopic[];
}

interface PlannedTopic {
  question: string;
  query: string;
}

/** Run `work` over `items` with at most `limit` running at once, keeping their order. */
async function boundedAll<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: 'fulfilled', value: await work(items[index]!, index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(lanes);
  return results;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The planner's topics, cleaned: at most MAX_RESEARCH_TOPICS, no empty or repeated query. */
export function parsePlannedTopics(response: string): PlannedTopic[] {
  const parsed = parseJsonResponse<{ topics?: Array<Partial<PlannedTopic>> }>(response);
  const seen = new Set<string>();
  const topics: PlannedTopic[] = [];
  for (const raw of parsed?.topics ?? []) {
    const query = normalize(String(raw?.query ?? '')).slice(0, 350);
    const question = normalize(String(raw?.question ?? '')) || query;
    const key = query.toLowerCase();
    if (!query || seen.has(key)) continue;
    seen.add(key);
    topics.push({ question, query });
    if (topics.length === MAX_RESEARCH_TOPICS) break;
  }
  return topics;
}

/** Keep each address once, the first time it was found. */
function uniqueSources(topics: readonly ResearchTopic[]): WebSearchSource[] {
  const seen = new Set<string>();
  const sources: WebSearchSource[] = [];
  for (const topic of topics) {
    for (const source of topic.sources) {
      if (seen.has(source.url)) continue;
      seen.add(source.url);
      sources.push(source);
    }
  }
  return sources;
}

export async function research(input: ResearchInput, ctx: StepContext): Promise<ResearchResult> {
  const startedAt = Date.now();
  // Only an excerpt informs the plan, however much material there is.
  const excerpt = input.pdfText
    ?.replace(/\s+/g, ' ')
    .trim()
    .slice(0, SEARCH_QUERY_REWRITE_EXCERPT_LENGTH);
  const requirement = normalize(input.query);

  const rewriteModel = input.rewriteModel;
  const modelCall = (maxOutputTokens: number): AICallFn | undefined =>
    rewriteModel
      ? async (systemPrompt, userPrompt) => {
          const result = await callLLM(
            {
              model: rewriteModel.model,
              abortSignal: ctx.signal,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              maxOutputTokens,
            },
            'web-search-query-rewrite',
            undefined,
            rewriteModel.thinkingConfig,
            { serverManaged: rewriteModel.serverManaged },
          );
          return result.text;
        }
      : undefined;

  // ── 1. Plan the sub-questions ──
  let planned: PlannedTopic[] = [];
  const planCall = modelCall(1024);
  if (planCall && requirement) {
    const prompts = buildPrompt(PROMPT_IDS.WEB_RESEARCH_PLAN, {
      requirement,
      pdfExcerpt: excerpt || 'None',
    });
    if (prompts) {
      try {
        planned = parsePlannedTopics(await planCall(prompts.system, prompts.user));
      } catch (error) {
        // What the host refuses ends the step: no search follows it.
        if (serviceCallRefusal(error)) throw error;
        ctx.log.warn('Research planning failed, searching one query instead:', error);
      }
    }
  }
  if (planned.length === 0) {
    // A failed plan is not tried again as a one-query rewrite: the same model
    // would most likely fail the same way, so the requirement is searched as is.
    const single = await buildSearchQuery(input.query, excerpt, undefined);
    planned = [{ question: requirement || single.query, query: single.query }];
  }

  ctx.log.info('Running web research', {
    topics: planned.length,
    hasPdfContext: Boolean(excerpt),
    rawRequirementLength: requirement.length,
  });

  // ── 2. Search every sub-question at once, with the pages' content ──
  const searched = await boundedAll(planned, RESEARCH_CONCURRENCY, (topic) =>
    searchWeb({
      ...input.config,
      query: topic.query,
      maxResults: RESEARCH_RESULTS_PER_TOPIC,
      fullContent: true,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }),
  );
  const failures = searched.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  const refused = failures.find((failure) => serviceCallRefusal(failure.reason));
  if (refused) throw refused.reason;
  if (failures.length === searched.length) throw failures[0]!.reason;
  for (const failure of failures) {
    ctx.log.warn('One research search failed; the others go on:', failure.reason);
  }

  const answers: string[] = [];
  let topics: ResearchTopic[] = [];
  searched.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    if (result.value.answer) answers.push(result.value.answer);
    topics.push({ ...planned[index]!, sources: result.value.sources });
  });

  // ── 3. Write each question's notes at once ──
  const digestCall = modelCall(2048);
  if (digestCall) {
    const digests = await boundedAll(topics, RESEARCH_CONCURRENCY, async (topic) => {
      if (topic.sources.length === 0) return undefined;
      const prompts = buildPrompt(PROMPT_IDS.WEB_RESEARCH_DIGEST, {
        question: topic.question,
        pages: fitSourcesToBudget(topic.sources, RESEARCH_DIGEST_INPUT_CHARS)
          .map((source, index) => formatSource(source, index + 1))
          .join('\n\n'),
      });
      if (!prompts) return undefined;
      return (await digestCall(prompts.system, prompts.user)).trim() || undefined;
    });
    const refusedDigest = digests.find(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected' && Boolean(serviceCallRefusal(result.reason)),
    );
    if (refusedDigest) throw refusedDigest.reason;
    topics = topics.map((topic, index) => {
      const digest = digests[index];
      if (digest?.status === 'rejected') {
        ctx.log.warn(
          `Research notes for "${topic.question}" failed; the pages are used as found:`,
          digest.reason,
        );
      }
      return digest?.status === 'fulfilled' && digest.value
        ? { ...topic, digest: digest.value }
        : topic;
    });
  }

  const context = formatResearchContext(topics);
  // The checkpoint keeps a bounded copy of each page for the scenes.
  const storedTopics = topics.map((topic) => ({
    ...topic,
    sources: topic.sources.map((source) => ({
      ...source,
      content: source.content.slice(0, RESEARCH_STORED_SOURCE_CHARS),
    })),
  }));

  return {
    answer: answers.join('\n\n'),
    sources: uniqueSources(topics),
    context,
    topics: storedTopics,
    query: planned.map((topic) => topic.query).join(' | '),
    responseTime: (Date.now() - startedAt) / 1000,
  };
}
