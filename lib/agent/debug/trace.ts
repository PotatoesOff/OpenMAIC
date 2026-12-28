/**
 * Agent debug traces.
 *
 * Every Pi agent in OpenMAIC (the workbench and project-lesson runner, the classroom
 * Director and its child agents, and the summarizers) reaches the model through one
 * stream function, `createCallLlmStreamFn`. A trace wraps that stream function and
 * writes one JSON line per model call:
 *
 * - what was asked: the system prompt (size and hash), the messages by role, the
 *   tool names, and the tool results that came back since the previous call (with
 *   pi's own `durationMs` for each tool);
 * - what came back: text, thinking, tool calls with their arguments, stop reason,
 *   error, and token usage;
 * - timing: time to the first streamed delta and total duration;
 * - the complete assistant message, so the trace can be replayed (see `replay.ts`).
 *
 * Recording is off unless `OPENMAIC_AGENT_TRACE` names a directory (or is `1`, for
 * `data/agent-traces`). Traces hold prompts and learner text in clear: keep them on
 * the machine that runs OpenMAIC.
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Message,
  type ToolResultMessage,
  type TranscriptContext,
  type Usage,
} from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { resolveStreamContext } from '@/lib/agent/runtime/pi-context';

export const AGENT_TRACE_VERSION = 1;

/** How much of a text field a trace keeps in its summaries (the full message is kept separately). */
const PREVIEW_CHARS = 400;

export interface TraceToolResult {
  toolCallId: string;
  toolName: string;
  isError: boolean;
  durationMs?: number;
  preview: string;
}

export interface TraceRequest {
  systemPrompt: { chars: number; sha256: string };
  messages: { total: number; user: number; assistant: number; toolResult: number };
  tools: string[];
  /** Tool results after the last assistant message: the outcome of the previous call's tool calls. */
  toolResults: TraceToolResult[];
  /** The newest user message, shortened. */
  lastUser?: string;
}

export interface TraceResponse {
  stopReason: AssistantMessage['stopReason'];
  errorMessage?: string;
  text: string;
  thinkingChars: number;
  toolCalls: Array<{ id: string; name: string; arguments: unknown }>;
  usage: Usage;
}

export type AgentTraceEvent =
  | {
      type: 'trace_start';
      version: number;
      traceId: string;
      source: string;
      label?: string;
      startedAt: string;
    }
  | {
      type: 'model_call';
      traceId: string;
      index: number;
      startedAt: string;
      timing: { firstDeltaMs?: number; durationMs: number };
      request: TraceRequest;
      response: TraceResponse;
      /** The final assistant message as pi received it, used for replay. */
      message: AssistantMessage;
    };

export type ModelCallEvent = Extract<AgentTraceEvent, { type: 'model_call' }>;

/** Where trace events go. */
export interface AgentTraceSink {
  record(event: AgentTraceEvent): void;
  /** Resolves once every recorded event is stored. */
  flush?(): Promise<void>;
}

/** Keeps events in memory, for tests and the in-process viewer. */
export function createMemoryTraceSink(): AgentTraceSink & { events: AgentTraceEvent[] } {
  const events: AgentTraceEvent[] = [];
  return { events, record: (event) => void events.push(event) };
}

/** Appends events to `<dir>/<date>/<source>-<traceId>.jsonl`, in order, without blocking the stream. */
export function createFileTraceSink(dir: string): AgentTraceSink {
  let chain: Promise<void> = Promise.resolve();
  const paths = new Map<string, string>();
  return {
    record(event) {
      chain = chain
        .then(async () => {
          let path = paths.get(event.traceId);
          if (!path) {
            const day = new Date().toISOString().slice(0, 10);
            const source = event.type === 'trace_start' ? event.source : 'agent';
            await mkdir(join(dir, day), { recursive: true });
            path = join(dir, day, `${safeName(source)}-${event.traceId}.jsonl`);
            paths.set(event.traceId, path);
          }
          await appendFile(path, `${JSON.stringify(event)}\n`, 'utf8');
        })
        .catch(() => {
          // Tracing must never fail a lesson; a lost line only costs debug data.
        });
    },
    flush: () => chain,
  };
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60) || 'agent';
}

/** The sink `OPENMAIC_AGENT_TRACE` asks for, or undefined when tracing is off. */
export function traceSinkFromEnv(env: NodeJS.ProcessEnv = process.env): AgentTraceSink | undefined {
  const value = env.OPENMAIC_AGENT_TRACE?.trim();
  if (!value || value === '0' || value === 'false') return undefined;
  const dir =
    value === '1' || value === 'true' ? join(process.cwd(), 'data', 'agent-traces') : value;
  return sharedFileSinks.get(dir) ?? sharedFileSinks.set(dir, createFileTraceSink(dir)).get(dir);
}
const sharedFileSinks = new Map<string, AgentTraceSink>();

