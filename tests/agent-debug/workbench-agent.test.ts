/**
 * Debug suite: the workbench agent (also the project-lesson tutor), as `buildAgent`
 * builds it for the runner, driven by a recorded trace instead of a model.
 *
 * Pins what the pi 1.x upgrade could silently break: every request still carries the
 * system prompt and the tool declarations, tools run and their results go back to
 * the model, and OpenMAIC's listeners never see pi's system-message plumbing.
 */
import type { AgentEvent, AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from 'typebox';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ streamLLM: vi.fn() }));
vi.mock('@/lib/ai/llm', () => ({ streamLLM: mocks.streamLLM }));

import { buildAgent } from '@/lib/agent/runtime/build-agent';
import { createCallLlmStreamFn } from '@/lib/agent/runtime/stream-fn';
import { assistantMessage, createReplayStreamFn, scriptedStreamFn } from '@/lib/agent/debug/replay';
import { createMemoryTraceSink, traceStreamFn, type ModelCallEvent } from '@/lib/agent/debug/trace';
import { recordedFixture } from './helpers';

const SYSTEM = 'You are the OpenMAIC workbench agent. Build the course the teacher asks for.';

const SceneParams = Type.Object({ title: Type.String(), kind: Type.String() });
const QuizParams = Type.Object({ sceneId: Type.String(), questions: Type.Number() });

type SceneArgs = { title: string; kind: string };
type QuizArgs = { sceneId: string; questions: number };

function tools(log: string[]): AgentTool[] {
  return [
    {
      name: 'add_scene',
      label: 'Add scene',
      description: 'Add a scene to the course',
      parameters: SceneParams,
      execute: async (_id, raw) => {
        const params = raw as SceneArgs;
        log.push(`add_scene:${params.title}`);
        return {
          content: [{ type: 'text', text: `scene s1 "${params.title}" added` }],
          details: { sceneId: 's1' },
        };
      },
    },
    {
      name: 'add_quiz',
      label: 'Add quiz',
      description: 'Add a quiz to a scene',
      parameters: QuizParams,
      execute: async (_id, raw) => {
        const params = raw as QuizArgs;
        log.push(`add_quiz:${params.sceneId}:${params.questions}`);
        return { content: [{ type: 'text', text: 'quiz added' }], details: {} };
      },
    },
  ] as AgentTool[];
}

const SCRIPT = () => [
  assistantMessage({
    thinking: 'One slide scene first, then a quiz on it.',
    text: 'I will add the scene.',
    toolCalls: [
      { id: 'call_scene', name: 'add_scene', arguments: { title: 'Derivatives', kind: 'slide' } },
    ],
    usage: { input: 812, output: 64 },
  }),
  assistantMessage({
    toolCalls: [{ id: 'call_quiz', name: 'add_quiz', arguments: { sceneId: 's1', questions: 3 } }],
    usage: { input: 905, output: 31, cacheRead: 780 },
  }),
  assistantMessage({
    text: 'Done: one scene on derivatives with a 3-question quiz.',
    usage: { input: 960, output: 18 },
  }),
];

async function runAgent(streamFn: Parameters<typeof buildAgent>[0]['streamFn'], log: string[]) {
  const agent = buildAgent({
    streamFn,
    systemPrompt: SYSTEM,
    tools: tools(log),
    allowedToolNames: new Set(['add_scene', 'add_quiz']),
  });
  const events: AgentEvent[] = [];
  agent.subscribe((event) => void events.push(event));
  await agent.prompt('Make a short lesson on derivatives with a quiz.');
  await agent.waitForIdle();
  return { agent, events };
}

