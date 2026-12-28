/**
 * One chat request through pi-ai, on a provider pi-ai serves
 * (lib/ai/pi/target.ts). The caller holds a pi context already (the agent
 * loop); nothing here converts to or from the AI SDK.
 */
import { normalizeContext } from '@earendil-works/pi-ai';
import type {
  AssistantMessageEventStream,
  Context,
  Message,
  ThinkingLevel,
} from '@earendil-works/pi-ai';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';

import { getThinkingMode } from '@/lib/ai/thinking-config';
import type { ThinkingConfig } from '@/lib/types/provider';

import type { PiChatTarget } from './target';

/**
 * The pi thinking level for OpenMAIC's thinking settings. Undefined leaves
 * the model's own default; pi-ai sends what the server's reasoning format
 * (its `thinkingFormat` compat setting, or the one it detects) expects.
 */
export function piReasoning(config: ThinkingConfig | undefined): ThinkingLevel | undefined {
  if (!config) return undefined;
  if (getThinkingMode(config) === 'disabled' || config.effort === 'none') return undefined;
  const effort = config.effort ?? config.level;
  switch (effort) {
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return effort;
    case 'ultra':
      return 'max';
    default:
      return getThinkingMode(config) === 'enabled' ? 'medium' : undefined;
  }
}

/** Whether a thinking setting explicitly turns thinking off. */
export function piThinkingOff(config: ThinkingConfig | undefined): boolean {
  return !!config && (getThinkingMode(config) === 'disabled' || config.effort === 'none');
}

/** HTTP reason phrases (this module is bundled for the browser too, so no node:http). */
const STATUS_CODES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  413: 'Payload Too Large',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

/**
 * A pi-ai error message in the words the AI SDK path used, which the retry,
 * fallback and error-report rules read: the provider's own message from a
 * JSON body, the HTTP reason phrase when there is no body, and
 * `Cannot connect to API: …` for a connection failure.
 */
export function piErrorMessage(message: string, status?: number): string {
  const text = message.trim();
  const connection = /^Connection error\.?:?\s*([\s\S]*)$/.exec(text);
  if (connection) return `Cannot connect to API: ${connection[1] || 'connection failed'}`;
  const code = status ?? Number(/^(\d{3})\b/.exec(text)?.[1]);
  const rest = Number.isFinite(code) ? text.replace(new RegExp(`^${code}\\s*:?\\s*`), '') : text;
  if (Number.isFinite(code) && (!rest || /^status code \(no body\)$/.test(rest))) {
    return STATUS_CODES[code as number] ?? `HTTP ${code}`;
  }
  if (rest.startsWith('{')) {
    try {
      const body = JSON.parse(rest) as {
        error?: { message?: unknown } | string;
        message?: unknown;
      };
      const found =
        typeof body.error === 'object' && typeof body.error?.message === 'string'
          ? body.error.message
          : typeof body.error === 'string'
            ? body.error
            : typeof body.message === 'string'
              ? body.message
              : undefined;
      if (found) return found;
    } catch {
      // Not JSON after all: keep the text.
    }
  }
  return rest || text;
}

/**
 * The response with a body of its own. The OpenAI client in pi-ai does not
 * see the end of a body whose clone is still being read (the service call
 * hook reads `response.clone()`, and a host may read it slowly).
 */
