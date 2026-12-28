/**
 * Replay recorded model calls, and script new ones, without a model or a key.
 *
 * `createReplayStreamFn` answers the n-th model request with the n-th recorded
 * assistant message, streamed with the same event protocol a provider uses, so an
 * agent runs exactly as it did when the trace was made. Each request is also
 * compared with the recorded one (system prompt hash, tools, message counts), and a
 * difference is reported: that is how a prompt or tool change shows up in a replay.
 *
 * `scriptedStreamFn` does the same from messages written in a test.
 */
import { readFileSync } from 'node:fs';
import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream,
  type AssistantMessage,
  type JsonObject,
  type Usage,
} from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import {
  parseTrace,
  summarizeRequest,
  type AgentTraceEvent,
  type ModelCallEvent,
  type TraceRequest,
} from './trace';

export interface ReplayMismatch {
  index: number;
  field: 'systemPrompt' | 'tools' | 'messages' | 'exhausted';
  recorded?: unknown;
  actual?: unknown;
}

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** Stream a finished assistant message with the provider event protocol. */
export function streamMessage(message: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    const partial: AssistantMessage = { ...message, content: [] };
    stream.push({ type: 'start', partial });
    message.content.forEach((part, contentIndex) => {
      if (part.type === 'text') {
        partial.content.push({ ...part, text: '' });
        stream.push({ type: 'text_start', contentIndex, partial });
        (partial.content[contentIndex] as typeof part).text = part.text;
        stream.push({ type: 'text_delta', contentIndex, delta: part.text, partial });
        stream.push({ type: 'text_end', contentIndex, content: part.text, partial });
      } else if (part.type === 'thinking') {
        partial.content.push({ ...part, thinking: '' });
        stream.push({ type: 'thinking_start', contentIndex, partial });
        (partial.content[contentIndex] as typeof part).thinking = part.thinking;
        stream.push({ type: 'thinking_delta', contentIndex, delta: part.thinking, partial });
        stream.push({ type: 'thinking_end', contentIndex, content: part.thinking, partial });
      } else {
        partial.content.push(part);
        stream.push({ type: 'toolcall_start', contentIndex, partial });
        stream.push({ type: 'toolcall_end', contentIndex, toolCall: part, partial });
      }
    });
    if (message.stopReason === 'error' || message.stopReason === 'aborted') {
      stream.push({ type: 'error', reason: message.stopReason, error: message });
    } else {
      const reason = message.stopReason === 'pending' ? 'stop' : message.stopReason;
      stream.push({ type: 'done', reason, message });
    }
  });
  return stream;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function compare(index: number, recorded: TraceRequest, actual: TraceRequest): ReplayMismatch[] {
  const out: ReplayMismatch[] = [];
  if (recorded.systemPrompt.sha256 !== actual.systemPrompt.sha256)
    out.push({
      index,
      field: 'systemPrompt',
      recorded: recorded.systemPrompt,
      actual: actual.systemPrompt,
    });
  if (!sameList(recorded.tools, actual.tools))
    out.push({ index, field: 'tools', recorded: recorded.tools, actual: actual.tools });
  if (recorded.messages.total !== actual.messages.total)
    out.push({ index, field: 'messages', recorded: recorded.messages, actual: actual.messages });
  return out;
}

export interface ReplayOptions {
  /** Called for every difference between a request and the recorded one. */
  onMismatch?: (mismatch: ReplayMismatch) => void;
  /** Skip the request comparison (for scripted messages that have no recorded request). */
  compareRequests?: boolean;
}

export type ReplayStreamFn = StreamFn & {
  /** Recorded calls not served yet. */
  remaining(): number;
  /** Every difference seen so far. */
  mismatches: ReplayMismatch[];
};

/** Answer requests with recorded calls, in order. */
export function createReplayStreamFn(
  trace: readonly AgentTraceEvent[],
  options: ReplayOptions = {},
): ReplayStreamFn {
  const calls = trace
    .filter((event): event is ModelCallEvent => event.type === 'model_call')
    .sort((a, b) => a.index - b.index);
  let next = 0;
  const mismatches: ReplayMismatch[] = [];
  const report = (mismatch: ReplayMismatch) => {
    mismatches.push(mismatch);
    options.onMismatch?.(mismatch);
  };
  const replay: StreamFn = (_model, context) => {
    const index = next++;
    const call = calls[index];
    if (!call) {
      report({ index, field: 'exhausted' });
      return streamMessage({
        role: 'assistant',
        content: [],
        api: 'replay' as AssistantMessage['api'],
        provider: 'replay' as AssistantMessage['provider'],
        model: 'replay',
        usage: ZERO_USAGE,
        stopReason: 'error',
        errorMessage: `Replay has no recorded model call ${index} (recorded ${calls.length}).`,
        timestamp: Date.now(),
      });
    }
    if (options.compareRequests !== false) {
      for (const mismatch of compare(index, call.request, summarizeRequest(context)))
        report(mismatch);
    }
    return streamMessage({ ...call.message, timestamp: Date.now() });
  };
  return Object.assign(replay, { remaining: () => calls.length - next, mismatches });
}

