/**
 * An AI SDK language model whose requests pi-ai makes.
 *
 * Every chat call outside the agent loop still goes through the AI SDK
 * (`callLLM`, `streamLLM`, the PBL tool loops). For a provider pi-ai serves
 * (lib/ai/pi/target.ts) `getModel` hands them this model: the AI SDK keeps
 * the call's features (retries, fallbacks, tool loops, usage), and the
 * request on the wire is pi-ai's `openai-completions`, with the provider's
 * compat settings. It goes once every call site speaks pi itself.
 */
import { APICallError } from '@/lib/ai/core';
import type { LanguageModel } from '@/lib/ai/core';
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  ImageContent,
  Message,
  StopReason,
  TextContent,
  Tool,
  Usage,
} from '@earendil-works/pi-ai';

import type { ThinkingConfig } from '@/lib/types/provider';

import { piErrorMessage, streamPiChat } from './chat';
import type { PiChatTarget } from './target';

type LanguageModelV3 = Extract<LanguageModel, { specificationVersion: 'v3' }>;
type LanguageModelV3CallOptions = Parameters<LanguageModelV3['doStream']>[0];
type StreamResult = Awaited<ReturnType<LanguageModelV3['doStream']>>;
type GenerateResult = Awaited<ReturnType<LanguageModelV3['doGenerate']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** The longest stream line read as a possible error frame. */
const MAX_ERROR_FRAME = 64 * 1024;
type Prompt = LanguageModelV3CallOptions['prompt'];
type ToolResultOutput = Extract<Prompt[number], { role: 'tool' }>['content'][number] extends infer R
  ? R extends { type: 'tool-result'; output: infer O }
    ? O
    : never
  : never;
type Warning = StreamResult extends { stream: unknown }
  ? GenerateResult['warnings'][number]
  : never;

function thinkingNow(): ThinkingConfig | undefined {
  const store = (globalThis as Record<string, unknown>).__thinkingContext as
    | { getStore?: () => unknown }
    | undefined;
  return store?.getStore?.() as ThinkingConfig | undefined;
}

function base64Of(data: string | Uint8Array | URL): string | undefined {
  if (typeof data === 'string') {
    const inline = /^data:[^;]+;base64,(.*)$/.exec(data);
    return inline ? inline[1] : data;
  }
  if (data instanceof Uint8Array) return Buffer.from(data).toString('base64');
  return undefined;
}

function imageOf(data: string | Uint8Array | URL, mediaType: string): ImageContent | TextContent {
  const encoded = base64Of(data);
  if (encoded === undefined || !mediaType.startsWith('image/')) {
    return { type: 'text', text: `[${mediaType} attachment omitted]` };
  }
  return { type: 'image', data: encoded, mimeType: mediaType };
}

function toolResultContent(output: ToolResultOutput): {
  content: (TextContent | ImageContent)[];
  isError: boolean;
} {
  switch (output.type) {
    case 'text':
      return { content: [{ type: 'text', text: output.value }], isError: false };
    case 'json':
      return { content: [{ type: 'text', text: JSON.stringify(output.value) }], isError: false };
    case 'error-text':
      return { content: [{ type: 'text', text: output.value }], isError: true };
    case 'error-json':
      return { content: [{ type: 'text', text: JSON.stringify(output.value) }], isError: true };
    case 'execution-denied':
      return {
        content: [{ type: 'text', text: output.reason ?? 'The tool call was denied.' }],
        isError: true,
      };
    case 'content':
      return {
        content: output.value.map((part) => {
          if (part.type === 'text') return { type: 'text', text: part.text };
          if ((part.type === 'image-data' || part.type === 'file-data') && 'data' in part) {
            return imageOf(part.data, part.mediaType);
          }
          return { type: 'text', text: `[${part.type} omitted]` };
        }),
        isError: false,
      };
    default:
      return { content: [{ type: 'text', text: JSON.stringify(output) }], isError: false };
  }
}