function withOwnBody(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await send(input, init);
    if (!response.body) return response;
    return new Response(response.body.pipeThrough(new TransformStream()), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

const KEYLESS = 'keyless';

/** The context with each unsigned thinking block marked for replay as `reasoning_content`. */
function withReasoningField(context: Context): Context {
  return {
    ...context,
    messages: context.messages.map((message) =>
      message.role !== 'assistant'
        ? message
        : {
            ...message,
            content: message.content.map((part) =>
              part.type === 'thinking' && !part.thinkingSignature
                ? { ...part, thinkingSignature: 'reasoning_content' }
                : part,
            ),
          },
    ),
  };
}

function withoutAuthorization(send: typeof fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.delete('authorization');
    return send(input, { ...init, headers });
  };
}

const IMAGE_OMITTED = 'Image observation omitted: the selected model does not support image input.';

/**
 * The transport view of a conversation: images the model cannot take become
 * a line of text. The durable history is not changed.
 */
export function piTransportMessages(
  messages: readonly Message[],
  { toolImages, userImages }: { toolImages: boolean; userImages: boolean },
): Message[] {
  return messages.map((message) => {
    if (message.role === 'user' && !userImages && Array.isArray(message.content)) {
      const text = message.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .filter(Boolean)
        .join('\n');
      return { ...message, content: text };
    }
    if (message.role === 'toolResult' && !toolImages) {
      if (!message.content.some((part) => part.type === 'image')) return message;
      const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      return {
        ...message,
        content: [{ type: 'text', text: [text, IMAGE_OMITTED].filter(Boolean).join('\n') }],
      };
    }
    return message;
  });
}

export function streamPiChat(
  target: PiChatTarget,
  context: Context,
  {
    signal,
    maxTokens,
    thinking,
    images,
    temperature,
    headers,
    body,
    onStatus,
  }: {
    signal?: AbortSignal;
    maxTokens?: number;
    thinking?: ThinkingConfig;
    /** Whether the request may carry images (the model's input). */
    images: boolean;
    temperature?: number;
    headers?: Record<string, string>;
    /** Request fields pi-ai has no option for (`top_p`, `stop`, `tool_choice`, `response_format`). */
    body?: Record<string, unknown>;
    /** The HTTP status and headers of each response, error responses included. */
    onStatus?: (status: number, headers: Record<string, string>) => void;
  },
): AssistantMessageEventStream {
  const own =
    target.model.compat?.thinkingFormat === undefined
      ? target.thinkingBody?.(thinking, (context.tools?.length ?? 0) > 0)
      : undefined;
  const off = piThinkingOff(thinking);
  const reasoning = own ? undefined : piReasoning(thinking);
  const model = {
    ...target.model,
    input: images ? (['text', 'image'] as const) : (['text'] as const),
    // No thinking setting leaves the model's default: no reasoning parameter.
    // A setting that turns it off is sent, in the server's reasoning format.
    // Fields of OpenMAIC's own for this model replace pi-ai's.
    ...(own || (!off && !reasoning) ? { reasoning: false } : {}),
  } as PiChatTarget['model'];
  const fields = own || body ? { ...(body ?? {}), ...(own?.params ?? {}) } : undefined;
  // A server that wants its reasoning back (compat) gets every earlier
  // thinking block as `reasoning_content`, an empty one as an empty field,
  // while thinking is on; pi-ai replays only the blocks it streamed itself.
  const replay = target.model.compat?.requiresReasoningContentOnAssistantMessages === true && !off;
  return streamSimple(model, normalizeContext(replay ? withReasoningField(context) : context), {
    onPayload: (payload: unknown) => {
      const sent = payload as Record<string, unknown>;
      // pi-ai fills in the model's output limit, clamped to its context
      // window, when the caller sets none; OpenMAIC sends exactly what the
      // call asked for, and nothing when it asked for nothing.
      for (const key of ['max_tokens', 'max_completion_tokens']) {
        if (!(key in sent)) continue;
        if (maxTokens === undefined) delete sent[key];
        else sent[key] = maxTokens;
      }
      if (replay && Array.isArray(sent.messages)) {
        for (const message of sent.messages as Record<string, unknown>[]) {
          if (message.role === 'assistant' && message.reasoning_content === undefined) {
            message.reasoning_content = '';
          }
        }
      }
      if (fields) {
        for (const [key, value] of Object.entries(fields)) {
          const held = sent[key];
          sent[key] =
            key === 'chat_template_kwargs' && held && typeof held === 'object'
              ? { ...(held as object), ...(value as object) }
              : value;
        }
      }
      return sent;
    },
    ...(onStatus
      ? {
          onResponse: ({ status, headers }: { status: number; headers: Record<string, string> }) =>
            onStatus(status, headers),
        }
      : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(headers ? { headers } : {}),
    // pi-ai asks for a key; a server that takes none gets no Authorization
    // header at all.
    apiKey: target.apiKey || KEYLESS,
    fetch: withOwnBody(target.apiKey ? target.fetch : withoutAuthorization(target.fetch)),
    ...(signal ? { signal } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(reasoning ? { reasoning } : {}),
  });
}
