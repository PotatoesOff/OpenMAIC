import { useCallback, useEffect, useRef, useState } from 'react';

import { LONG_PAUSE_MS } from '@/lib/quiz/answer-format';

/** A pause between two stretches of speech, and how much speech came before it. */
export interface MeasuredPause {
  atSpeechMs: number;
  ms: number;
}

/** What the meter heard: the time spent speaking and the long pauses in it. */
export interface PauseMeasure {
  speechMs: number;
  pauses: MeasuredPause[];
}

/** Quieter than this (RMS of the samples, 0 to 1) counts as silence. */
const SILENCE_LEVEL = 0.015;
const TICK_MS = 100;

/**
 * Listens to the microphone while a spoken answer is recorded and measures its
 * long pauses: silence of {@link LONG_PAUSE_MS} or more between two stretches
 * of speech. Silence before the first word and after the last one is not a
 * pause. Nothing is recorded or sent: only the levels are read, in the page.
 */
export function usePauseMeter() {
  const [elapsedMs, setElapsedMs] = useState(0);
  const [level, setLevel] = useState(0);
  const stop = useRef<(() => PauseMeasure) | null>(null);

  const start = useCallback(async () => {
    if (stop.current) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      // The recorder asks for the microphone itself and says why it can't.
      return;
    }
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);

    const startedAt = performance.now();
    let speechMs = 0;
    let heardSpeech = false;
    let silentMs = 0;
    const pauses: MeasuredPause[] = [];

    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const rms = Math.sqrt(sum / samples.length);
      setLevel(Math.min(1, rms * 12));
      setElapsedMs(performance.now() - startedAt);
      if (rms >= SILENCE_LEVEL) {
        if (heardSpeech && silentMs >= LONG_PAUSE_MS) {
          pauses.push({ atSpeechMs: speechMs, ms: silentMs });
        } else if (heardSpeech) {
          // A short gap is part of speaking.
          speechMs += silentMs;
        }
        heardSpeech = true;
        silentMs = 0;
        speechMs += TICK_MS;
      } else if (heardSpeech) {
        silentMs += TICK_MS;
      }
    }, TICK_MS);

    stop.current = () => {
      window.clearInterval(timer);
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
      setLevel(0);
      return { speechMs, pauses: [...pauses] };
    };
  }, []);

  const finish = useCallback((): PauseMeasure => {
    const measure = stop.current?.() ?? { speechMs: 0, pauses: [] };
    stop.current = null;
    return measure;
  }, []);

  useEffect(() => () => void stop.current?.(), []);

  return { start, finish, elapsedMs, level };
}
