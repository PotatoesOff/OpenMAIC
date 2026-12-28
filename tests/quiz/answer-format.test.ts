import { describe, expect, it } from 'vitest';

import { markPauses, spokenCounts, spokenPieces } from '@/lib/quiz/answer-format';

describe('a spoken answer', () => {
  it('marks a long pause about where it fell in the speech', () => {
    const transcript = 'one two three four five six seven eight';
    // Half the speaking time had passed: half the words were said.
    const marked = markPauses(transcript, [{ atSpeechMs: 2000, ms: 2400 }], 4000);
    expect(marked).toBe('one two three four [pause 2.4s] five six seven eight');
  });

  it('leaves out short pauses, and pauses at the very start or end', () => {
    const transcript = 'one two three four';
    const marked = markPauses(
      transcript,
      [
        { atSpeechMs: 1000, ms: 800 },
        { atSpeechMs: 0, ms: 3000 },
        { atSpeechMs: 4000, ms: 3000 },
      ],
      4000,
    );
    expect(marked).toBe(transcript);
  });

  it('splits the transcript into words, hesitations and pauses', () => {
    const answer = 'so um you factor it [pause 2.4s] and cancel, uhh, the top';
    expect(spokenPieces(answer)).toEqual([
      { kind: 'text', text: 'so ' },
      { kind: 'filler', text: 'um' },
      { kind: 'text', text: ' you factor it ' },
      { kind: 'pause', seconds: 2.4 },
      { kind: 'text', text: ' and cancel, ' },
      { kind: 'filler', text: 'uhh' },
      { kind: 'text', text: ', the top' },
    ]);
    expect(spokenCounts(answer)).toEqual({ fillers: 2, pauses: 1 });
  });

  it('does not take a word for a hesitation', () => {
    expect(spokenCounts('the umbrella and the humming ben').fillers).toBe(0);
    expect(spokenCounts('euh, je crois que oui').fillers).toBe(1);
  });
});
