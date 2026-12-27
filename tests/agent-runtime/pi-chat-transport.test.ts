/**
 * The agent loop's model calls to a provider pi-ai serves (OpenRouter, an
 * OpenAI-compatible endpoint, Ollama, Lemonade) go through pi-ai's
 * `openai-completions` API, with the provider's `compat` settings, on the same
 * transport as the AI SDK path.
 */
import { Type } from 'typebox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Message as PiMessage } from '@earendil-works/pi-ai';

import { createCallLlmStreamFn } from '@/lib/agent/runtime/stream-fn';
import { toTranscriptContext } from '@/lib/agent/runtime/pi-context';
import { attachModelFallback } from '@/lib/ai/model-fallbacks';
import { piTargetOf } from '@/lib/ai/pi/target';
import { getModel } from '@/lib/ai/providers';
import type { ProviderId } from '@/lib/types/provider';

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

let sent: Sent[] = [];
let answers: Array<() => Response> = [];

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  id: 'chatcmpl-1',
  object: 'chat.completion.chunk',
  created: 1764000000,
  model: 'test-model',
  choices: [{ index: 0, delta, finish_reason: finish }],
});

const sse = (chunks: Record<string, unknown>[]) =>
  new Response(
    [...chunks.map((value) => `data: ${JSON.stringify(value)}\n\n`), 'data: [DONE]\n\n'].join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

const usage = {
  id: 'chatcmpl-1',
  object: 'chat.completion.chunk',
  created: 1764000000,
  model: 'test-model',
  choices: [],
  usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
};

beforeEach(() => {
  sent = [];
  answers = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      sent.push({
        url,
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      const answer = answers.shift();
      if (!answer) throw new Error(`no answer for ${url}`);
      return answer();
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function model(providerId: string, extra: Record<string, unknown> = {}) {
  return getModel({
    providerId: providerId as ProviderId,
    modelId: 'test-model',
    apiKey: 'sk-test',
    ...extra,
  }).model;
}

const tools = [
  {
    name: 'make_slide',
    description: 'Make a slide',
    parameters: Type.Object({ title: Type.String() }),
  },
];

async function turn(languageModel: ReturnType<typeof model>, messages?: PiMessage[]) {
  const stream = createCallLlmStreamFn({ languageModel, source: 'test-pi-chat' });
  return (
    await stream(
      { id: 'test-model' } as never,
      toTranscriptContext({
        systemPrompt: 'You build courses.',
        messages: messages ?? [{ role: 'user', content: 'Teach fractions', timestamp: 0 }],
        tools,
      }),
    )
  ).result();
}

describe('chat through pi-ai', () => {
  it('serves OpenRouter, OpenAI-compatible endpoints, Ollama and Lemonade, and no other chat', () => {
    expect(piTargetOf(model('openrouter'))).toBeDefined();
    expect(piTargetOf(model('ollama'))).toBeDefined();
    expect(piTargetOf(model('lemonade'))).toBeDefined();
    expect(piTargetOf(model('openai', { baseUrl: 'https://llm.example/v1' }))).toBeDefined();
    expect(piTargetOf(model('openai'))).toBeUndefined();
    expect(piTargetOf(model('deepseek'))).toBeUndefined();
    // A proxy stays on the AI SDK transport for now.
    expect(piTargetOf(model('openrouter', { proxy: 'http://127.0.0.1:7890' }))).toBeUndefined();
    vi.stubEnv('OPENMAIC_CHAT_TRANSPORT', 'ai-sdk');
    expect(piTargetOf(model('openrouter'))).toBeUndefined();
  });

  it('streams thinking and text from an OpenRouter model, with the key and usage', async () => {
    answers.push(() =>
      sse([
        chunk({ role: 'assistant', reasoning: 'Halves first.' }),
        chunk({ content: 'A fraction is ' }),
        chunk({ content: 'a part of a whole.' }, 'stop'),
        usage,
      ]),
    );
    const message = await turn(model('openrouter'));
    expect(message.stopReason).toBe('stop');
    expect(message.content).toEqual([
      expect.objectContaining({ type: 'thinking', thinking: 'Halves first.' }),
      expect.objectContaining({ type: 'text', text: 'A fraction is a part of a whole.' }),
    ]);
    expect(message.usage).toMatchObject({ input: 12, output: 5 });
    const [request] = sent;
    expect(request!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(request!.headers.get('authorization')).toBe('Bearer sk-test');
    expect(request!.body).toMatchObject({ model: 'test-model', stream: true });
    expect(request!.body.messages).toEqual([
      expect.objectContaining({ role: 'system', content: 'You build courses.' }),
      { role: 'user', content: 'Teach fractions' },
    ]);
    expect((request!.body.tools as Array<{ function: { name: string } }>)[0]!.function.name).toBe(
      'make_slide',
    );
  });

  it('reads a tool call as a pi tool call', async () => {
    answers.push(() =>
      sse([
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'make_slide', arguments: '{"title":' },
            },
          ],
        }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '"Halves"}' } }] }, 'tool_calls'),
      ]),
    );
    const message = await turn(model('openrouter'));
    expect(message.stopReason).toBe('toolUse');
    expect(message.content).toEqual([
      expect.objectContaining({
        type: 'toolCall',
        id: 'call_1',
        name: 'make_slide',
        arguments: { title: 'Halves' },
      }),
    ]);
  });

  it('sends a keyless local server no Authorization header, and Lemonade no stream_options', async () => {
    answers.push(() => sse([chunk({ role: 'assistant', content: 'Hi' }, 'stop')]));
    await turn(model('lemonade', { apiKey: '' }));
    expect(sent[0]!.url).toBe('http://localhost:13305/v1/chat/completions');
    expect(sent[0]!.headers.has('authorization')).toBe(false);
    expect(sent[0]!.body).not.toHaveProperty('stream_options');
  });

  it('sends a self-hosted server the system role and no store, and OpenAI its own', async () => {
    answers.push(() => sse([chunk({ role: 'assistant', content: 'Hi' }, 'stop')]));
    answers.push(() => sse([chunk({ role: 'assistant', content: 'Hi' }, 'stop')]));
    await turn(model('openai', { baseUrl: 'http://llm.internal/v1' }));
    await turn(model('ollama', { apiKey: '' }));
    for (const { body } of sent) {
      expect((body.messages as Array<{ role: string }>)[0]!.role).toBe('system');
      expect(body).not.toHaveProperty('store');
    }
    expect(piTargetOf(model('openai', { baseUrl: 'http://llm.internal/v1' }))!.model.provider).toBe(
      'openai-compatible',
    );
  });

  it('sends thinking only when set, as the AI SDK path did', async () => {
    for (let i = 0; i < 4; i++) {
      answers.push(() => sse([chunk({ role: 'assistant', content: 'Hi' }, 'stop')]));
    }
    const run = async (languageModel: ReturnType<typeof model>, thinkingConfig?: object) =>
      (
        await createCallLlmStreamFn({ languageModel, source: 'test-pi-chat', thinkingConfig })(
          { id: 'test-model' } as never,
          toTranscriptContext({ messages: [{ role: 'user', content: 'Hi', timestamp: 0 }] }),
        )
      ).result();
    const local = model('openai', { baseUrl: 'http://llm.internal/v1' });
    await run(local);
    await run(local, { enabled: false });
    await run(local, { enabled: true, budgetTokens: 2048 });
    await run(model('openrouter'), { enabled: false });
    expect(sent[0]!.body).not.toHaveProperty('chat_template_kwargs');
    expect(sent[0]!.body).not.toHaveProperty('reasoning_effort');
    expect(sent[1]!.body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(sent[2]!.body.chat_template_kwargs).toEqual({
      enable_thinking: true,
      thinking_budget: 2048,
    });
    // As the AI SDK path sent it: an OpenRouter model the catalog lacks gets the generic switch.
    expect(sent[3]!.body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(sent[3]!.body).not.toHaveProperty('reasoning');
  });

  it("applies the provider's compat settings", async () => {
    answers.push(() => sse([chunk({ role: 'assistant', content: 'Hi' }, 'stop')]));
    answers.push(() => sse([chunk({ role: 'assistant', content: 'Hi' }, 'stop')]));
    await turn(model('openai', { baseUrl: 'https://llm.example/v1' }));
    await turn(
      model('openai', {
        baseUrl: 'https://llm.example/v1',
        compat: { supportsUsageInStreaming: false, maxTokensField: 'max_tokens' },
      }),
    );
    expect(sent[0]!.url).toBe('https://llm.example/v1/chat/completions');
    expect(sent[0]!.body).toHaveProperty('stream_options');
    expect(sent[1]!.body).not.toHaveProperty('stream_options');
  });

  it('retries a server error, then tries the slot fallback once', async () => {
    const failing = () => new Response('{"error":{"message":"overloaded"}}', { status: 503 });
    answers.push(failing, failing, failing);
    answers.push(() => sse([chunk({ role: 'assistant', content: 'From the fallback' }, 'stop')]));
    const primary = model('openrouter');
    const fallback = model('ollama', { apiKey: '' });
    attachModelFallback(primary, async () => ({
      model: fallback,
      modelString: 'ollama:test-model',
    }));
    const message = await turn(primary);
    expect(message.stopReason).toBe('stop');
    expect(message.content).toEqual([
      expect.objectContaining({ type: 'text', text: 'From the fallback' }),
    ]);
    expect(sent.map(({ url }) => new URL(url).host)).toEqual([
      'openrouter.ai',
      'openrouter.ai',
      'openrouter.ai',
      'localhost:11434',
    ]);
  }, 20_000);

  it('stops on a refusal no retry helps, with its message', async () => {
    answers.push(() => new Response('{"error":{"message":"Invalid API key"}}', { status: 401 }));
    const message = await turn(model('openrouter'));
    expect(message.stopReason).toBe('error');
    expect(message.errorMessage).toMatch(/401|Invalid API key/);
    expect(sent).toHaveLength(1);
  });
});

