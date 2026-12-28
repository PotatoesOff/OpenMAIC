/* eslint-disable @typescript-eslint/no-explicit-any -- a tool's input and output are typed by the tool's own schema and code. */
/** The message, tool, step and usage types of OpenMAIC's chat calls. */
import type {
  DataContent,
  JSONValue,
  LanguageModel,
  LanguageModelV3CallWarning,
  LanguageModelV3ToolResultOutput,
  ProviderMetadata,
  ProviderOptions,
  UnifiedFinishReason,
} from './provider';

export type { JSONValue, ProviderMetadata, ProviderOptions };

export interface TextPart {
  type: 'text';
  text: string;
  providerOptions?: ProviderOptions;
}
export interface ImagePart {
  type: 'image';
  image: DataContent | URL;
  mediaType?: string;
  providerOptions?: ProviderOptions;
}
export interface FilePart {
  type: 'file';
  data: DataContent | URL;
  filename?: string;
  mediaType: string;
  providerOptions?: ProviderOptions;
}
export interface ReasoningPart {
  type: 'reasoning';
  text: string;
  providerOptions?: ProviderOptions;
}
export interface ToolCallPart {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
  providerExecuted?: boolean;
  providerOptions?: ProviderOptions;
}
export type ToolResultOutput = LanguageModelV3ToolResultOutput;
export interface ToolResultPart {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: ToolResultOutput;
  providerOptions?: ProviderOptions;
}

export interface SystemModelMessage {
  role: 'system';
  content: string;
  providerOptions?: ProviderOptions;
}
export interface UserModelMessage {
  role: 'user';
  content: string | Array<TextPart | ImagePart | FilePart>;
  providerOptions?: ProviderOptions;
}
export interface AssistantModelMessage {
  role: 'assistant';
  content: string | Array<TextPart | FilePart | ReasoningPart | ToolCallPart | ToolResultPart>;
  providerOptions?: ProviderOptions;
}
export interface ToolModelMessage {
  role: 'tool';
  content: Array<ToolResultPart>;
  providerOptions?: ProviderOptions;
}
export type ModelMessage =
  | SystemModelMessage
  | UserModelMessage
  | AssistantModelMessage
  | ToolModelMessage;

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** A JSON schema, optionally with its own validation. */
export interface Schema<T = unknown> {
  readonly _type?: T;
  readonly jsonSchema: Record<string, unknown> | PromiseLike<Record<string, unknown>>;
  readonly validate?: (
    value: unknown,
  ) =>
    | { success: true; value: T }
    | { success: false; error: Error }
    | PromiseLike<{ success: true; value: T } | { success: false; error: Error }>;
}

export interface ToolCallOptions {
  toolCallId: string;
  messages: ModelMessage[];
  abortSignal?: AbortSignal;
  experimental_context?: unknown;
}
export type ToolExecutionOptions = ToolCallOptions;

export interface Tool<INPUT = any, OUTPUT = any> {
  type?: 'function' | 'dynamic';
  description?: string;
  title?: string;
  /** A zod schema, or a schema made with `jsonSchema`. */
  inputSchema: unknown;
  execute?: (input: INPUT, options: ToolCallOptions) => PromiseLike<OUTPUT> | OUTPUT;
  toModelOutput?: (options: {
    toolCallId: string;
    input: INPUT;
    output: OUTPUT;
  }) => ToolResultOutput | PromiseLike<ToolResultOutput>;
  providerOptions?: ProviderOptions;
}

export type ToolSet = Record<string, Tool>;

export type ToolChoice<TOOLS extends ToolSet = ToolSet> =
  | 'auto'
  | 'none'
  | 'required'
  | { type: 'tool'; toolName: Extract<keyof TOOLS, string> };

