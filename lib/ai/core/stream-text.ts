/** `streamText`: a model call whose parts arrive as they are made, with its tool steps. */
import type {
  LanguageModelV3CallWarning,
  LanguageModelV3Content,
  LanguageModelV3FinishReason,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
  ProviderMetadata,
} from './provider';
import { standardizePrompt, toModelPrompt } from './prompt';
import { stepContent, type CallParams } from './generate-text';
import {
  addUsage,
  asArray,
  callSettingsOf,
  checkMaxRetries,
  emptyUsage,
  executeToolCall,
  finishReasonOf,
  generateId,
  invalidCallError,
  isAbortError,
  mergeProviderOptions,
  parseToolCall,
  prepareTools,
  stepCountIs,
  stepResult,
  stopConditionMet,
  toResponseMessages,
  usageOf,
  withRetries,
} from './steps';
import type {
  AsyncIterableStream,
  LanguageModelUsage,
  StepResult,
  StreamTextResult,
  TextStreamPart,
  ToolChoice,
  ToolSet,
  TypedToolCall,
  TypedToolError,
  TypedToolResult,
} from './types';

export interface StreamTextParams<TOOLS extends ToolSet = ToolSet> extends CallParams<TOOLS> {
  includeRawChunks?: boolean;
  onError?: (event: { error: unknown }) => void | PromiseLike<void>;
  onChunk?: (event: { chunk: TextStreamPart }) => void | PromiseLike<void>;
  onFinish?: (
    event: StepResult & { steps: StepResult[]; totalUsage: LanguageModelUsage },
  ) => void | PromiseLike<void>;
  onAbort?: (event: { steps: StepResult[] }) => void | PromiseLike<void>;
}

/** Parts kept as they arrive, read by any number of readers from the start. */
class PartLog<T> {
  private readonly parts: T[] = [];
  private closed = false;
  private readonly waiting = new Set<() => void>();

  push(part: T): void {
    if (this.closed) return;
    this.parts.push(part);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  private wake(): void {
    for (const resolve of this.waiting) resolve();
    this.waiting.clear();
  }

  stream<U>(map: (part: T) => U | undefined): AsyncIterableStream<U> {
    let index = 0;
    const stream = new ReadableStream<U>({
      pull: async (controller) => {
        for (;;) {
          while (index < this.parts.length) {
            const mapped = map(this.parts[index++]);
            if (mapped !== undefined) {
              controller.enqueue(mapped);
              return;
            }
          }
          if (this.closed) {
            controller.close();
            return;
          }
          await new Promise<void>((resolve) => this.waiting.add(resolve));
        }
      },
    });
    const iterable = stream as AsyncIterableStream<U>;
    if (!(Symbol.asyncIterator in iterable)) {
      Object.defineProperty(iterable, Symbol.asyncIterator, {
        value: async function* () {
          const reader = stream.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) return;
              yield value;
            }
          } finally {
            reader.releaseLock();
          }
        },
      });
    }
    return iterable;
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

/** A promise nobody reads must not raise an unhandled rejection. */
function settle<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A promise nobody reads must not raise an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

type Outcome = {
  steps: StepResult[];
  totalUsage: LanguageModelUsage;
};

export function streamText<TOOLS extends ToolSet = ToolSet>(
  params: StreamTextParams<TOOLS>,
): StreamTextResult<TOOLS> {
  const log = new PartLog<TextStreamPart>();
  const outcome = deferred<Outcome>();
  const onError =
    params.onError ??
    (({ error }: { error: unknown }) => {
      console.error(error);
    });

  const emit = async (part: TextStreamPart) => {
    log.push(part);
    if (params.onChunk && part.type !== 'start' && part.type !== 'finish') {
      await params.onChunk({ chunk: part });
    }
  };

  void run(params, emit, onError).then(
    (result) => {
      log.close();
      if (result) outcome.resolve(result);
      else outcome.reject(new Error('No output generated.'));
    },
    (error) => {
      log.close();
      outcome.reject(error);
    },
  );

  const last = outcome.promise.then(({ steps }) => steps[steps.length - 1]);
  last.catch(() => undefined);
  const from = <T>(pick: (step: StepResult) => T): Promise<T> => {
    const promise = last.then(pick);
    promise.catch(() => undefined);
    return promise;
  };

  return {
    get fullStream() {
      return log.stream((part) => part);
    },
    get textStream() {
      return log.stream((part) => (part.type === 'text-delta' ? part.text : undefined));
    },
    text: from((step) => step.text),
    reasoningText: from((step) => step.reasoningText),
    content: from((step) => step.content),
    toolCalls: from((step) => step.toolCalls),
    toolResults: from((step) => step.toolResults),
    finishReason: from((step) => step.finishReason),
    usage: from((step) => step.usage),
    totalUsage: settle(outcome.promise.then(({ totalUsage }) => totalUsage)),
    steps: settle(outcome.promise.then(({ steps }) => steps)),
    response: from((step) => step.response),
    providerMetadata: from((step) => step.providerMetadata),
    warnings: from((step) => step.warnings),
    async consumeStream(options) {
      try {
        for await (const _part of log.stream((part) => part)) {
          // drain
        }
      } catch (error) {
        options?.onError?.(error);
      }
    },
  };
}

