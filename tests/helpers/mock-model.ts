/** Mock chat models for tests: a model with recorded calls, and streams of parts. */
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamResult,
} from '@/lib/ai/core';

type Answer<T> = T | ((options: LanguageModelV3CallOptions) => PromiseLike<T> | T) | T[];

function answer<T>(
  source: Answer<T> | undefined,
  options: LanguageModelV3CallOptions,
  index: number,
  what: string,
): PromiseLike<T> | T {
  if (source === undefined) throw new Error(`MockLanguageModelV3: no ${what}`);
  if (typeof source === 'function') {
    return (source as (o: LanguageModelV3CallOptions) => PromiseLike<T> | T)(options);
  }
  if (Array.isArray(source)) return source[index];
  return source;
}

/** A chat model whose answers the test gives; every call it gets is recorded. */
export class MockLanguageModelV3 implements LanguageModelV3 {
  readonly specificationVersion = 'v3' as const;
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls: Record<string, RegExp[]>;
  readonly doGenerateCalls: LanguageModelV3CallOptions[] = [];
  readonly doStreamCalls: LanguageModelV3CallOptions[] = [];
  private readonly generate?: Answer<LanguageModelV3GenerateResult>;
  private readonly stream?: Answer<LanguageModelV3StreamResult>;

  constructor({
    provider = 'mock-provider',
    modelId = 'mock-model-id',
    supportedUrls = {},
    doGenerate,
    doStream,
  }: {
    provider?: string;
    modelId?: string;
    supportedUrls?: Record<string, RegExp[]>;
    doGenerate?: Answer<LanguageModelV3GenerateResult>;
    doStream?: Answer<LanguageModelV3StreamResult>;
  } = {}) {
    this.provider = provider;
    this.modelId = modelId;
    this.supportedUrls = supportedUrls;
    this.generate = doGenerate;
    this.stream = doStream;
  }

  async doGenerate(options: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> {
    this.doGenerateCalls.push(options);
    return answer(this.generate, options, this.doGenerateCalls.length - 1, 'doGenerate');
  }

  async doStream(options: LanguageModelV3CallOptions): Promise<LanguageModelV3StreamResult> {
    this.doStreamCalls.push(options);
    return answer(this.stream, options, this.doStreamCalls.length - 1, 'doStream');
  }
}

/** A stream of the given parts, in order. */
export function convertArrayToReadableStream<T>(values: T[]): ReadableStream<T> {
  return new ReadableStream<T>({
    start(controller) {
      for (const value of values) controller.enqueue(value);
      controller.close();
    },
  });
}

/** A stream of the given parts, optionally with delays between them. */
export function simulateReadableStream<T>({
  chunks,
  initialDelayInMs = 0,
  chunkDelayInMs = 0,
}: {
  chunks: T[];
  initialDelayInMs?: number | null;
  chunkDelayInMs?: number | null;
}): ReadableStream<T> {
  let index = 0;
  const sleep = (ms: number | null | undefined) =>
    ms ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
  return new ReadableStream<T>({
    async pull(controller) {
      if (index < chunks.length) {
        await sleep(index === 0 ? initialDelayInMs : chunkDelayInMs);
        controller.enqueue(chunks[index++]);
      } else {
        controller.close();
      }
    },
  });
}
