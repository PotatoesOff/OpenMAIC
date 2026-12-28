/**
 * Pi 1.x request context helpers.
 *
 * Up to pi 0.80 a stream function received `{ systemPrompt, messages, tools }`.
 * Since pi-ai 0.86 the agent loop passes a `TranscriptContext` instead: the system
 * prompt and the tool declarations are carried by `role: 'system'` messages inside
 * `messages` (a leading one, plus later ones when the prompt or the tools change).
 *
 * OpenMAIC's connector (the Vercel AI SDK) takes one system string and one tool set,
 * so it reads the transcript through {@link resolveStreamContext}. Code that builds a
 * request itself goes through {@link toTranscriptContext}, and a per-turn prompt
 * override goes through {@link withSystemPrompt}.
 */
import {
  getCurrentSystemPrompt,
  getCurrentTools,
  normalizeContext,
  type Context,
  type Message,
  type SystemMessage,
  type Tool,
  type TranscriptContext,
} from '@earendil-works/pi-ai';

/** A request context as OpenMAIC's connector reads it: one prompt, one tool set, no system messages. */
export type ResolvedStreamContext = Context & {
  systemPrompt: string;
  tools: Tool[];
  messages: Exclude<Message, SystemMessage>[];
};

type AnyContext = TranscriptContext | Context;

function hasLegacyFields(context: AnyContext): context is Context {
  const value = context as Partial<Context>;
  return value.systemPrompt !== undefined || value.tools !== undefined;
}

export function isSystemMessage(message: { role: string }): message is SystemMessage {
  return message.role === 'system';
}

/** Copy enumerable symbol keys (request metadata such as the state tail) onto `target`. */
function carrySymbols<T extends object>(source: object, target: T): T {
  for (const key of Object.getOwnPropertySymbols(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor?.enumerable) (target as Record<symbol, unknown>)[key] = descriptor.value;
  }
  return target;
}

/**
 * Read a stream function's context the way pi 0.80 handed it over.
 *
 * The system prompt and tools are replayed from the transcript's system messages
 * (later updates appended or patched in order, as pi-ai's `collapseSystemMessages`
 * does). Fields set directly on the object (`systemPrompt`, `tools`) win, so callers
 * that still pass a legacy `Context` keep working.
 */
export function resolveStreamContext(context: AnyContext): ResolvedStreamContext {
  const messages = context.messages as Message[];
  const legacy = hasLegacyFields(context) ? context : undefined;
  const resolved: ResolvedStreamContext = {
    systemPrompt: legacy?.systemPrompt ?? getCurrentSystemPrompt(messages),
    tools: legacy?.tools ?? getCurrentTools(messages),
    messages: messages.filter(
      (message): message is Exclude<Message, SystemMessage> => !isSystemMessage(message),
    ),
  };
  return carrySymbols(context, resolved);
}

/** Turn a `{ systemPrompt, messages, tools }` context into the transcript form pi 1.x stream functions take. */
export function toTranscriptContext(context: AnyContext): TranscriptContext {
  if (!hasLegacyFields(context)) return context as TranscriptContext;
  const { systemPrompt, tools, messages } = context;
  return carrySymbols(context, normalizeContext({ systemPrompt, tools, messages }));
}

/**
 * Replace the system prompt of a request, keeping its tools and messages.
 * The result has one leading system message, which is what the connector sees anyway.
 */
export function withSystemPrompt(context: AnyContext, systemPrompt: string): TranscriptContext {
  const { tools, messages } = resolveStreamContext(context);
  return carrySymbols(context, normalizeContext({ systemPrompt, tools, messages }));
}

/** Split a transcript into its system messages and everything else, keeping order within each. */
export function splitSystemMessages<T extends { role: string }>(
  messages: readonly T[],
): { system: T[]; rest: T[] } {
  const system: T[] = [];
  const rest: T[] = [];
  for (const message of messages) (isSystemMessage(message) ? system : rest).push(message);
  return { system, rest };
}

/** Drop system messages, e.g. before persisting a transcript or seeding it as history. */
export function withoutSystemMessages<T extends { role: string }>(messages: readonly T[]): T[] {
  return messages.filter((message) => !isSystemMessage(message));
}