async function run<TOOLS extends ToolSet>(
  params: StreamTextParams<TOOLS>,
  emit: (part: TextStreamPart) => Promise<void>,
  onError: (event: { error: unknown }) => void | PromiseLike<void>,
): Promise<Outcome | undefined> {
  const {
    model,
    tools,
    toolChoice,
    system,
    prompt,
    messages,
    abortSignal,
    headers,
    providerOptions,
    activeTools,
  } = params;
  const prepareStep = params.prepareStep ?? params.experimental_prepareStep;
  const stopConditions = asArray(params.stopWhen ?? stepCountIs(1));
  const steps: StepResult[] = [];

  const fail = async (error: unknown) => {
    await onError({ error });
    await emit({ type: 'error', error });
  };

  let maxRetries: number;
  let settings: ReturnType<typeof callSettingsOf>;
  let initial: ReturnType<typeof standardizePrompt>;
  try {
    maxRetries = checkMaxRetries(params.maxRetries);
    settings = callSettingsOf(params);
    initial = standardizePrompt({ system, prompt, messages });
  } catch (error) {
    await fail(error);
    return undefined;
  }
  let context = params.experimental_context;
  const responseMessages: StepResult['response']['messages'] = [];
  let clientCalls: TypedToolCall[] = [];
  let clientOutputs: Array<TypedToolResult | TypedToolError> = [];

  await emit({ type: 'start' });
  try {
    do {
      const stepInput = [...initial.messages, ...responseMessages];
      const prepared =
        (await prepareStep?.({
          model,
          steps,
          stepNumber: steps.length,
          messages: stepInput,
          experimental_context: context,
        })) || undefined;
      const stepModel = prepared?.model ?? model;
      const modelPrompt = toModelPrompt({
        system: prepared?.system ?? initial.system,
        messages: prepared?.messages ?? stepInput,
      });
      context = prepared?.experimental_context ?? context;
      const { tools: stepTools, toolChoice: stepToolChoice } = await prepareTools(
        tools,
        (prepared?.toolChoice ?? toolChoice) as ToolChoice | undefined,
        prepared?.activeTools ?? activeTools,
      );

      let started;
      try {
        started = await withRetries(
          () =>
            stepModel.doStream({
              ...settings,
              tools: stepTools,
              toolChoice: stepToolChoice,
              prompt: modelPrompt,
              providerOptions: mergeProviderOptions(providerOptions, prepared?.providerOptions),
              abortSignal,
              headers,
              ...(params.includeRawChunks ? { includeRawChunks: true } : {}),
            }),
          { maxRetries, abortSignal },
        );
      } catch (error) {
        if (isAbortError(error) || abortSignal?.aborted) {
          await emit({ type: 'abort' });
          await params.onAbort?.({ steps });
          return undefined;
        }
        await fail(error);
        return undefined;
      }

      // The step, as its parts arrive.
      const modelContent: LanguageModelV3Content[] = [];
      const openText = new Map<
        string,
        { type: 'text' | 'reasoning'; text: string; providerMetadata?: ProviderMetadata }
      >();
      const calls: TypedToolCall[] = [];
      const running: Array<Promise<TypedToolResult | TypedToolError | undefined>> = [];
      let warnings: LanguageModelV3CallWarning[] = [];
      let stepStarted = false;
      let finishReason: LanguageModelV3FinishReason | undefined;
      let usage: LanguageModelV3Usage | undefined;
      let providerMetadata: ProviderMetadata | undefined;
      const metadata: { id?: string; timestamp?: Date; modelId?: string } = {};

      const startStep = async () => {
        if (stepStarted) return;
        stepStarted = true;
        await emit({ type: 'start-step', request: started.request ?? {}, warnings });
      };
      const textEntry = (kind: 'text' | 'reasoning', id: string) => {
        const key = `${kind}:${id}`;
        let entry = openText.get(key);
        if (!entry) {
          entry = { type: kind, text: '' };
          openText.set(key, entry);
          modelContent.push(entry);
        }
        return entry;
      };

      const reader = started.stream.getReader();
      let aborted = false;
      try {
        for (;;) {
          if (abortSignal?.aborted) {
            aborted = true;
            break;
          }
          const { done, value } = await reader.read();
          if (done) break;
          const part = value as LanguageModelV3StreamPart;
          if (part.type === 'stream-start') {
            warnings = part.warnings ?? [];
            await startStep();
            continue;
          }
          if (part.type === 'response-metadata') {
            if (part.id) metadata.id = part.id;
            if (part.timestamp) metadata.timestamp = part.timestamp;
            if (part.modelId) metadata.modelId = part.modelId;
            continue;
          }
          await startStep();
          switch (part.type) {
            case 'text-start':
            case 'reasoning-start': {
              const entry = textEntry(part.type === 'text-start' ? 'text' : 'reasoning', part.id);
              if (part.providerMetadata) entry.providerMetadata = part.providerMetadata;
              await emit(part);
              break;
            }
            case 'text-end':
            case 'reasoning-end': {
              const entry = textEntry(part.type === 'text-end' ? 'text' : 'reasoning', part.id);
              if (part.providerMetadata) entry.providerMetadata = part.providerMetadata;
              await emit(part);
              break;
            }
            case 'text-delta':
            case 'reasoning-delta': {
              const kind = part.type === 'text-delta' ? 'text' : 'reasoning';
              textEntry(kind, part.id).text += part.delta;
              if (part.delta.length > 0) {
                await emit({
                  type: part.type,
                  id: part.id,
                  text: part.delta,
                  ...(part.providerMetadata ? { providerMetadata: part.providerMetadata } : {}),
                });
              }
              break;
            }
            case 'tool-input-start':
            case 'tool-input-delta':
            case 'tool-input-end':
              await emit(part);
              break;
            case 'tool-call': {
              modelContent.push(part);
              const call = await parseToolCall(part, tools);
              calls.push(call);
              await emit(call);
              if (call.invalid) {
                const failure = invalidCallError(call);
                running.push(Promise.resolve(failure));
              } else if (tools && !call.providerExecuted) {
                running.push(
                  executeToolCall(call, tools, {
                    messages: stepInput,
                    abortSignal,
                    experimental_context: context,
                  }),
                );
              }
              break;
            }
            case 'tool-result':
              modelContent.push(part);
              await emit({
                type: part.isError ? 'tool-error' : 'tool-result',
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                input: calls.find((call) => call.toolCallId === part.toolCallId)?.input,
                ...(part.isError ? { error: part.result } : { output: part.result }),
                providerExecuted: true,
              } as TypedToolResult | TypedToolError);
              break;
            case 'file':
              modelContent.push(part);
              await emit({
                type: 'file',
                file: {
                  base64:
                    typeof part.data === 'string'
                      ? part.data
                      : Buffer.from(part.data).toString('base64'),
                  mediaType: part.mediaType,
                },
              });
              break;
            case 'source':
              modelContent.push(part);
              await emit(part as TextStreamPart);
              break;
            case 'finish':
              finishReason = part.finishReason;
              usage = part.usage;
              providerMetadata = part.providerMetadata;
              break;
            case 'raw':
              if (params.includeRawChunks) await emit(part);
              break;
            case 'error':
              await fail(part.error);
              break;
          }
        }
      } catch (error) {
        if (isAbortError(error) || abortSignal?.aborted) aborted = true;
        else {
          await fail(error);
          finishReason ??= { unified: 'error', raw: undefined };
        }
      } finally {
        reader.releaseLock?.();
      }
      if (aborted) {
        await reader.cancel?.().catch(() => undefined);
        await emit({ type: 'abort' });
        await params.onAbort?.({ steps });
        return undefined;
      }
      await startStep();

      clientCalls = calls.filter((call) => !call.providerExecuted);
      clientOutputs = [];
      for (const output of await Promise.all(running)) {
        if (!output) continue;
        clientOutputs.push(output);
        await emit(output);
      }

      const content = stepContent(modelContent, calls, clientOutputs);
      responseMessages.push(...(await toResponseMessages(content, tools)));
      const response = {
        id: metadata.id ?? generateId('resp'),
        timestamp: metadata.timestamp ?? new Date(),
        modelId: metadata.modelId ?? stepModel.modelId,
        headers: started.response?.headers,
      };
      const step = stepResult({
        stepNumber: steps.length,
        model: { provider: stepModel.provider, modelId: stepModel.modelId },
        content,
        finishReason: finishReason ?? { unified: 'other', raw: undefined },
        usage: usageOf(usage),
        warnings,
        request: started.request ?? {},
        response: { ...response, messages: structuredClone(responseMessages) },
        providerMetadata,
      });
      steps.push(step);
      const reason = finishReasonOf(finishReason ?? { unified: 'other', raw: undefined });
      await emit({
        type: 'finish-step',
        response,
        usage: step.usage,
        finishReason: reason.finishReason,
        rawFinishReason: reason.rawFinishReason,
        providerMetadata,
      });
      await params.onStepFinish?.(step);
    } while (
      clientCalls.length > 0 &&
      clientOutputs.length === clientCalls.length &&
      !(await stopConditionMet(stopConditions, steps))
    );
  } catch (error) {
    await fail(error);
    return undefined;
  }

  const last = steps[steps.length - 1];
  const totalUsage = steps.reduce((total, step) => addUsage(total, step.usage), emptyUsage());
  await emit({
    type: 'finish',
    finishReason: last.finishReason,
    rawFinishReason: last.rawFinishReason,
    totalUsage,
  });
  try {
    await params.onFinish?.({ ...last, steps, totalUsage });
  } catch (error) {
    await fail(error);
  }
  return { steps, totalUsage };
}