export interface TypedToolCall {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: any;
  providerExecuted?: boolean;
  providerMetadata?: ProviderMetadata;
  dynamic?: boolean;
  invalid?: boolean;
  error?: unknown;
  title?: string;
}
export interface TypedToolResult {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  input: any;
  output: any;
  providerExecuted?: boolean;
  dynamic?: boolean;
  preliminary?: boolean;
}
export interface TypedToolError {
  type: 'tool-error';
  toolCallId: string;
  toolName: string;
  input: any;
  error: unknown;
  providerExecuted?: boolean;
  dynamic?: boolean;
}
/** Kept generic so existing `ToolCall<Tools>` style annotations still read. */
export type ToolCall<_TOOLS extends ToolSet = ToolSet> = TypedToolCall;
export type ToolResult<_TOOLS extends ToolSet = ToolSet> = TypedToolResult;

// ---------------------------------------------------------------------------
// Usage, steps and results
// ---------------------------------------------------------------------------

export type FinishReason = UnifiedFinishReason | 'unknown';

export interface LanguageModelUsage {
  inputTokens: number | undefined;
  inputTokenDetails?: {
    noCacheTokens?: number | undefined;
    cacheReadTokens?: number | undefined;
    cacheWriteTokens?: number | undefined;
  };
  outputTokens: number | undefined;
  outputTokenDetails?: {
    textTokens?: number | undefined;
    reasoningTokens?: number | undefined;
  };
  totalTokens: number | undefined;
  raw?: Record<string, JSONValue>;
  /** @deprecated use outputTokenDetails.reasoningTokens */
  reasoningTokens?: number | undefined;
  /** @deprecated use inputTokenDetails.cacheReadTokens */
  cachedInputTokens?: number | undefined;
}

