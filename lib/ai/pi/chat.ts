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

/** The generic vLLM-style thinking switch for a model the catalog does not know. */
function uncataloguedSwitch(config: ThinkingConfig, enabled: boolean): Record<string, unknown> {
  const values: Record<string, unknown> = { enable_thinking: enabled };
  if (enabled && typeof config.budgetTokens === 'number' && config.budgetTokens > 0) {
    values.thinking_budget = Math.round(config.budgetTokens);
  }
  return values;
}

const KEYLESS = 'keyless';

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
  }: {
    signal?: AbortSignal;
    maxTokens?: number;
    thinking?: ThinkingConfig;
    /** Whether the request may carry images (the model's input). */
    images: boolean;
  },
): AssistantMessageEventStream {
  const off = piThinkingOff(thinking);
  const reasoning = piReasoning(thinking);
  const model = {
    ...target.model,
    input: images ? (['text', 'image'] as const) : (['text'] as const),
    // No thinking setting leaves the model's default: no reasoning parameter.
    // A setting that turns it off is sent, in the server's reasoning format.
    ...(!off && !reasoning ? { reasoning: false } : {}),
  } as PiChatTarget['model'];
  const templateSwitch =
    target.uncataloguedThinking &&
    (off || reasoning) &&
    target.model.compat?.thinkingFormat === undefined &&
    process.env.OPENMAIC_UNCATALOGUED_THINKING_BODY_PARAMS !== 'off'
      ? uncataloguedSwitch(thinking!, !off)
      : undefined;
  return streamSimple(model, normalizeContext(context), {
    ...(templateSwitch
      ? {
          onPayload: (payload: unknown) => {
            const body = payload as Record<string, unknown>;
            body.chat_template_kwargs = {
              ...templateSwitch,
              ...(body.chat_template_kwargs as Record<string, unknown> | undefined),
            };
            return body;
          },
        }
      : {}),
    // pi-ai asks for a key; a server that takes none gets no Authorization
    // header at all.
    apiKey: target.apiKey || KEYLESS,
    fetch: target.apiKey ? target.fetch : withoutAuthorization(target.fetch),
    ...(signal ? { signal } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(reasoning ? { reasoning } : {}),
  });
}