/** Read a trace file and keep the calls of one trace (by id or by source; the first one otherwise). */
export function loadTrace(
  path: string,
  select?: { traceId?: string; source?: string },
): AgentTraceEvent[] {
  const events = parseTrace(readFileSync(path, 'utf8'));
  const starts = events.filter((event) => event.type === 'trace_start');
  const chosen =
    starts.find(
      (start) =>
        (select?.traceId === undefined || start.traceId === select.traceId) &&
        (select?.source === undefined || start.source === select.source),
    ) ?? (select ? undefined : starts[0]);
  if (!chosen) return [];
  return events.filter((event) => event.traceId === chosen.traceId);
}

/**
 * `OPENMAIC_AGENT_REPLAY=<trace.jsonl>` answers every connector of a source with the
 * traces of that source in the file, one trace per stream function, in file order.
 */
export function replayFromEnv(
  source: string,
  env: NodeJS.ProcessEnv = process.env,
): ReplayStreamFn | undefined {
  const path = env.OPENMAIC_AGENT_REPLAY?.trim();
  if (!path) return undefined;
  let state = replayFiles.get(path);
  if (!state) {
    const events = parseTrace(readFileSync(path, 'utf8'));
    state = { events, used: new Set() };
    replayFiles.set(path, state);
  }
  const start = state.events.find(
    (event) =>
      event.type === 'trace_start' && event.source === source && !state!.used.has(event.traceId),
  );
  if (!start) return undefined;
  state.used.add(start.traceId);
  return createReplayStreamFn(
    state.events.filter((event) => event.traceId === start.traceId),
    {
      onMismatch: (mismatch) =>
        console.warn(
          `[agent-replay] ${source} call ${mismatch.index}: ${mismatch.field} differs from the recording`,
        ),
    },
  );
}
const replayFiles = new Map<string, { events: AgentTraceEvent[]; used: Set<string> }>();

/** Build an assistant message for a scripted test. */
export function assistantMessage(parts: {
  text?: string;
  thinking?: string;
  toolCalls?: Array<{ id?: string; name: string; arguments?: JsonObject }>;
  stopReason?: AssistantMessage['stopReason'];
  errorMessage?: string;
  usage?: Partial<Pick<Usage, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>>;
}): AssistantMessage {
  const content: AssistantMessage['content'] = [];
  if (parts.thinking) content.push({ type: 'thinking', thinking: parts.thinking });
  if (parts.text) content.push({ type: 'text', text: parts.text });
  parts.toolCalls?.forEach((call, index) =>
    content.push({
      type: 'toolCall',
      id: call.id ?? `call_${index + 1}`,
      name: call.name,
      arguments: call.arguments ?? {},
    }),
  );
  const usage = { ...ZERO_USAGE, ...parts.usage };
  usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  return {
    role: 'assistant',
    content,
    api: 'scripted' as AssistantMessage['api'],
    provider: 'scripted' as AssistantMessage['provider'],
    model: 'scripted',
    usage,
    stopReason: parts.stopReason ?? (parts.toolCalls?.length ? 'toolUse' : 'stop'),
    ...(parts.errorMessage ? { errorMessage: parts.errorMessage } : {}),
    timestamp: Date.now(),
  };
}

/** A stream function that answers with the given messages, in order. */
export function scriptedStreamFn(messages: readonly AssistantMessage[]): ReplayStreamFn {
  return createReplayStreamFn(
    messages.map((message, index) => ({
      type: 'model_call' as const,
      traceId: 'scripted',
      index,
      startedAt: '',
      timing: { durationMs: 0 },
      request: {
        systemPrompt: { chars: 0, sha256: '' },
        messages: { total: 0, user: 0, assistant: 0, toolResult: 0 },
        tools: [],
        toolResults: [],
      },
      response: {
        stopReason: message.stopReason,
        text: '',
        thinkingChars: 0,
        toolCalls: [],
        usage: message.usage,
      },
      message,
    })),
    { compareRequests: false },
  );
}