describe('workbench agent, replayed from a recorded trace', () => {
  it('runs the recorded tool loop and asks with the same prompt and tools as the recording', async () => {
    const trace = await recordedFixture('workbench-tool-loop', async (sink) => {
      await runAgent(
        traceStreamFn(scriptedStreamFn(SCRIPT()), { source: 'agent-runtime', sink }),
        [],
      );
    });
    const calls = trace.filter((event): event is ModelCallEvent => event.type === 'model_call');
    expect(calls).toHaveLength(3);
    // The recording shows what each call was asked: prompt, tools, and the tool results.
    expect(calls.every((call) => call.request.systemPrompt.chars === SYSTEM.length)).toBe(true);
    expect(calls[0]!.request.tools).toEqual(['add_scene', 'add_quiz']);
    expect(calls[1]!.request.toolResults).toMatchObject([
      { toolName: 'add_scene', isError: false },
    ]);
    expect(calls[2]!.request.toolResults).toMatchObject([{ toolName: 'add_quiz', isError: false }]);

    const log: string[] = [];
    const replay = createReplayStreamFn(trace);
    const { agent } = await runAgent(replay, log);
    expect(replay.mismatches).toEqual([]);
    expect(replay.remaining()).toBe(0);
    expect(log).toEqual(['add_scene:Derivatives', 'add_quiz:s1:3']);
    const last = agent.state.messages.at(-1);
    expect(last).toMatchObject({ role: 'assistant', stopReason: 'stop' });
  });

  it('reports a prompt or tool change against the recording', async () => {
    const trace = await recordedFixture('workbench-tool-loop', async () => {
      throw new Error('the first test records this fixture');
    });
    const replay = createReplayStreamFn(trace);
    const agent = buildAgent({
      streamFn: replay,
      systemPrompt: `${SYSTEM} Always add a summary scene.`,
      tools: tools([]).slice(0, 1),
      allowedToolNames: new Set(['add_scene', 'add_quiz']),
    });
    await agent.prompt('Make a short lesson on derivatives with a quiz.');
    await agent.waitForIdle();
    const fields = new Set(replay.mismatches.map((mismatch) => mismatch.field));
    expect(fields).toContain('systemPrompt');
    expect(fields).toContain('tools');
  });

  it('keeps pi system messages away from OpenMAIC listeners and stored history', async () => {
    const { agent, events } = await runAgent(scriptedStreamFn(SCRIPT()), []);
    const messageEvents = events.filter((event) => event.type.startsWith('message_'));
    expect(messageEvents.length).toBeGreaterThan(0);
    expect(
      messageEvents.some((event) => 'message' in event && event.message.role === 'system'),
    ).toBe(false);
    const end = events.find((event) => event.type === 'agent_end');
    expect(end && 'messages' in end && end.messages.some((m) => m.role === 'system')).toBe(false);
    // Pi's own transcript keeps its leading system message; it is pi's, not the app's.
    expect(agent.state.messages[0]).toMatchObject({ role: 'system', content: SYSTEM });
  });

  it('drops a system message from seeded history so the current prompt applies', async () => {
    const replay = scriptedStreamFn([assistantMessage({ text: 'Hello again.' })]);
    const sink = createMemoryTraceSink();
    const agent = buildAgent({
      streamFn: traceStreamFn(replay, { source: 'agent-runtime', sink }),
      systemPrompt: SYSTEM,
      tools: [],
      allowedToolNames: new Set(),
      history: [
        { role: 'system', content: 'an old prompt from a stored transcript', timestamp: 0 },
        { role: 'user', content: 'Hi', timestamp: 1 },
      ],
    });
    await agent.prompt('Are you there?');
    const call = sink.events.find((event): event is ModelCallEvent => event.type === 'model_call');
    expect(call?.request.systemPrompt.chars).toBe(SYSTEM.length);
    expect(call?.request.messages.user).toBe(2);
  });
});

describe('workbench agent on the real connector (AI SDK mocked)', () => {
  beforeEach(() => mocks.streamLLM.mockReset());

  it('sends the system prompt and every tool on each request', async () => {
    const replies = [
      [
        {
          type: 'tool-call',
          toolCallId: 'c1',
          toolName: 'add_scene',
          input: { title: 'Limits', kind: 'slide' },
        },
        {
          type: 'finish',
          finishReason: 'tool-calls',
          totalUsage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
      [
        { type: 'text-delta', text: 'Added.' },
        { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 12, outputTokens: 2 } },
      ],
    ];
    mocks.streamLLM.mockImplementation(() => ({
      fullStream: (async function* () {
        for (const part of replies.shift() ?? []) yield part;
      })(),
      usage: new Promise(() => {}),
    }));
    const sink = createMemoryTraceSink();
    const log: string[] = [];
    await runAgent(createCallLlmStreamFn({ languageModel: {} as never, traceSink: sink }), log);

    expect(mocks.streamLLM).toHaveBeenCalledTimes(2);
    for (const [request] of mocks.streamLLM.mock.calls) {
      expect(request.system).toBe(SYSTEM);
      expect(Object.keys(request.tools)).toEqual(['add_scene', 'add_quiz']);
      expect(request.messages.some((message: { role: string }) => message.role === 'system')).toBe(
        false,
      );
    }
    expect(log).toEqual(['add_scene:Limits']);
    // The trace saw both calls, with usage and timing.
    const calls = sink.events.filter(
      (event): event is ModelCallEvent => event.type === 'model_call',
    );
    expect(calls.map((call) => call.response.stopReason)).toEqual(['toolUse', 'stop']);
    expect(calls[0]!.response.toolCalls).toEqual([
      { id: 'c1', name: 'add_scene', arguments: { title: 'Limits', kind: 'slide' } },
    ]);
    expect(calls[1]!.request.toolResults[0]).toMatchObject({
      toolName: 'add_scene',
      isError: false,
    });
    expect(typeof calls[1]!.request.toolResults[0]!.durationMs).toBe('number');
    expect(calls.every((call) => call.timing.durationMs >= 0)).toBe(true);
  });
});
