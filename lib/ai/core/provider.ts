/**
 * The model interface every chat call runs on, and the errors it raises.
 *
 * OpenMAIC used the AI SDK for these. Its models now all come from pi-ai
 * (lib/ai/pi/language-model.ts), so this module keeps only the part of that
 * interface the code uses: the shape of a model's `doGenerate` and `doStream`
 * (the AI SDK's version 3 specification, unchanged, so the call sites and their
 * tests keep working) and the two errors the retry and fallback logic reads.
 */

export type JSONValue =
  | null
  | string
  | number
  | boolean
  | { [key: string]: JSONValue | undefined }
  | JSONValue[];

export type ProviderOptions = Record<string, Record<string, JSONValue | undefined>>;
export type ProviderMetadata = Record<string, Record<string, JSONValue | undefined>>;
export type Headers = Record<string, string | undefined>;

export type DataContent = string | Uint8Array | ArrayBuffer | Buffer;

export interface LanguageModelV3TextPart {
  type: 'text';
  text: string;
  providerOptions?: ProviderOptions;
}
export interface LanguageModelV3ReasoningPart {
  type: 'reasoning';
  text: string;
  providerOptions?: ProviderOptions;
}
export interface LanguageModelV3FilePart {
  type: 'file';
  filename?: string;
  data: string | Uint8Array | URL;
  mediaType: string;
  providerOptions?: ProviderOptions;
}
export interface LanguageModelV3ToolCallPart {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
  providerExecuted?: boolean;
  providerOptions?: ProviderOptions;
}
export type LanguageModelV3ToolResultOutput =
  | { type: 'text'; value: string; providerOptions?: ProviderOptions }
  | { type: 'json'; value: JSONValue; providerOptions?: ProviderOptions }
  | { type: 'execution-denied'; reason?: string; providerOptions?: ProviderOptions }
  | { type: 'error-text'; value: string; providerOptions?: ProviderOptions }
  | { type: 'error-json'; value: JSONValue; providerOptions?: ProviderOptions }
  | {
      type: 'content';
      value: Array<
        | { type: 'text'; text: string; providerOptions?: ProviderOptions }
        | {
            type: 'file-data' | 'image-data';
            data: string;
            mediaType: string;
            filename?: string;
            providerOptions?: ProviderOptions;
          }
        | { type: 'file-url' | 'image-url'; url: string; providerOptions?: ProviderOptions }
        | { type: 'custom'; providerOptions?: ProviderOptions }
      >;
    };
export interface LanguageModelV3ToolResultPart {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: LanguageModelV3ToolResultOutput;
  providerOptions?: ProviderOptions;
}

export type LanguageModelV3Message =
  | { role: 'system'; content: string; providerOptions?: ProviderOptions }
  | {
      role: 'user';
      content: Array<LanguageModelV3TextPart | LanguageModelV3FilePart>;
      providerOptions?: ProviderOptions;
    }
  | {
      role: 'assistant';
      content: Array<
        | LanguageModelV3TextPart
        | LanguageModelV3FilePart
        | LanguageModelV3ReasoningPart
        | LanguageModelV3ToolCallPart
        | LanguageModelV3ToolResultPart
      >;
      providerOptions?: ProviderOptions;
    }
  | {
      role: 'tool';
      content: Array<LanguageModelV3ToolResultPart>;
      providerOptions?: ProviderOptions;
    };
export type LanguageModelV3Prompt = LanguageModelV3Message[];

export interface LanguageModelV3FunctionTool {
  type: 'function';
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  providerOptions?: ProviderOptions;
}
export interface LanguageModelV3ProviderTool {
  type: 'provider';
  id: `${string}.${string}`;
  name: string;
  args: Record<string, unknown>;
}
export type LanguageModelV3ToolChoice =
  | { type: 'auto' }
  | { type: 'none' }
  | { type: 'required' }
  | { type: 'tool'; toolName: string };

export interface LanguageModelV3CallOptions {
  prompt: LanguageModelV3Prompt;
  maxOutputTokens?: number;
  temperature?: number;
  stopSequences?: string[];
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  responseFormat?:
    | { type: 'text' }
    | { type: 'json'; schema?: Record<string, unknown>; name?: string; description?: string };
  seed?: number;
  tools?: Array<LanguageModelV3FunctionTool | LanguageModelV3ProviderTool>;
  toolChoice?: LanguageModelV3ToolChoice;
  includeRawChunks?: boolean;
  abortSignal?: AbortSignal;
  headers?: Headers;
  providerOptions?: ProviderOptions;
}

