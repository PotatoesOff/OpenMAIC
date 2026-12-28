/** What generateText and streamText share: retries, usage, tool calls, steps. */
import {
  APICallError,
  InvalidToolInputError,
  NoSuchToolError,
  RetryError,
  errorMessage,
  type JSONValue,
  type LanguageModel,
  type LanguageModelV3CallOptions,
  type LanguageModelV3CallWarning,
  type LanguageModelV3Content,
  type LanguageModelV3FinishReason,
  type LanguageModelV3FunctionTool,
  type LanguageModelV3ToolChoice,
  type LanguageModelV3Usage,
  type ProviderMetadata,
  type ProviderOptions,
} from './provider';
import { asSchema } from './tool';
import type {
  AssistantModelMessage,
  LanguageModelUsage,
  ModelMessage,
  StepContentPart,
  StepResponse,
  StepResult,
  StopCondition,
  ToolChoice,
  ToolModelMessage,
  ToolResultOutput,
  ToolSet,
  TypedToolCall,
  TypedToolError,
  TypedToolResult,
} from './types';

// ---------------------------------------------------------------------------
// Retries
// ---------------------------------------------------------------------------

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' ||
      error.name === 'ResponseAborted' ||
      error.name === 'TimeoutError')
  );
}

function retryDelay(error: APICallError, backoff: number): number {
  const headers = error.responseHeaders;
  if (!headers) return backoff;
  let ms: number | undefined;
  const retryAfterMs = headers['retry-after-ms'];
  if (retryAfterMs) {
    const parsed = parseFloat(retryAfterMs);
    if (!Number.isNaN(parsed)) ms = parsed;
  }
  const retryAfter = headers['retry-after'];
  if (retryAfter && ms === undefined) {
    const seconds = parseFloat(retryAfter);
    ms = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000;
  }
  return ms != null && !Number.isNaN(ms) && ms >= 0 && (ms < 60_000 || ms < backoff) ? ms : backoff;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

/**
 * Call `f`, retrying a retryable provider error with exponential backoff (2 s,
 * then twice as long, or the provider's retry-after), `maxRetries` times. All
 * attempts failing raise a {@link RetryError}; a first attempt that fails with
 * an error no retry helps raises that error itself.
 */
export async function withRetries<T>(
  f: () => PromiseLike<T>,
  { maxRetries, abortSignal }: { maxRetries: number; abortSignal?: AbortSignal },
): Promise<T> {
  const errors: unknown[] = [];
  let backoff = 2000;
  for (;;) {
    try {
      return await f();
    } catch (error) {
      if (isAbortError(error) || maxRetries === 0) throw error;
      errors.push(error);
      const tries = errors.length;
      if (tries > maxRetries) {
        throw new RetryError({
          message: `Failed after ${tries} attempts. Last error: ${errorMessage(error)}`,
          reason: 'maxRetriesExceeded',
          errors: [...errors],
        });
      }
      if (APICallError.isInstance(error) && error.isRetryable === true) {
        await wait(retryDelay(error, backoff), abortSignal);
        backoff *= 2;
        continue;
      }
      if (tries === 1) throw error;
      throw new RetryError({
        message: `Failed after ${tries} attempts with non-retryable error: '${errorMessage(error)}'`,
        reason: 'errorNotRetryable',
        errors: [...errors],
      });
    }
  }
}

export function checkMaxRetries(maxRetries: number | undefined): number {
  if (maxRetries == null) return 2;
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new Error('maxRetries must be an integer >= 0');
  }
  return maxRetries;
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

function add(a: number | undefined, b: number | undefined): number | undefined {
  return a == null && b == null ? undefined : (a ?? 0) + (b ?? 0);
}

export function usageOf(usage: LanguageModelV3Usage | undefined): LanguageModelUsage {
  const input = usage?.inputTokens;
  const output = usage?.outputTokens;
  return {
    inputTokens: input?.total,
    inputTokenDetails: {
      noCacheTokens: input?.noCache,
      cacheReadTokens: input?.cacheRead,
      cacheWriteTokens: input?.cacheWrite,
    },
    outputTokens: output?.total,
    outputTokenDetails: { textTokens: output?.text, reasoningTokens: output?.reasoning },
    totalTokens: add(input?.total, output?.total),
    raw: usage?.raw,
    reasoningTokens: output?.reasoning,
    cachedInputTokens: input?.cacheRead,
  };
}

export function emptyUsage(): LanguageModelUsage {
  return {
    inputTokens: undefined,
    outputTokens: undefined,
    totalTokens: undefined,
    reasoningTokens: undefined,
    cachedInputTokens: undefined,
  };
}

export function addUsage(a: LanguageModelUsage, b: LanguageModelUsage): LanguageModelUsage {
  return {
    inputTokens: add(a.inputTokens, b.inputTokens),
    inputTokenDetails: {
      noCacheTokens: add(a.inputTokenDetails?.noCacheTokens, b.inputTokenDetails?.noCacheTokens),
      cacheReadTokens: add(
        a.inputTokenDetails?.cacheReadTokens,
        b.inputTokenDetails?.cacheReadTokens,
      ),
      cacheWriteTokens: add(
        a.inputTokenDetails?.cacheWriteTokens,
        b.inputTokenDetails?.cacheWriteTokens,
      ),
    },
    outputTokens: add(a.outputTokens, b.outputTokens),
    outputTokenDetails: {
      textTokens: add(a.outputTokenDetails?.textTokens, b.outputTokenDetails?.textTokens),
      reasoningTokens: add(
        a.outputTokenDetails?.reasoningTokens,
        b.outputTokenDetails?.reasoningTokens,
      ),
    },
    totalTokens: add(a.totalTokens, b.totalTokens),
    reasoningTokens: add(a.reasoningTokens, b.reasoningTokens),
    cachedInputTokens: add(a.cachedInputTokens, b.cachedInputTokens),
  };
}

export function finishReasonOf(reason: LanguageModelV3FinishReason | string | undefined): {
  finishReason: StepResult['finishReason'];
  rawFinishReason: string | undefined;
} {
  if (reason == null) return { finishReason: 'unknown', rawFinishReason: undefined };
  if (typeof reason === 'string') {
    return { finishReason: reason as StepResult['finishReason'], rawFinishReason: reason };
  }
  return { finishReason: reason.unified, rawFinishReason: reason.raw };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export async function prepareTools(
  tools: ToolSet | undefined,
  toolChoice: ToolChoice | undefined,
  activeTools: string[] | undefined,
): Promise<{
  tools: LanguageModelV3FunctionTool[] | undefined;
  toolChoice: LanguageModelV3ToolChoice | undefined;
}> {
  if (!tools || Object.keys(tools).length === 0) return { tools: undefined, toolChoice: undefined };
  const entries = Object.entries(tools).filter(
    ([name]) => !activeTools || activeTools.includes(name),
  );
  const prepared: LanguageModelV3FunctionTool[] = [];
  for (const [name, definition] of entries) {
    prepared.push({
      type: 'function',
      name,
      description: definition.description,
      inputSchema: (await asSchema(definition.inputSchema).jsonSchema) as Record<string, unknown>,
      ...(definition.providerOptions ? { providerOptions: definition.providerOptions } : {}),
    });
  }
  const choice: LanguageModelV3ToolChoice =
    toolChoice == null
      ? { type: 'auto' }
      : typeof toolChoice === 'string'
        ? { type: toolChoice }
        : { type: 'tool', toolName: toolChoice.toolName };
  return { tools: prepared, toolChoice: choice };
}

function parseJson(
  text: string,
): { success: true; value: unknown } | { success: false; error: unknown } {
  try {
    return { success: true, value: JSON.parse(text) };
  } catch (error) {
    return { success: false, error };
  }
}

/** A model's tool call, its input parsed and checked against the tool's schema. */
export async function parseToolCall(
  call: Extract<LanguageModelV3Content, { type: 'tool-call' }>,
  tools: ToolSet | undefined,
): Promise<TypedToolCall> {
  const definition = tools?.[call.toolName];
  try {
    if (!definition) {
      throw new NoSuchToolError({
        toolName: call.toolName,
        availableTools: tools ? Object.keys(tools) : undefined,
      });
    }
    const raw = typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {});
    const parsed = raw.trim() === '' ? { success: true as const, value: {} } : parseJson(raw);
    if (!parsed.success) {
      throw new InvalidToolInputError({
        toolName: call.toolName,
        toolInput: raw,
        cause: parsed.error,
      });
    }
    const schema = asSchema(definition.inputSchema);
    let input = parsed.value;
    if (schema.validate) {
      const checked = await schema.validate(input);
      if (!checked.success) {
        throw new InvalidToolInputError({
          toolName: call.toolName,
          toolInput: raw,
          cause: checked.error,
        });
      }
      input = checked.value;
    }
    return {
      type: 'tool-call',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input,
      ...(call.providerExecuted ? { providerExecuted: true } : {}),
      ...(call.providerMetadata ? { providerMetadata: call.providerMetadata } : {}),
      ...(definition.title ? { title: definition.title } : {}),
    };
  } catch (error) {
    const parsed = typeof call.input === 'string' ? parseJson(call.input) : undefined;
    return {
      type: 'tool-call',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: parsed?.success ? parsed.value : call.input,
      dynamic: true,
      invalid: true,
      error,
      ...(call.providerMetadata ? { providerMetadata: call.providerMetadata } : {}),
    };
  }
}

/** Run the tool of a valid call; `undefined` when the tool has no `execute`. */
export async function executeToolCall(
  call: TypedToolCall,
  tools: ToolSet,
  options: { messages: ModelMessage[]; abortSignal?: AbortSignal; experimental_context?: unknown },
): Promise<TypedToolResult | TypedToolError | undefined> {
  const definition = tools[call.toolName];
  if (!definition?.execute) return undefined;
  try {
    const output = await definition.execute(call.input, {
      toolCallId: call.toolCallId,
      messages: options.messages,
      abortSignal: options.abortSignal,
      experimental_context: options.experimental_context,
    });
    return {
      type: 'tool-result',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
      output,
      ...(call.dynamic ? { dynamic: true } : {}),
    };
  } catch (error) {
    return {
      type: 'tool-error',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
      error,
      ...(call.dynamic ? { dynamic: true } : {}),
    };
  }
}

/** The error of an invalid call, as the tool's error output. */
export function invalidCallError(call: TypedToolCall): TypedToolError {
  return {
    type: 'tool-error',
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    input: call.input,
    error: errorMessage(call.error),
    dynamic: true,
  };
}

function toJsonValue(value: unknown): JSONValue {
  return value === undefined ? null : (value as JSONValue);
}

async function toolModelOutput(
  part: TypedToolResult | TypedToolError,
  tools: ToolSet | undefined,
): Promise<ToolResultOutput> {
  if (part.type === 'tool-error') return { type: 'error-json', value: toJsonValue(part.error) };
  const definition = tools?.[part.toolName];
  if (definition?.toModelOutput) {
    return definition.toModelOutput({
      toolCallId: part.toolCallId,
      input: part.input,
      output: part.output,
    });
  }
  return typeof part.output === 'string'
    ? { type: 'text', value: part.output }
    : { type: 'json', value: toJsonValue(part.output) };
}

/** A step's content as the messages the next step and the caller get. */
export async function toResponseMessages(
  content: StepContentPart[],
  tools: ToolSet | undefined,
): Promise<Array<AssistantModelMessage | ToolModelMessage>> {
  const assistant: Exclude<AssistantModelMessage['content'], string> = [];
  const results: ToolModelMessage['content'] = [];
  for (const part of content) {
    switch (part.type) {
      case 'text':
        if (part.text.length > 0) {
          assistant.push({ type: 'text', text: part.text, providerOptions: part.providerMetadata });
        }
        break;
      case 'reasoning':
        assistant.push({
          type: 'reasoning',
          text: part.text,
          providerOptions: part.providerMetadata,
        });
        break;
      case 'file':
        assistant.push({
          type: 'file',
          data: part.file.base64,
          mediaType: part.file.mediaType,
          providerOptions: part.providerMetadata,
        });
        break;
      case 'tool-call':
        assistant.push({
          type: 'tool-call',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.invalid && typeof part.input !== 'object' ? {} : part.input,
          providerExecuted: part.providerExecuted,
          providerOptions: part.providerMetadata,
        });
        break;
      case 'tool-result':
      case 'tool-error':
        results.push({
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: await toolModelOutput(part, tools),
        });
        break;
    }
  }
  const messages: Array<AssistantModelMessage | ToolModelMessage> = [];
  if (assistant.length > 0) messages.push({ role: 'assistant', content: assistant });
  if (results.length > 0) messages.push({ role: 'tool', content: results });
  return messages;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export function stepResult(input: {
  stepNumber: number;
  model: { provider: string; modelId: string };
  content: StepContentPart[];
  finishReason: LanguageModelV3FinishReason | string | undefined;
  usage: LanguageModelUsage;
  warnings: LanguageModelV3CallWarning[] | undefined;
  request: { body?: unknown };
  response: StepResponse;
  providerMetadata: ProviderMetadata | undefined;
}): StepResult {
  const { content } = input;
  const reasoning = content.filter(
    (part): part is Extract<StepContentPart, { type: 'reasoning' }> => part.type === 'reasoning',
  );
  const toolCalls = content.filter((part): part is TypedToolCall => part.type === 'tool-call');
  const toolResults = content.filter(
    (part): part is TypedToolResult => part.type === 'tool-result',
  );
  const { finishReason, rawFinishReason } = finishReasonOf(input.finishReason);
  return {
    stepNumber: input.stepNumber,
    model: input.model,
    content,
    text: content
      .filter((part): part is Extract<StepContentPart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join(''),
    reasoning,
    reasoningText: reasoning.length ? reasoning.map((part) => part.text).join('') : undefined,
    files: content
      .filter((part): part is Extract<StepContentPart, { type: 'file' }> => part.type === 'file')
      .map((part) => part.file),
    sources: content.filter(
      (part): part is Extract<StepContentPart, { type: 'source' }> => part.type === 'source',
    ),
    toolCalls,
    staticToolCalls: toolCalls.filter((call) => !call.dynamic),
    dynamicToolCalls: toolCalls.filter((call) => call.dynamic),
    toolResults,
    staticToolResults: toolResults.filter((result) => !result.dynamic),
    dynamicToolResults: toolResults.filter((result) => result.dynamic),
    finishReason,
    rawFinishReason,
    usage: input.usage,
    warnings: input.warnings,
    request: input.request,
    response: input.response,
    providerMetadata: input.providerMetadata,
  };
}

/** Stop once the call has made `count` steps. */
export function stepCountIs(count: number): StopCondition {
  return ({ steps }) => steps.length === count;
}

/** Stop once a step called the tool `name`. */
export function hasToolCall(name: string): StopCondition {
  return ({ steps }) => steps.at(-1)?.toolCalls.some((call) => call.toolName === name) ?? false;
}

export async function stopConditionMet(
  conditions: StopCondition[],
  steps: StepResult[],
): Promise<boolean> {
  const results = await Promise.all(conditions.map((condition) => condition({ steps })));
  return results.some(Boolean);
}

export function asArray<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

export function mergeProviderOptions(
  base: ProviderOptions | undefined,
  overrides: ProviderOptions | undefined,
): ProviderOptions | undefined {
  if (!overrides) return base;
  if (!base) return overrides;
  const merged: ProviderOptions = { ...base };
  for (const [provider, options] of Object.entries(overrides)) {
    merged[provider] = { ...(merged[provider] ?? {}), ...options };
  }
  return merged;
}

/** The settings of a call that go to the model as they are. */
export interface CallSettings {
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  stopSequences?: string[];
  seed?: number;
}

export function callSettingsOf(settings: CallSettings): Partial<LanguageModelV3CallOptions> {
  if (settings.maxOutputTokens != null) {
    if (!Number.isInteger(settings.maxOutputTokens) || settings.maxOutputTokens < 1) {
      throw new Error('maxOutputTokens must be an integer >= 1');
    }
  }
  const out: Partial<LanguageModelV3CallOptions> = {};
  for (const key of [
    'maxOutputTokens',
    'temperature',
    'topP',
    'topK',
    'presencePenalty',
    'frequencyPenalty',
    'stopSequences',
    'seed',
  ] as const) {
    if (settings[key] !== undefined) (out as Record<string, unknown>)[key] = settings[key];
  }
  return out;
}

let idCounter = 0;
export function generateId(prefix = 'msg'): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}${idCounter.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export type { LanguageModel };
