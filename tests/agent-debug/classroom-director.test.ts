/**
 * Debug suite: the live classroom chat. The real Director loop and its child agents
 * (teacher, classmates) run on pi; only their model calls come from recorded traces,
 * one per source, through the loop's own `streamFnFactory` seam. No network, no key.
 */
import type { LanguageModel } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { runPiClassroomRequest, scenarioAgentConfig } from '@/eval/orchestration/pi-harness';
import {
  assistantMessage,
  createReplayStreamFn,
  scriptedStreamFn,
  type ReplayStreamFn,
} from '@/lib/agent/debug/replay';
import {
  createMemoryTraceSink,
  traceStreamFn,
  type AgentTraceEvent,
  type AgentTraceSink,
  type ModelCallEvent,
} from '@/lib/agent/debug/trace';
import type { PiStreamFnFactory } from '@/lib/chat/pi/types';
import type { StatelessChatRequest } from '@/lib/types/chat';
import type { ChildRuntimeMode } from '@/lib/chat/pi/child-runtime';
import { recordedFixture } from './helpers';

const AGENTS = [
  { id: 'teacher', name: 'Teacher', role: 'teacher' as const, priority: 10 },
  { id: 'peer', name: 'Mia', role: 'student' as const, priority: 4 },
];

function request(question: string): StatelessChatRequest {
  return {
    messages: [
      {
        id: 'user-0',
        role: 'user',
        parts: [{ type: 'text', text: question }],
        metadata: { createdAt: 0 },
      },
    ] as unknown as StatelessChatRequest['messages'],
    storeState: {
      stage: null,
      scenes: [],
      currentSceneId: null,
      mode: 'playback',
      whiteboardOpen: false,
    },
    config: {
      agentIds: AGENTS.map((agent) => agent.id),
      agentConfigs: AGENTS.map((agent) => scenarioAgentConfig(agent)),
      sessionType: 'qa',
    },
    directorState: { turnCount: 0, agentResponses: [], whiteboardLedger: [] },
  };
}

const TEACHER_REPLY = 'The derivative of x squared is 2x: the slope doubles as x grows.';

const directorScript = () => [
  assistantMessage({
    toolCalls: [
      {
        id: 'call_teacher',
        name: 'call_agent',
        arguments: { agentId: 'teacher', instruction: 'Answer the derivative question directly.' },
      },
    ],
  }),
  assistantMessage({ text: '' }),
];
const childScript = () => [assistantMessage({ text: TEACHER_REPLY })];

/** One stream function per (source, agent), each from its own script or recording. */
function factoryFrom(pick: (source: string) => StreamFn): {
  factory: PiStreamFnFactory;
  sources: string[];
} {
  const sources: string[] = [];
  return {
    sources,
    factory: (options) => {
      const source = options.source ?? 'maic-agent';
      sources.push(source);
      return pick(source);
    },
  };
}

async function run(mode: ChildRuntimeMode, factory: PiStreamFnFactory) {
  return runPiClassroomRequest(
    request('What is the derivative of x squared?'),
    { model: {} as LanguageModel, modelInfo: null },
    undefined,
    { childRuntimeMode: mode, streamFnFactory: factory },
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('network is forbidden in the agent debug suite');
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function recordWith(sink: AgentTraceSink) {
  const scripts = new Map<string, () => ReturnType<typeof directorScript>>([
    ['pi-chat-director', directorScript],
  ]);
  return factoryFrom((source) =>
    traceStreamFn(scriptedStreamFn((scripts.get(source) ?? childScript)()), { source, sink }),
  );
}

function replayFrom(trace: AgentTraceEvent[]) {
  const replays: ReplayStreamFn[] = [];
  const used = new Set<string>();
  const result = factoryFrom((source) => {
    const start = trace.find(
      (event) =>
        event.type === 'trace_start' && event.source === source && !used.has(event.traceId),
    );
    if (!start) throw new Error(`No recorded ${source} trace left`);
    used.add(start.traceId);
    const replay = createReplayStreamFn(trace.filter((event) => event.traceId === start.traceId));
    replays.push(replay);
    return replay;
  });
  return { ...result, replays };
}

describe.each<ChildRuntimeMode>(['legacy', 'native'])(
  'classroom Director with %s child agents',
  (mode) => {
    it('replays a recorded classroom turn: the Director calls the teacher, who answers', async () => {
      const trace = await recordedFixture(`classroom-director-${mode}`, async (sink) => {
        await run(mode, recordWith(sink).factory);
      });
      const { factory, sources, replays } = replayFrom(trace);
      const { events, done } = await run(mode, factory);

      expect(sources[0]).toBe('pi-chat-director');
      expect(sources).toContain(mode === 'native' ? 'pi-chat-native-child' : 'pi-chat-child');
      expect(replays.flatMap((replay) => replay.mismatches)).toEqual([]);
      expect(replays.every((replay) => replay.remaining() === 0)).toBe(true);

      const calls = (done.directorToolTrace ?? []).filter(
        (entry) => entry.toolName === 'call_agent',
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ args: { agentId: 'teacher' } });
      expect(JSON.stringify(events)).toContain('slope doubles');
    });

    it('records each model call with the Director prompt and the call_agent tool', async () => {
      const sink = createMemoryTraceSink();
      await run(mode, recordWith(sink).factory);
      const starts = sink.events.filter((event) => event.type === 'trace_start');
      const director = starts.find((event) => event.source === 'pi-chat-director')!;
      const directorCalls = sink.events.filter(
        (event): event is ModelCallEvent =>
          event.type === 'model_call' && event.traceId === director.traceId,
      );
      expect(directorCalls.length).toBeGreaterThanOrEqual(1);
      expect(directorCalls[0]!.request.systemPrompt.chars).toBeGreaterThan(200);
      expect(directorCalls[0]!.request.tools).toContain('call_agent');
      expect(directorCalls[0]!.response.toolCalls[0]).toMatchObject({ name: 'call_agent' });
      if (directorCalls[1]) {
        expect(directorCalls[1].request.toolResults[0]).toMatchObject({ toolName: 'call_agent' });
      }
    });
  },
);
