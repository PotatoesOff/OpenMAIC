/**
 * The course's web research as prompt context: pure formatting, shared by the
 * research step (for the outline) and the scenes (for their own part).
 */
import {
  DEFAULT_SEARCH_CONTEXT_CHARS,
  fitSourcesToBudget,
  formatSource,
} from '@/lib/web-search/format';
import type { WebSearchSource } from '@/lib/types/web-search';

/** One sub-question of the research, with what was found for it. */
export interface ResearchTopic {
  question: string;
  query: string;
  /** Teaching notes written from the pages, when a research model wrote them. */
  digest?: string;
  sources: WebSearchSource[];
}

/**
 * One topic as prompt context: its question, its notes, then as much of its
 * pages as `budget` leaves after the notes.
 */
export function formatResearchTopic(topic: ResearchTopic, budget: number): string {
  const parts = [`## ${topic.question}`];
  let remaining = budget - topic.question.length;
  if (topic.digest) {
    parts.push('', '### Notes', '', topic.digest);
    remaining -= topic.digest.length;
  }
  if (topic.sources.length > 0 && remaining > 500) {
    parts.push(
      '',
      '### Pages',
      '',
      fitSourcesToBudget(topic.sources, remaining)
        .map((source, index) => formatSource(source, index + 1))
        .join('\n\n'),
    );
  }
  return parts.join('\n');
}

/** The whole research as context for the outline, every topic getting an equal share. */
export function formatResearchContext(
  topics: readonly ResearchTopic[],
  maxChars: number = DEFAULT_SEARCH_CONTEXT_CHARS,
): string {
  if (topics.length === 0) return '';
  const share = Math.floor(maxChars / topics.length);
  return topics.map((topic) => formatResearchTopic(topic, share)).join('\n\n');
}