describe('AI SDK calls on a model pi-ai serves', () => {
  it('runs a tool loop: the call, its result sent back, then the answer', async () => {
    const { generateText, stepCountIs, tool } = await import('ai');
    const { z } = await import('zod');
    answers.push(() =>
      sse([
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'lookup', arguments: '{"term":"leaf"}' },
            },
          ],
        }),
        chunk({}, 'tool_calls'),
        usage,
      ]),
    );
    answers.push(() =>
      sse([chunk({ role: 'assistant', content: 'A leaf makes sugar.' }, 'stop'), usage]),
    );
    const result = await generateText({
      model: model('openrouter'),
      system: 'Answer briefly.',
      prompt: 'What does a leaf do?',
      tools: {
        lookup: tool({
          description: 'Look a term up',
          inputSchema: z.object({ term: z.string() }),
          execute: async ({ term }) => `${term}: makes sugar from light`,
        }),
      },
      stopWhen: stepCountIs(3),
      maxRetries: 0,
    });
    expect(result.text).toBe('A leaf makes sugar.');
    expect(result.steps).toHaveLength(2);
    expect(result.totalUsage.inputTokens).toBe(24);
    const second = sent[1]!.body.messages as Array<Record<string, unknown>>;
    expect(second.map(({ role }) => role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(second[3]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_1',
      content: 'leaf: makes sugar from light',
    });
    expect(
      (sent[0]!.body.tools as Array<{ function: { parameters: object } }>)[0]!.function,
    ).toMatchObject({ name: 'lookup', parameters: { type: 'object' } });
  });

  it('asks for JSON in the shape a structured output wants', async () => {
    const { generateText, Output } = await import('ai');
    const { z } = await import('zod');
    answers.push(() => sse([chunk({ role: 'assistant', content: '{"title":"Leaves"}' }, 'stop')]));
    const result = await generateText({
      model: model('openai', { baseUrl: 'http://llm.internal/v1' }),
      prompt: 'Title this',
      output: Output.object({ schema: z.object({ title: z.string() }) }),
      maxRetries: 0,
    });
    expect(result.output).toEqual({ title: 'Leaves' });
    expect(sent[0]!.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { schema: { type: 'object' } },
    });
  });
});
