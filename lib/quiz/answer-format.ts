/**
 * How a text question is answered (`QuizQuestion.answerFormat`), and the parts
 * of a spoken answer: its transcript, with the long pauses the app measured
 * marked as `[pause 2.4s]`, and the filler words in it.
 */
import type { QuizAnswerFormat, QuizQuestion } from '@openmaic/dsl';

/** The format a text question is answered in (`written` when it names none). */
export function answerFormatOf(question: QuizQuestion): QuizAnswerFormat {
  return question.answerFormat ?? 'written';
}

/** A pause marked in a spoken transcript. */
export const PAUSE_MARK = /\[pause (\d+(?:\.\d)?)s\]/g;

/** Pauses at least this long are marked. */
export const LONG_PAUSE_MS = 1500;

/**
 * Hesitation sounds, matched as whole words. Words that are also ordinary
 * words in some language ("like", "ben", "este", 那个) are left out, so a
 * filler is never claimed where the learner said something.
 */
const FILLERS =
  /(?<![\p{L}\p{N}])(um+|uh+m*|erm+|hmm+|euh+|heu+|äh+m?|嗯+|呃+|えー+と?|あのー+|음+)(?![\p{L}\p{N}])/giu;

/** One piece of a spoken transcript, for showing it. */
export type SpokenPiece =
  | { kind: 'text'; text: string }
  | { kind: 'filler'; text: string }
  | { kind: 'pause'; seconds: number };

/** The transcript in pieces: plain words, fillers and the marked pauses. */
export function spokenPieces(answer: string): SpokenPiece[] {
  const pieces: SpokenPiece[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    let last = 0;
    for (const match of text.matchAll(FILLERS)) {
      const at = match.index ?? 0;
      if (at > last) pieces.push({ kind: 'text', text: text.slice(last, at) });
      pieces.push({ kind: 'filler', text: match[0] });
      last = at + match[0].length;
    }
    if (last < text.length) pieces.push({ kind: 'text', text: text.slice(last) });
  };
  let last = 0;
  for (const match of answer.matchAll(PAUSE_MARK)) {
    const at = match.index ?? 0;
    pushText(answer.slice(last, at));
    pieces.push({ kind: 'pause', seconds: Number(match[1]) });
    last = at + match[0].length;
  }
  pushText(answer.slice(last));
  return pieces;
}

/**
 * The transcript with each long pause marked where it most likely fell. The
 * recognizer gives no word times, so a pause is placed by how much of the
 * speaking time had passed: after a third of the speech, a third of the way
 * through the words. It is close, not exact.
 */
export function markPauses(
  transcript: string,
  pauses: ReadonlyArray<{ atSpeechMs: number; ms: number }>,
  speechMs: number,
): string {
  const words = transcript.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || speechMs <= 0) return transcript.trim();
  const after = new Map<number, string[]>();
  for (const pause of pauses) {
    if (pause.ms < LONG_PAUSE_MS) continue;
    const index = Math.round((pause.atSpeechMs / speechMs) * words.length);
    if (index <= 0 || index >= words.length) continue;
    const marks = after.get(index - 1) ?? [];
    marks.push(`[pause ${(pause.ms / 1000).toFixed(1)}s]`);
    after.set(index - 1, marks);
  }
  return words.map((word, i) => [word, ...(after.get(i) ?? [])].join(' ')).join(' ');
}

/** The count of fillers and long pauses in a spoken answer. */
export function spokenCounts(answer: string): { fillers: number; pauses: number } {
  let fillers = 0;
  let pauses = 0;
  for (const piece of spokenPieces(answer)) {
    if (piece.kind === 'filler') fillers += 1;
    if (piece.kind === 'pause') pauses += 1;
  }
  return { fillers, pauses };
}
