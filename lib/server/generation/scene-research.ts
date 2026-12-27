/**
 * The part of the course's web research that one scene is about.
 *
 * The research step leaves one topic per sub-question (its notes and pages).
 * A scene gets the topics whose words overlap its title, description and key
 * points the most, as much of them as its budget holds, so each slide or quiz
 * is written from the sources of its own part of the course instead of from
 * the outline's summary alone.
 */
import type { SceneOutline } from '@/lib/types/generation';

import { formatResearchTopic, type ResearchTopic } from './research-format';

/** Characters of research one scene's content prompt gets: about 4K tokens. */
export const SCENE_RESEARCH_CHARS = 16_000;
/** Topics one scene may draw on. */
const MAX_TOPICS_PER_SCENE = 2;

const STOP_WORDS = new Set(
  'a an and are as at be by for from how in is it of on or that the this to what when where which why with'.split(
    ' ',
  ),
);

/** The words of `text` worth matching: lowercased, letters and digits, no stop words. */
export function contentWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  return new Set(words);
}

function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  for (const word of a) if (b.has(word)) count += 1;
  return count;
}

/** Topics in order of how well they match the scene, best first; ties keep the research order. */
export function rankTopicsForScene(
  topics: readonly ResearchTopic[],
  outline: Pick<SceneOutline, 'title' | 'description' | 'keyPoints'>,
): ResearchTopic[] {
  const sceneWords = contentWords(
    [outline.title, outline.description, ...(outline.keyPoints ?? [])].join(' '),
  );
  return topics
    .map((topic, index) => {
      const heading = contentWords(`${topic.question} ${topic.query}`);
      const body = contentWords(topic.digest ?? topic.sources.map((s) => s.title).join(' '));
      // A match on the question counts more than one somewhere in the notes.
      return { topic, index, score: 3 * overlap(sceneWords, heading) + overlap(sceneWords, body) };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter((entry, position) => entry.score > 0 || position === 0)
    .map((entry) => entry.topic);
}

/** The research block for one scene's content prompt, or '' when there is none. */
export function sceneResearchContext(
  topics: readonly ResearchTopic[] | undefined,
  outline: Pick<SceneOutline, 'title' | 'description' | 'keyPoints'>,
  maxChars: number = SCENE_RESEARCH_CHARS,
): string {
  if (!topics || topics.length === 0) return '';
  const chosen = rankTopicsForScene(topics, outline).slice(0, MAX_TOPICS_PER_SCENE);
  const share = Math.floor(maxChars / chosen.length);
  return chosen.map((topic) => formatResearchTopic(topic, share)).join('\n\n');
}

/**
 * Append a scene's research to its content prompt. It goes after the
 * generator's own instructions, as reference material the scene may cite.
 */
export function withSceneResearch(userPrompt: string, researchContext: string | undefined): string {
  if (!researchContext) return userPrompt;
  return [
    userPrompt,
    '',
    '## Web Research for This Scene',
    '',
    'Reference material found on the web for this part of the course. Use its facts, definitions, formulas and worked examples where they fit the scene; prefer it over memory when they disagree. Do not mention the sources by number in learner-facing text.',
    '',
    researchContext,
  ].join('\n');
}