export type LanguageModelV3CallWarning =
  | { type: 'unsupported'; feature: string; details?: string }
  | { type: 'compatibility'; feature: string; details?: string }
  | { type: 'other'; message: string };

export type UnifiedFinishReason =
  | 'stop'
  | 'length'
  | 'content-filter'
  | 'tool-calls'
  | 'error'
  | 'other';
export interface LanguageModelV3FinishReason {
  unified: UnifiedFinishReason;
  raw: string | undefined;
}

export interface LanguageModelV3Usage {
  inputTokens: {
    total: number | undefined;
    noCache: number | undefined;
    cacheRead: number | undefined;
    cacheWrite: number | undefined;
  };
  outputTokens: {
    total: number | undefined;
    text: number | undefined;
    reasoning: number | undefined;
  };
  raw?: Record<string, JSONValue>;
}

export type LanguageModelV3Content =
  | { type: 'text'; text: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning'; text: string; providerMetadata?: ProviderMetadata }
  | {
      type: 'file';
      mediaType: string;
      data: string | Uint8Array;
      providerMetadata?: ProviderMetadata;
    }
  | {
      type: 'tool-call';
      toolCallId: string;
      toolName: string;
      input: string;
      providerExecuted?: boolean;
      dynamic?: boolean;
      providerMetadata?: ProviderMetadata;
    }
  | {
      type: 'tool-result';
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError?: boolean;
      providerMetadata?: ProviderMetadata;
    }
  | { type: 'source'; sourceType: string; id: string; [key: string]: unknown };

export interface LanguageModelV3ResponseMetadata {
  id?: string;
  timestamp?: Date;
  modelId?: string;
}

export interface LanguageModelV3GenerateResult {
  content: LanguageModelV3Content[];
  finishReason: LanguageModelV3FinishReason;
  usage: LanguageModelV3Usage;
  providerMetadata?: ProviderMetadata;
  request?: { body?: unknown };
  response?: LanguageModelV3ResponseMetadata & { headers?: Headers; body?: unknown };
  warnings: LanguageModelV3CallWarning[];
}

export type LanguageModelV3StreamPart =
  | { type: 'text-start'; id: string; providerMetadata?: ProviderMetadata }
  | { type: 'text-delta'; id: string; delta: string; providerMetadata?: ProviderMetadata }
  | { type: 'text-end'; id: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning-start'; id: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning-delta'; id: string; delta: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning-end'; id: string; providerMetadata?: ProviderMetadata }
  | {
      type: 'tool-input-start';
      id: string;
      toolName: string;
      providerMetadata?: ProviderMetadata;
      providerExecuted?: boolean;
      dynamic?: boolean;
    }
  | { type: 'tool-input-delta'; id: string; delta: string; providerMetadata?: ProviderMetadata }
  | { type: 'tool-input-end'; id: string; providerMetadata?: ProviderMetadata }
  | Extract<LanguageModelV3Content, { type: 'tool-call' | 'tool-result' | 'file' | 'source' }>
  | { type: 'stream-start'; warnings: LanguageModelV3CallWarning[] }
  | ({ type: 'response-metadata' } & LanguageModelV3ResponseMetadata)
  | {
      type: 'finish';
      usage: LanguageModelV3Usage;
      finishReason: LanguageModelV3FinishReason;
      providerMetadata?: ProviderMetadata;
    }
  | { type: 'raw'; rawValue: unknown }
  | { type: 'error'; error: unknown };

export interface LanguageModelV3StreamResult {
  stream: ReadableStream<LanguageModelV3StreamPart>;
  request?: { body?: unknown };
  response?: { headers?: Headers };
}

/** A chat model: what pi-ai's adapter and the tests' mock models implement. */
export interface LanguageModelV3 {
  readonly specificationVersion: 'v3';
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls?: Record<string, RegExp[]> | PromiseLike<Record<string, RegExp[]>>;
  doGenerate(options: LanguageModelV3CallOptions): PromiseLike<LanguageModelV3GenerateResult>;
  doStream(options: LanguageModelV3CallOptions): PromiseLike<LanguageModelV3StreamResult>;
}

/** The model a call takes. */
export type LanguageModel = LanguageModelV3;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const MARKER = Symbol.for('vercel.ai.error');

/** The base of the errors below; `isInstance` works across module copies. */
export class AISDKError extends Error {
  readonly [MARKER] = true;
  readonly cause?: unknown;
  constructor({ name, message, cause }: { name: string; message: string; cause?: unknown }) {
    super(message);
    this.name = name;
    this.cause = cause;
  }
  static hasMarker(error: unknown, name?: string): boolean {
    return (
      error != null &&
      typeof error === 'object' &&
      (error as Record<symbol, unknown>)[MARKER] === true &&
      (name === undefined || (error as { name?: unknown }).name === name)
    );
  }
}

/** A provider request that failed: its status, body and whether a retry may help. */
export class APICallError extends AISDKError {
  readonly url: string;
  readonly requestBodyValues: unknown;
  readonly statusCode?: number;
  readonly responseHeaders?: Record<string, string>;
  readonly responseBody?: string;
  readonly isRetryable: boolean;
  readonly data?: unknown;

  constructor({
    message,
    url,
    requestBodyValues,
    statusCode,
    responseHeaders,
    responseBody,
    cause,
    isRetryable = statusCode != null &&
      (statusCode === 408 || statusCode === 409 || statusCode === 429 || statusCode >= 500),
    data,
  }: {
    message: string;
    url: string;
    requestBodyValues: unknown;
    statusCode?: number;
    responseHeaders?: Record<string, string>;
    responseBody?: string;
    cause?: unknown;
    isRetryable?: boolean;
    data?: unknown;
  }) {
    super({ name: 'AI_APICallError', message, cause });
    this.url = url;
    this.requestBodyValues = requestBodyValues;
    this.statusCode = statusCode;
    this.responseHeaders = responseHeaders;
    this.responseBody = responseBody;
    this.isRetryable = isRetryable;
    this.data = data;
  }

  static isInstance(error: unknown): error is APICallError {
    return AISDKError.hasMarker(error, 'AI_APICallError');
  }
}

export type RetryErrorReason = 'maxRetriesExceeded' | 'errorNotRetryable' | 'abort';

/** Every attempt of a call failed: the errors, in order. */
export class RetryError extends AISDKError {
  readonly reason: RetryErrorReason;
  readonly lastError: unknown;
  readonly errors: unknown[];

  constructor({
    message,
    reason,
    errors,
  }: {
    message: string;
    reason: RetryErrorReason;
    errors: unknown[];
  }) {
    super({ name: 'AI_RetryError', message });
    this.reason = reason;
    this.errors = errors;
    this.lastError = errors[errors.length - 1];
  }

  static isInstance(error: unknown): error is RetryError {
    return AISDKError.hasMarker(error, 'AI_RetryError');
  }
}

/** A tool call that names no tool the call offered. */
export class NoSuchToolError extends AISDKError {
  readonly toolName: string;
  constructor({ toolName, availableTools }: { toolName: string; availableTools?: string[] }) {
    super({
      name: 'AI_NoSuchToolError',
      message: `Model tried to call unavailable tool '${toolName}'. ${
        availableTools?.length
          ? `Available tools: ${availableTools.join(', ')}.`
          : 'No tools are available.'
      }`,
    });
    this.toolName = toolName;
  }
  static isInstance(error: unknown): error is NoSuchToolError {
    return AISDKError.hasMarker(error, 'AI_NoSuchToolError');
  }
}

/** A tool call whose input the tool's schema refused. */
export class InvalidToolInputError extends AISDKError {
  readonly toolName: string;
  readonly toolInput: string;
  constructor({
    toolName,
    toolInput,
    cause,
  }: {
    toolName: string;
    toolInput: string;
    cause: unknown;
  }) {
    super({
      name: 'AI_InvalidToolInputError',
      message: `Invalid input for tool ${toolName}: ${errorMessage(cause)}`,
      cause,
    });
    this.toolName = toolName;
    this.toolInput = toolInput;
  }
  static isInstance(error: unknown): error is InvalidToolInputError {
    return AISDKError.hasMarker(error, 'AI_InvalidToolInputError');
  }
}

export function errorMessage(error: unknown): string {
  if (error == null) return 'unknown error';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return JSON.stringify(error);
}