export type StepContentPart =
  | { type: 'text'; text: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning'; text: string; providerMetadata?: ProviderMetadata }
  | { type: 'source'; [key: string]: unknown }
  | {
      type: 'file';
      file: { base64: string; mediaType: string };
      providerMetadata?: ProviderMetadata;
    }
  | TypedToolCall
  | TypedToolResult
  | TypedToolError;

export interface StepResponse {
  id: string;
  timestamp: Date;
  modelId: string;
  headers?: Record<string, string | undefined>;
  body?: unknown;
  messages: Array<AssistantModelMessage | ToolModelMessage>;
}

export interface StepResult<_TOOLS extends ToolSet = ToolSet> {
  readonly stepNumber: number;
  readonly model: { provider: string; modelId: string };
  readonly content: StepContentPart[];
  readonly text: string;
  readonly reasoning: Array<Extract<StepContentPart, { type: 'reasoning' }>>;
  readonly reasoningText: string | undefined;
  readonly files: Array<{ base64: string; mediaType: string }>;
  readonly sources: Array<Extract<StepContentPart, { type: 'source' }>>;
  readonly toolCalls: TypedToolCall[];
  readonly staticToolCalls: TypedToolCall[];
  readonly dynamicToolCalls: TypedToolCall[];
  readonly toolResults: TypedToolResult[];
  readonly staticToolResults: TypedToolResult[];
  readonly dynamicToolResults: TypedToolResult[];
  readonly finishReason: FinishReason;
  readonly rawFinishReason: string | undefined;
  readonly usage: LanguageModelUsage;
  readonly warnings: LanguageModelV3CallWarning[] | undefined;
  readonly request: { body?: unknown };
  readonly response: StepResponse;
  readonly providerMetadata: ProviderMetadata | undefined;
}

export type StopCondition<TOOLS extends ToolSet = ToolSet> = (options: {
  steps: Array<StepResult<TOOLS>>;
}) => boolean | PromiseLike<boolean>;

export interface PrepareStepOptions {
  model: LanguageModel;
  steps: StepResult[];
  stepNumber: number;
  messages: ModelMessage[];
  experimental_context?: unknown;
}
export type PrepareStepResult =
  | {
      model?: LanguageModel;
      toolChoice?: ToolChoice;
      activeTools?: string[];
      system?: string;
      messages?: ModelMessage[];
      providerOptions?: ProviderOptions;
      experimental_context?: unknown;
    }
  | undefined
  | void;

export interface GenerateTextResult<_TOOLS extends ToolSet = ToolSet, _OUTPUT = never> extends Omit<
  StepResult,
  'stepNumber' | 'model' | 'response'
> {
  readonly steps: StepResult[];
  readonly totalUsage: LanguageModelUsage;
  readonly response: StepResponse;
}

/** A part of `streamText`'s `fullStream`. */
export type TextStreamPart<_TOOLS extends ToolSet = ToolSet> =
  | { type: 'start' }
  | { type: 'start-step'; request: { body?: unknown }; warnings: LanguageModelV3CallWarning[] }
  | { type: 'text-start'; id: string; providerMetadata?: ProviderMetadata }
  | { type: 'text-delta'; id: string; text: string; providerMetadata?: ProviderMetadata }
  | { type: 'text-end'; id: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning-start'; id: string; providerMetadata?: ProviderMetadata }
  | { type: 'reasoning-delta'; id: string; text: string; providerMetadata?: ProviderMetadata }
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
  | ({ type: 'source' } & Record<string, unknown>)
  | { type: 'file'; file: { base64: string; mediaType: string } }
  | TypedToolCall
  | TypedToolResult
  | TypedToolError
  | {
      type: 'finish-step';
      response: Omit<StepResponse, 'messages'>;
      usage: LanguageModelUsage;
      finishReason: FinishReason;
      rawFinishReason: string | undefined;
      providerMetadata: ProviderMetadata | undefined;
    }
  | {
      type: 'finish';
      finishReason: FinishReason;
      rawFinishReason: string | undefined;
      totalUsage: LanguageModelUsage;
    }
  | { type: 'abort' }
  | { type: 'error'; error: unknown }
  | { type: 'raw'; rawValue: unknown };

export type AsyncIterableStream<T> = AsyncIterable<T> & ReadableStream<T>;

export interface StreamTextResult<_TOOLS extends ToolSet = ToolSet, _PARTIAL = never> {
  readonly fullStream: AsyncIterableStream<TextStreamPart>;
  readonly textStream: AsyncIterableStream<string>;
  readonly text: Promise<string>;
  readonly reasoningText: Promise<string | undefined>;
  readonly content: Promise<StepContentPart[]>;
  readonly toolCalls: Promise<TypedToolCall[]>;
  readonly toolResults: Promise<TypedToolResult[]>;
  readonly finishReason: Promise<FinishReason>;
  readonly usage: Promise<LanguageModelUsage>;
  readonly totalUsage: Promise<LanguageModelUsage>;
  readonly steps: Promise<StepResult[]>;
  readonly response: Promise<StepResponse>;
  readonly providerMetadata: Promise<ProviderMetadata | undefined>;
  readonly warnings: Promise<LanguageModelV3CallWarning[] | undefined>;
  consumeStream(options?: { onError?: (error: unknown) => void }): Promise<void>;
}

// ---------------------------------------------------------------------------
// Chat messages as the browser keeps them
// ---------------------------------------------------------------------------

export type UIDataTypes = Record<string, unknown>;
export type UITools = Record<string, { input: unknown; output: unknown | undefined }>;

export type UIMessagePart<_DATA_TYPES = UIDataTypes, _TOOLS = UITools> =
  | {
      type: 'text';
      text: string;
      state?: 'streaming' | 'done';
      providerMetadata?: ProviderMetadata;
    }
  | {
      type: 'reasoning';
      text: string;
      state?: 'streaming' | 'done';
      providerMetadata?: ProviderMetadata;
    }
  | { type: 'step-start' }
  | { type: 'file'; mediaType: string; url: string; filename?: string }
  | { type: 'source-url'; sourceId: string; url: string; title?: string }
  | {
      type: 'source-document';
      sourceId: string;
      mediaType: string;
      title: string;
      filename?: string;
    }
  | {
      type: `tool-${string}` | 'dynamic-tool';
      toolName?: string;
      toolCallId: string;
      state: string;
      input?: unknown;
      output?: unknown;
      errorText?: string;
      providerExecuted?: boolean;
    }
  | { type: `data-${string}`; id?: string; data: unknown };

/** A chat message as the web app stores and renders it. */
export interface UIMessage<METADATA = unknown, DATA_PARTS = UIDataTypes, TOOLS = UITools> {
  id: string;
  role: 'system' | 'user' | 'assistant';
  metadata?: METADATA;
  parts: Array<UIMessagePart<DATA_PARTS, TOOLS>>;
}