function preview(text: string): string {
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
}

function contentText(content: Message['content']): string {
  if (typeof content === 'string') return content;
  return content
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'image') return '[image]';
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

export function summarizeRequest(context: TranscriptContext): TraceRequest {
  const resolved = resolveStreamContext(context);
  const counts = { total: resolved.messages.length, user: 0, assistant: 0, toolResult: 0 };
  let lastAssistant = -1;
  resolved.messages.forEach((message, index) => {
    if (message.role !== 'system') counts[message.role] += 1;
    if (message.role === 'assistant') lastAssistant = index;
  });
  const toolResults = resolved.messages
    .slice(lastAssistant + 1)
    .filter((message): message is ToolResultMessage => message.role === 'toolResult')
    .map((message) => ({
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      isError: message.isError,
      ...(message.durationMs === undefined ? {} : { durationMs: message.durationMs }),
      preview: preview(contentText(message.content)),
    }));
  const lastUser = resolved.messages.findLast((message) => message.role === 'user');
  return {
    systemPrompt: {
      chars: resolved.systemPrompt.length,
      sha256: createHash('sha256').update(resolved.systemPrompt).digest('hex').slice(0, 16),
    },
    messages: counts,
    tools: resolved.tools.map((tool) => tool.name),
    toolResults,
    ...(lastUser ? { lastUser: preview(contentText(lastUser.content)) } : {}),
  };
}

export function summarizeResponse(message: AssistantMessage): TraceResponse {
  let text = '';
  let thinkingChars = 0;
  const toolCalls: TraceResponse['toolCalls'] = [];
  for (const part of message.content) {
    if (part.type === 'text') text += part.text;
    else if (part.type === 'thinking') thinkingChars += part.thinking.length;
    else if (part.type === 'toolCall')
      toolCalls.push({ id: part.id, name: part.name, arguments: part.arguments });
  }
  return {
    stopReason: message.stopReason,
    ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
    text: preview(text),
    thinkingChars,
    toolCalls,
    usage: message.usage,
  };
}

function isDelta(event: AssistantMessageEvent): boolean {
  return (
    event.type === 'text_delta' ||
    event.type === 'thinking_delta' ||
    event.type === 'toolcall_delta'
  );
}

export interface TraceStreamFnOptions {
  source: string;
  sink: AgentTraceSink;
  /** Free text that helps find the trace later (a session id, a scenario name). */
  label?: string;
  traceId?: string;
}

/**
 * Wrap a stream function so each call is recorded. Events pass through unchanged and in
 * order; the wrapper only watches them.
 */
export function traceStreamFn(
  inner: StreamFn,
  options: TraceStreamFnOptions,
): StreamFn & { traceId: string } {
  const traceId = options.traceId ?? randomUUID().slice(0, 8);
  let index = 0;
  let started = false;
  const traced: StreamFn = (model, context, streamOptions) => {
    if (!started) {
      started = true;
      options.sink.record({
        type: 'trace_start',
        version: AGENT_TRACE_VERSION,
        traceId,
        source: options.source,
        ...(options.label ? { label: options.label } : {}),
        startedAt: new Date().toISOString(),
      });
    }
    const callIndex = index++;
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    const request = summarizeRequest(context);
    const out = createAssistantMessageEventStream();
    let firstDeltaMs: number | undefined;
    void (async () => {
      const upstream = await inner(model, context, streamOptions);
      for await (const event of upstream) {
        if (firstDeltaMs === undefined && isDelta(event)) firstDeltaMs = performance.now() - t0;
        out.push(event);
      }
      const message = await upstream.result();
      out.end(message);
      options.sink.record({
        type: 'model_call',
        traceId,
        index: callIndex,
        startedAt,
        timing: {
          ...(firstDeltaMs === undefined ? {} : { firstDeltaMs: Math.round(firstDeltaMs) }),
          durationMs: Math.round(performance.now() - t0),
        },
        request,
        response: summarizeResponse(message),
        message,
      });
    })().catch((error: unknown) => {
      // A stream function must not reject; report it the way pi expects a failure.
      const message: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: 'unknown' as AssistantMessage['api'],
        provider: 'unknown' as AssistantMessage['provider'],
        model: 'trace',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now(),
      };
      out.push({ type: 'error', reason: 'error', error: message });
    });
    return out;
  };
  return Object.assign(traced, { traceId });
}

/** Parse a JSONL trace file's text. Lines that are not trace events are skipped. */
export function parseTrace(text: string): AgentTraceEvent[] {
  const events: AgentTraceEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as AgentTraceEvent;
      if (event && (event.type === 'trace_start' || event.type === 'model_call'))
        events.push(event);
    } catch {
      // ignore a torn last line
    }
  }
  return events;
}
