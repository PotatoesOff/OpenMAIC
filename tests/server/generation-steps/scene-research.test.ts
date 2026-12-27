import { describe, expect, it } from 'vitest';

import {
  rankTopicsForScene,
  SCENE_RESEARCH_CHARS,
  sceneResearchContext,
  withSceneResearch,
} from '@/lib/server/generation/scene-research';
import type { ResearchTopic } from '@/lib/server/generation/research-format';

const topic = (question: string, body: string): ResearchTopic => ({
  question,
  query: question.toLowerCase(),
  digest: `Notes: ${body}`,
  sources: [
    {
      title: question,
      url: `https://example.com/${question.length}`,
      content: body.repeat(400),
      score: 1,
    },
  ],
});

const topics = [
  topic('What is a limit of a function?', 'limit epsilon delta '),
  topic('How do you compute derivatives with the chain rule?', 'derivative chain rule '),
  topic('What are integrals used for?', 'integral area '),
];

describe('scene research', () => {
  it('ranks the topic that matches the scene first', () => {
    const ranked = rankTopicsForScene(topics, {
      title: 'The chain rule',
      description: 'Derivatives of composed functions',
      keyPoints: ['chain rule', 'derivative of sin(x^2)'],
    });
    expect(ranked[0]!.question).toContain('chain rule');
    expect(ranked.map((t) => t.question)).not.toContain('What are integrals used for?');
  });

  it('falls back to the first topic when nothing matches', () => {
    const ranked = rankTopicsForScene(topics, {
      title: 'Welcome',
      description: 'Course intro',
      keyPoints: [],
    });
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toBe(topics[0]);
  });

  it('keeps a scene within its budget and its own topics', () => {
    const context = sceneResearchContext(topics, {
      title: 'Limits',
      description: 'What a limit of a function means',
      keyPoints: ['epsilon delta'],
    });
    expect(context).toContain('## What is a limit of a function?');
    expect(context).toContain('Notes: limit epsilon delta');
    expect(context).not.toContain('integral area');
    expect(context.length).toBeLessThan(SCENE_RESEARCH_CHARS + 500);
  });

  it('adds nothing without research', () => {
    expect(sceneResearchContext(undefined, { title: 'x', description: '', keyPoints: [] })).toBe(
      '',
    );
    expect(withSceneResearch('prompt', '')).toBe('prompt');
    expect(withSceneResearch('prompt', 'facts')).toMatch(
      /^prompt\n\n## Web Research for This Scene/,
    );
  });
});