/** The pi context of an AI SDK prompt. */
export function piContextOf(
  prompt: Prompt,
  tools: Tool[],
  model: PiChatTarget['model'],
): { context: Context; images: boolean } {
  const system: string[] = [];
  const messages: Message[] = [];
  let images = false;
  const assistantShell = {
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop' as StopReason,
    timestamp: 0,
  };
  for (const message of prompt) {
    switch (message.role) {
      case 'system':
        // A system message after the conversation began is part of it.
        if (messages.length === 0) system.push(message.content);
        else messages.push({ role: 'user', content: message.content, timestamp: 0 });
        break;
      case 'user': {
        const content = message.content.map((part) =>
          part.type === 'text'
            ? ({ type: 'text', text: part.text } as TextContent)
            : imageOf(part.data, part.mediaType),
        );
        if (content.some((part) => part.type === 'image')) images = true;
        // Text alone goes as a plain string, as the AI SDK sent it.
        messages.push({
          role: 'user',
          content: content.every((part) => part.type === 'text')
            ? content.map((part) => (part as TextContent).text).join('')
            : content,
          timestamp: 0,
        });
        break;
      }
      case 'assistant': {
        const content: AssistantMessage['content'] = [];
        for (const part of message.content) {
          if (part.type === 'text') content.push({ type: 'text', text: part.text });
          else if (part.type === 'reasoning')
            content.push({ type: 'thinking', thinking: part.text });
          else if (part.type === 'tool-call') {
            const input =
              typeof part.input === 'string' ? safeJson(part.input) : (part.input ?? {});
            content.push({
              type: 'toolCall',
              id: part.toolCallId,
              name: part.toolName,
              arguments: (input ?? {}) as Extract<
                AssistantMessage['content'][number],
                { type: 'toolCall' }
              >['arguments'],
            });
          }
        }
        messages.push({ role: 'assistant', content, ...assistantShell } as AssistantMessage);
        break;
      }
      case 'tool':
        for (const part of message.content) {
          if (part.type !== 'tool-result') continue;
          const { content, isError } = toolResultContent(part.output);
          if (content.some((item) => item.type === 'image')) images = true;
          messages.push({
            role: 'toolResult',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            content,
            isError,
            timestamp: 0,
          });
        }
        break;
    }
  }
  return {
    context: { ...(system.length ? { systemPrompt: system.join('\n\n') } : {}), messages, tools },
    images,
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

const FINISH: Partial<Record<StopReason, 'stop' | 'length' | 'tool-calls' | 'error' | 'other'>> = {
  stop: 'stop',
  length: 'length',
  toolUse: 'tool-calls',
  error: 'error',
  aborted: 'other',
};

function usageOf(usage: Usage | undefined) {
  const input = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
  return {
    inputTokens: {
      total: input,
      noCache: usage?.input ?? 0,
      cacheRead: usage?.cacheRead ?? 0,
      cacheWrite: usage?.cacheWrite ?? 0,
    },
    outputTokens: {
      total: usage?.output ?? 0,
      text: usage?.reasoning !== undefined ? (usage.output ?? 0) - usage.reasoning : usage?.output,
      reasoning: usage?.reasoning,
    },
  };
}

/** A pi-ai failure as the AI SDK's provider error, so its retry and fallback rules apply. */
function callError(
  raw: string,
  status: number | undefined,
  url: string,
  responseHeaders?: Record<string, string>,
  body?: string,
): APICallError {
  // A failure sent inside a 200 answer (an SSE error frame) is the
  // provider's: a 500, as the AI SDK's streaming transport reported it.
  if (status !== undefined && status < 300) status = 500;
  const message = piErrorMessage(body && /^\s*\{/.test(body) ? body : raw, status);
  let data: unknown;
  if (body) {
    try {
      data = JSON.parse(body);
    } catch {
      // Not JSON: the text stays the response body.
    }
  }
  const connection = /^Cannot connect to API: ([\s\S]*)$/.exec(message);
  return new APICallError({
    message,
    ...(connection ? { cause: new Error(connection[1]) } : {}),
    url,
    requestBodyValues: {},
    ...(status !== undefined ? { statusCode: status } : {}),
    responseBody: body ?? message,
    ...(data !== undefined ? { data } : {}),
    ...(responseHeaders ? { responseHeaders } : {}),
    isRetryable:
      status === undefined || status === 408 || status === 409 || status === 429 || status >= 500,
  });
}

/** As the AI SDK reports a fetch that failed: by its cause, which it keeps. */
function connectionError(error: Error, url: string): APICallError {
  const cause = error.cause instanceof Error ? error.cause : error;
  return new APICallError({
    message: `Cannot connect to API: ${cause.message}`,
    url,
    requestBodyValues: {},
    cause,
    isRetryable: true,
  });
}

const CONTENT_FILTER = /finish_reason: content_filter/;

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function requestOf(target: PiChatTarget, options: LanguageModelV3CallOptions) {
  const warnings: Warning[] = [];
  const tools: Tool[] = [];
  for (const tool of options.tools ?? []) {
    if (tool.type !== 'function') {
      warnings.push({ type: 'unsupported', feature: `provider tool ${tool.name}` } as Warning);
      continue;
    }
    tools.push({
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.inputSchema as Tool['parameters'],
    });
  }
  const body: Record<string, unknown> = {};
  if (options.topP !== undefined) body.top_p = options.topP;
  if (options.topK !== undefined) body.top_k = options.topK;
  if (options.stopSequences?.length) body.stop = options.stopSequences;
  if (options.seed !== undefined) body.seed = options.seed;
  if (options.presencePenalty !== undefined) body.presence_penalty = options.presencePenalty;
  if (options.frequencyPenalty !== undefined) body.frequency_penalty = options.frequencyPenalty;
  const choice = options.toolChoice;
  if (choice && tools.length) {
    body.tool_choice =
      choice.type === 'tool'
        ? { type: 'function', function: { name: choice.toolName } }
        : choice.type;
  }
  if (options.responseFormat?.type === 'json') {
    body.response_format = options.responseFormat.schema
      ? {
          type: 'json_schema',
          json_schema: {
            name: options.responseFormat.name ?? 'response',
            ...(options.responseFormat.description
              ? { description: options.responseFormat.description }
              : {}),
            schema: options.responseFormat.schema,
            strict: false,
          },
        }
      : { type: 'json_object' };
  }
  const { context, images } = piContextOf(options.prompt, tools, target.model);
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).filter((entry): entry is [string, string] => !!entry[1]),
  );
  return { context, images, body, headers, warnings };
}

/** The AI SDK model of a pi target. */
export function piLanguageModel(target: PiChatTarget, providerLabel: string): LanguageModelV3 {
  const url = `${target.model.baseUrl}/chat/completions`;

  async function doStream(options: LanguageModelV3CallOptions): Promise<StreamResult> {
    const { context, images, body, headers, warnings } = requestOf(target, options);
    let status: number | undefined;
    let responseHeaders: Record<string, string> | undefined;
    // pi-ai's client folds a failed fetch into "Connection error."; the AI SDK
    // passed the transport's own error on (a host refusal stays one).
    let fetchError: unknown;
    // The body of a refused request, which pi-ai's client reduces to its
    // message: the AI SDK kept it, and quota and refusal checks read it.
    let errorBody: string | undefined;
    let bodyError: unknown;
    const send: typeof fetch = async (input, init) => {
      let response: Response;
      try {
        response = await target.fetch(input, init);
      } catch (error) {
        fetchError = error;
        throw error;
      }
      if (!response.body) return response;
      if (response.ok) {
        // An answer that fails while it is read (the transport's size limit,
        // say) fails with its own error, which pi-ai's client reduces to text.
        const reader = response.body.getReader();
        // An error frame inside the stream (`data: {"error": ...}`) keeps its
        // payload as the error's body, as a refused request's body is kept:
        // the quota and refusal checks read its code.
        const decoder = new TextDecoder();
        let partial = '';
        // A line longer than any error frame (a large answer on one line) is
        // skipped up to its end instead of being joined chunk after chunk.
        let skipping = false;
        const scan = (text: string) => {
          if (errorBody !== undefined) return;
          if (skipping) {
            const end = text.indexOf('\n');
            if (end < 0) return;
            skipping = false;
            text = text.slice(end + 1);
          }
          const lines = (partial + text).split(/\r?\n/);
          partial = lines.pop() ?? '';
          if (partial.length > MAX_ERROR_FRAME) {
            partial = '';
            skipping = true;
          }
          for (const line of lines) {
            const match = /^data:\s*(\{[\s\S]*\})\s*$/.exec(line);
            if (match && /"error"\s*:/.test(match[1])) {
              errorBody = match[1];
              return;
            }
          }
        };
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) controller.close();
              else {
                scan(decoder.decode(value, { stream: true }));
                controller.enqueue(value);
              }
            } catch (error) {
              bodyError = error;
              controller.error(error);
            }
          },
          cancel(reason) {
            return reader.cancel(reason);
          },
        });
        return new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
      errorBody = await response.text().catch(() => undefined);
      return new Response(errorBody ?? null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
    const failure = (raw: string) => {
      if (bodyError !== undefined && !(bodyError instanceof TypeError) && !isAbort(bodyError)) {
        return bodyError;
      }
      if (status === undefined && fetchError !== undefined) {
        if (isAbort(fetchError)) return fetchError;
        if (fetchError instanceof TypeError || APICallError.isInstance(fetchError)) {
          return APICallError.isInstance(fetchError)
            ? fetchError
            : connectionError(fetchError as Error, url);
        }
        return fetchError;
      }
      return callError(raw, status, url, responseHeaders, errorBody);
    };
    const events = streamPiChat({ ...target, fetch: send }, context, {
      ...(options.abortSignal ? { signal: options.abortSignal } : {}),
      ...(options.maxOutputTokens !== undefined ? { maxTokens: options.maxOutputTokens } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      thinking: thinkingNow(),
      images,
      body,
      ...(Object.keys(headers).length ? { headers } : {}),
      onStatus: (code, headers) => {
        status = code;
        responseHeaders = headers;
      },
    });
    const iterator = events[Symbol.asyncIterator]();
    const first = await iterator.next();
    if (first.done) throw callError('The model sent nothing', status, url);
    const head = first.value as AssistantMessageEvent;
    if (head.type === 'error' && !CONTENT_FILTER.test(head.error.errorMessage ?? '')) {
      if (head.error.stopReason === 'aborted') {
        throw options.abortSignal?.reason ?? new DOMException('Aborted', 'AbortError');
      }
      throw failure(head.error.errorMessage || 'LLM request failed');
    }

    let put: (part: StreamPart) => void = () => {};
    const open = new Map<number, { id: string; kind: 'text' | 'reasoning' | 'tool' }>();
    const emit = (event: AssistantMessageEvent): boolean => {
      switch (event.type) {
        case 'start':
          return false;
        case 'text_start':
          open.set(event.contentIndex, { id: `text-${event.contentIndex}`, kind: 'text' });
          put({ type: 'text-start', id: `text-${event.contentIndex}` });
          return false;
        case 'text_delta':
          put({
            type: 'text-delta',
            id: `text-${event.contentIndex}`,
            delta: event.delta,
          });
          return false;
        case 'text_end':
          open.delete(event.contentIndex);
          put({ type: 'text-end', id: `text-${event.contentIndex}` });
          return false;
        case 'thinking_start':
          open.set(event.contentIndex, {
            id: `reasoning-${event.contentIndex}`,
            kind: 'reasoning',
          });
          put({
            type: 'reasoning-start',
            id: `reasoning-${event.contentIndex}`,
          });
          return false;
        case 'thinking_delta':
          put({
            type: 'reasoning-delta',
            id: `reasoning-${event.contentIndex}`,
            delta: event.delta,
          });
          return false;
        case 'thinking_end':
          open.delete(event.contentIndex);
          put({ type: 'reasoning-end', id: `reasoning-${event.contentIndex}` });
          return false;
        case 'toolcall_start': {
          const call = event.partial.content[event.contentIndex];
          const id = call?.type === 'toolCall' && call.id ? call.id : `call-${event.contentIndex}`;
          const name = call?.type === 'toolCall' ? call.name : '';
          open.set(event.contentIndex, { id, kind: 'tool' });
          put({ type: 'tool-input-start', id, toolName: name });
          return false;
        }
        case 'toolcall_delta': {
          const id = open.get(event.contentIndex)?.id ?? `call-${event.contentIndex}`;
          put({ type: 'tool-input-delta', id, delta: event.delta });
          return false;
        }
        case 'toolcall_end': {
          const id = open.get(event.contentIndex)?.id ?? event.toolCall.id;
          open.delete(event.contentIndex);
          put({ type: 'tool-input-end', id });
          put({
            type: 'tool-call',
            toolCallId: event.toolCall.id || id,
            toolName: event.toolCall.name,
            input: JSON.stringify(event.toolCall.arguments ?? {}),
          });
          return false;
        }
        case 'done':
          put({
            type: 'finish',
            usage: usageOf(event.message.usage),
            finishReason: {
              unified: FINISH[event.message.stopReason] ?? 'other',
              raw: event.message.stopReason,
            },
          });
          return true;
        case 'error': {
          const message = event.error.errorMessage ?? '';
          if (CONTENT_FILTER.test(message)) {
            for (const [, block] of open) {
              if (block.kind === 'text') put({ type: 'text-end', id: block.id });
              if (block.kind === 'reasoning') {
                put({ type: 'reasoning-end', id: block.id });
              }
            }
            put({
              type: 'finish',
              usage: usageOf(event.error.usage),
              finishReason: { unified: 'content-filter', raw: 'content_filter' },
            });
            return true;
          }
          put({
            type: 'error',
            error:
              event.error.stopReason === 'aborted'
                ? (options.abortSignal?.reason ?? new DOMException('Aborted', 'AbortError'))
                : failure(message || 'LLM stream error'),
          });
          return true;
        }
        default:
          return false;
      }
    };
    let ended = false;
    const stream = new ReadableStream<StreamPart>({
      start(controller) {
        put = (part) => controller.enqueue(part);
        put({ type: 'stream-start', warnings });
        put({ type: 'response-metadata', modelId: target.model.id });
        if (emit(head)) {
          ended = true;
          controller.close();
        }
      },
      // One pi event at a time, as the reader asks: a slow reader holds the
      // request back rather than buffering it.
      async pull(controller) {
        if (ended) return;
        put = (part) => controller.enqueue(part);
        try {
          for (;;) {
            const before = controller.desiredSize;
            const next = await iterator.next();
            if (next.done) {
              ended = true;
              controller.close();
              return;
            }
            if (emit(next.value as AssistantMessageEvent)) {
              ended = true;
              controller.close();
              return;
            }
            if (controller.desiredSize !== before) return;
          }
        } catch (error) {
          ended = true;
          controller.error(error);
        }
      },
      cancel() {
        ended = true;
        void iterator.return?.();
      },
    });
    return { stream };
  }

  async function doGenerate(options: LanguageModelV3CallOptions): Promise<GenerateResult> {
    const { stream } = await doStream(options);
    const content: GenerateResult['content'] = [];
    const texts = new Map<string, { type: 'text' | 'reasoning'; text: string }>();
    let finish: Extract<StreamPart, { type: 'finish' }> | undefined;
    let warnings: Warning[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      switch (value.type) {
        case 'stream-start':
          warnings = value.warnings;
          break;
        case 'text-start':
        case 'reasoning-start': {
          const block = { type: value.type === 'text-start' ? 'text' : 'reasoning', text: '' } as {
            type: 'text' | 'reasoning';
            text: string;
          };
          texts.set(value.id, block);
          content.push(block);
          break;
        }
        case 'text-delta':
        case 'reasoning-delta': {
          const block = texts.get(value.id);
          if (block) block.text += value.delta;
          break;
        }
        case 'tool-call':
          content.push(value);
          break;
        case 'finish':
          finish = value;
          break;
        case 'error':
          throw value.error;
      }
    }
    return {
      content,
      finishReason: finish?.finishReason ?? { unified: 'other', raw: undefined },
      usage: finish?.usage ?? usageOf(undefined),
      warnings,
    };
  }

  return {
    specificationVersion: 'v3',
    provider: providerLabel,
    modelId: target.model.id,
    supportedUrls: {},
    doGenerate,
    doStream,
  };
}
