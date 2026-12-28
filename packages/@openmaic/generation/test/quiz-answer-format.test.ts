import { describe, expect, it } from 'vitest';

import type { QuizContent } from '@openmaic/dsl';
import { generateSceneContent } from '../src/scene-generator.js';
import { quizOutline } from './scene-fixtures.js';

const choice = {
  id: 'q1',
  type: 'single',
  question: 'Which is a limit?',
  options: [
    { value: 'A', label: '2' },
    { value: 'B', label: 'none' },
  ],
  answer: ['A'],
};

async function generate(questions: unknown[]): Promise<QuizContent> {
  const content = await generateSceneContent(quizOutline(), async () => JSON.stringify(questions));
  return content as QuizContent;
}

describe('the answer format of a generated quiz', () => {
  it('keeps the format of a text question', async () => {
    const content = await generate([
      choice,
      { id: 'q2', type: 'short_answer', answerFormat: 'plan', question: 'Plan it' },
      { id: 'q3', type: 'short_answer', answerFormat: 'spoken', question: 'Say why' },
      { id: 'q4', type: 'short_answer', question: 'Explain' },
    ]);
    expect(content.questions.map((q) => q.answerFormat)).toEqual([
      undefined,
      'plan',
      'spoken',
      undefined,
    ]);
  });

  it('drops a format the model made up, and a format on a choice question', async () => {
    const content = await generate([
      { ...choice, answerFormat: 'spoken' },
      { id: 'q2', type: 'short_answer', answerFormat: 'essay', question: 'Write it' },
    ]);
    expect(content.questions.map((q) => 'answerFormat' in q)).toEqual([false, false]);
  });
});
