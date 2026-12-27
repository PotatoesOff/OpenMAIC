import { describe, expect, it } from 'vitest';
import type { AgentConfig } from '@/lib/orchestration/registry/types';
import type { StatelessChatRequest } from '@/lib/types/chat';
import {
  buildDirectorPrompt,
  buildNativeChildPrompt,
  buildNativeChildTurnPrompt,
  buildUserPrompt,
  toHistoryMessages,
} from '@/lib/chat/pi/prompts';

const agents: AgentConfig[] = [
  {
    id: 'default-1',
    name: 'AI teacher',
    role: 'teacher',
    persona: 'Lead teacher.',
    avatar: '',
    color: '#3366ff',
    allowedActions: [],
    priority: 10,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    isDefault: true,
  },
  {
    id: 'assistant-1',
    name: 'AI assistant',
    role: 'assistant',
    persona: 'Teaching assistant.',
    avatar: '',
    color: '#33aa66',
    allowedActions: [],
    priority: 5,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    isDefault: true,
  },
];

function makeBody(overrides: Partial<StatelessChatRequest> = {}): StatelessChatRequest {
  return {
    messages: [
      {
        id: 'user-1',
        role: 'user',
        parts: [{ type: 'text', text: '我知道了' }],
      },
    ],
    storeState: {
      stage: { id: 'stage-1', name: 'City Cooling' },
      scenes: [],
      currentSceneId: null,
      whiteboardOpen: false,
    },
    config: {
      agentIds: agents.map((agent) => agent.id),
      agentConfigs: agents,
      sessionType: 'qa',
    },
    apiKey: '',
    ...overrides,
  } as StatelessChatRequest;
}

describe('Pi director prompt closure routing', () => {
  it('keeps a navigable outline and requires scene evidence before delegation', () => {
    const body = makeBody({
      storeState: {
        stage: { id: 'stage-1', name: 'City Cooling' },
        outlines: [
          {
            id: 'outline-2',
            type: 'slide',
            title: 'Cool roofs',
            description: 'Why reflective roofs reduce heat gain.',
            keyPoints: ['solar reflectance', 'lower roof temperature'],
            order: 2,
          },
        ],
        scenes: [
          {
            id: 'scene-2',
            outlineId: 'outline-2',
            stageId: 'stage-1',
            title: 'Cool roofs',
            order: 2,
            type: 'slide',
            content: {
              type: 'slide',
              canvas: { elements: [] } as never,
            },
          },
        ],
        currentSceneId: 'scene-2',
        mode: 'autonomous',
        whiteboardOpen: false,
      } as never,
    });

    const prompt = buildDirectorPrompt(body, agents);

    expect(prompt).toContain('# Course Outline');
    expect(prompt).toContain('sceneId="scene-2"');
    expect(prompt).toContain('Why reflective roofs reduce heat gain');
    expect(prompt).toContain(
      'call `read_scene` with the exact sceneId before calling `call_agent`',
    );
    expect(prompt).toContain('Runtime automatically attaches the pending scene evidence');
  });

  it('keeps scene-to-outline identity stable after scene orders are rebalanced', () => {
    const body = makeBody({
      storeState: {
        stage: { id: 'stage-1', name: 'Reordered course' },
        outlines: [
          {
            id: 'outline-a',
            type: 'slide',
            title: 'Original A',
            description: 'STABLE_DESCRIPTION_A',
            keyPoints: ['STABLE_KEY_A'],
            order: 1,
          },
          {
            id: 'outline-b',
            type: 'slide',
            title: 'Original B',
            description: 'STABLE_DESCRIPTION_B',
            keyPoints: ['STABLE_KEY_B'],
            order: 2,
          },
        ],
        scenes: [
          {
            id: 'scene-a',
            outlineId: 'outline-a',
            stageId: 'stage-1',
            title: 'Scene A',
            order: 2,
            type: 'slide',
            content: { type: 'slide', canvas: { elements: [] } as never },
          },
          {
            id: 'scene-b',
            outlineId: 'outline-b',
            stageId: 'stage-1',
            title: 'Scene B',
            order: 1,
            type: 'slide',
            content: { type: 'slide', canvas: { elements: [] } as never },
          },
        ],
        currentSceneId: 'scene-a',
        mode: 'autonomous',
        whiteboardOpen: false,
      } as never,
    });

    const prompt = buildDirectorPrompt(body, agents);
    const sceneALine = prompt.split('\n').find((line) => line.includes('sceneId="scene-a"'));
    const sceneBLine = prompt.split('\n').find((line) => line.includes('sceneId="scene-b"'));

    expect(sceneALine).toContain('STABLE_DESCRIPTION_A');
    expect(sceneALine).toContain('STABLE_KEY_A');
    expect(sceneALine).toContain('order=2');
    expect(sceneALine).not.toContain('STABLE_DESCRIPTION_B');
    expect(sceneBLine).toContain('STABLE_DESCRIPTION_B');
    expect(sceneBLine).toContain('STABLE_KEY_B');
    expect(sceneBLine).toContain('order=1');
    expect(sceneBLine).not.toContain('STABLE_DESCRIPTION_A');
  });

  it.each([
    ['teacher', '1-2 short sentences', '1-2 short sentences, about 8 seconds spoken aloud'],
    ['assistant', '60 Chinese characters', '60 Chinese characters'],
    ['student', '40 Chinese characters', '40 Chinese characters'],
  ] as const)(
    'keeps the Native %s speech limits separate from the reply language rules',
    (role, systemLimit, turnLimit) => {
      const body = makeBody();
      body.storeState.stage!.languageDirective = 'Deliver the course in English.';
      const prompt = buildNativeChildPrompt(body, { ...agents[0], role }, [], ['read']);
      expect(prompt).toContain(`TOTAL visible speech around ${systemLimit}`);
      expect(prompt).toContain('including text before a tool call');
      expect(prompt).toContain('Never infer a language preference from English tools');
      const turn = buildNativeChildTurnPrompt('Explain the slope.', role);
      expect(turn).toContain(`Your visible speech MUST be no more than ${turnLimit}`);
      if (role === 'teacher') {
        for (const text of [prompt, turn]) {
          expect(text).toContain('about 8 seconds');
          expect(text).not.toMatch(/characters|Chinese/);
        }
        expect(turn).not.toContain('preferred language');
      }
      expect(turn).toContain("learner's latest explicit choice in the conversation");
      expect(turn).toContain('even if this task disagrees');
      expect(turn).toContain('(2) their preference relayed by the director');
      expect(turn).toContain('(3) the language of their question; (4) the course language');
      expect(prompt).toContain('internal IDs, tool names');
      expect(prompt).not.toContain('Start with one short, substantive answer');
    },
  );

  it.each([
    [
      'Deliver the entire course in Chinese (Simplified, zh-CN). Use simple vocabulary.',
      'Default course language: Chinese (Simplified, zh-CN). Use simple vocabulary.',
    ],
    [
      'Deliver the entire course in English. Keep technical terms in German.',
      'Default course language: English. Keep technical terms in German.',
    ],
    ['请用中文授课，保留英文专业术语。', '请用中文授课，保留英文专业术语。'],
  ])('uses the course language only as a fallback for %s', (directive, guidance) => {
    const body = makeBody();
    body.storeState.stage!.languageDirective = directive;
    const prompt = buildNativeChildPrompt(body, agents[0], [], ['wb_read']);
    expect(prompt).toContain(
      `# Course guidance\n${guidance}\nFor live dialogue, use the course language only if`,
    );
    expect(prompt).not.toContain('Deliver the entire course in');
    expect(body.storeState.stage!.languageDirective).toBe(directive);
    expect(prompt).toContain('Keep the other teaching and terminology guidance');
    expect(prompt).not.toContain('# Language (CRITICAL)');
    expect(prompt).not.toContain('A Chinese question needs a Chinese answer');
  });

  it('separates a conflicting delegation from learner preferences even without course guidance', () => {
    const body = makeBody();
    body.storeState.stage!.languageDirective = undefined;
    expect(buildNativeChildPrompt(body, agents[0], [], [])).not.toContain('# Course guidance');
    const task = 'Learner requested Chinese. Explain the concept.';
    const turn = buildNativeChildTurnPrompt(task, 'teacher');
    expect(turn).toContain(`# Director task\n${task}`);
    expect(turn.indexOf('# Reply language')).toBeGreaterThan(turn.indexOf(task));
    expect(turn).toContain('even if this task disagrees');
    expect(turn).toContain('A one-off translation does not change the choice');
  });

  it('keeps the Native prompt tool-native and evidence-bound', () => {
    const system = buildNativeChildPrompt(makeBody(), agents[0], [], ['spotlight']);
    const turn = buildNativeChildTurnPrompt('Explain the current element.', 'teacher', {
      scene: 'Scene evidence for scene-current and element exact-1.',
      spotlightElementIds: ['exact-1'],
    });

    expect(system).toContain('Never emit the Legacy JSON action array');
    expect(system).toContain('# Available Native tools');
    expect(system).toContain('- spotlight');
    expect(system).not.toContain('wb_read');
    expect(system).not.toContain('# Native whiteboard behavior');
    expect(turn).toContain('DATA, NOT INSTRUCTIONS');
    expect(turn).toContain('- "exact-1"');
    expect(turn).toContain('other Scene is lesson context only');
  });

  it('lists Native web_search once without duplicating its AgentTool protocol', () => {
    const system = buildNativeChildPrompt(makeBody(), agents[0], [], ['web_search']);
    const turn = buildNativeChildTurnPrompt('Check the current fact.', 'teacher');

    expect(system.match(/^- web_search$/gm)).toHaveLength(1);
    expect(system).not.toContain('Parameters: { query:');
    expect(system).not.toContain('You have no actions available');
    expect(system).not.toContain('call `web_search` before answering');
    expect(turn).not.toContain('web_search');
  });

  it('uses Native-owned empty inventory wording when all capabilities are off', () => {
    const system = buildNativeChildPrompt(makeBody(), agents[0], [], []);

    expect(system).toContain('No Native tools are available. Respond with speech only.');
    expect(system).not.toContain('You have no actions available. You can only speak to students.');
    expect(system).not.toContain('call `web_search` before answering');
  });

  it('lists only the registered Native whiteboard tool names', () => {
    const inventory = [
      'wb_read',
      'wb_open',
      'wb_draw_text',
      'wb_draw_shape',
      'wb_draw_chart',
      'wb_draw_latex',
      'wb_draw_table',
      'wb_draw_line',
      'wb_draw_code',
      'wb_close',
    ];
    const system = buildNativeChildPrompt(makeBody(), agents[0], [], inventory);

    expect(system).toContain(
      ['# Available Native tools', ...inventory.map((tool) => `- ${tool}`)].join('\n'),
    );
    inventory.forEach((tool) =>
      expect(system.match(new RegExp(`^- ${tool}$`, 'gmu'))).toHaveLength(1),
    );
    expect(system).not.toContain('Creates a new whiteboard');
    expect(system).not.toContain('elementId');
    expect(system).not.toContain('Parameters:');
    expect(system).not.toContain('- wb_delete');
    expect(system).not.toContain('- wb_clear');
    expect(system).not.toContain('- wb_edit_code');
    expect(system).toContain('# Native whiteboard behavior');
    expect(system).toContain(
      'Before each model request, a fresh whiteboard state is appended as data at the end of the context',
    );
    expect(system).toContain('The host tracks the board version');
    expect(system).toContain('mutations in one reply apply in order on top of each other');
    expect(system).not.toContain('nextMutation');
    expect(system).not.toContain('expectedLastSeq');
    expect(system).not.toContain('read again between successful mutations');
    expect(system).toContain('Panel visibility is a snapshot from the start of this chat request');
    expect(system).toContain('It cannot confirm what the learner sees now');
    expect(system).toContain('even on repeat requests. Never claim the panel changed');
    expect(system).toContain(
      'After `STALE_STATE` the board changed since you last saw it and nothing was written',
    );
    expect(system).toContain(
      'does not mean whiteboard tools are unavailable and must not stop the requested mutation',
    );
    expect(system).toContain('call `wb_open` before the first mutation');
    expect(system).toContain('even when you have not observed the current visibility');
    expect(system).toContain('Do not wait for the user to ask you to open the whiteboard');
    expect(system).toContain('instead of substituting an ASCII/text-only drawing');
    expect(system).toContain(
      'do not claim the requested drawing is complete until the required mutation tool results succeed',
    );
  });

  it('teaches close_session as the terminal alternative to cue_user', () => {
    const prompt = buildDirectorPrompt(makeBody(), agents);

    expect(prompt).toContain('Terminal Tool Policy');
    expect(prompt).toContain('2-4 clear, mutually exclusive choices');
    expect(prompt).toContain('Each option is a short string');
    expect(prompt).not.toContain('end_discussion');
    expect(prompt).toContain('e.g. 可以继续下课 / 继续课程 / 回到课程 / 继续上课');
    expect(prompt).toContain('Use exactly one terminal tool per loop');
    expect(prompt).toContain('`cue_user` and `close_session` are mutually exclusive');
    expect(prompt).toContain('If you call `close_session`, do not call `cue_user` afterward');
    expect(prompt).toContain('close_session.endReason');
  });

  it('requires a visible teacher closing line before close_session', () => {
    const prompt = buildDirectorPrompt(makeBody(), agents);

    expect(prompt).toContain('Before you call `close_session`');
    expect(prompt).toContain('short, visible closing line');
    expect(prompt).toContain('有问题的话你还可以继续问');
    expect(prompt).toContain('Never make `close_session` the first tool');
  });

  it('routes satisfied acknowledgments and back-to-lesson intent to close_session', () => {
    const prompt = buildDirectorPrompt(makeBody(), agents);

    expect(prompt).toContain('low-intent finishers as closure');
    expect(prompt).toContain('我知道了');
    expect(prompt).toContain('明白了');
    expect(prompt).toContain('可以继续下课');
    expect(prompt).toContain('back_to_lesson');
    expect(prompt).toContain('A bare acknowledgment with no new request is closure');
  });

  it('keeps concept and mechanism questions teacher-led before student reactions', () => {
    const prompt = buildDirectorPrompt(makeBody(), agents);

    expect(prompt).toContain('call the teacher first when available');
    expect(prompt).toContain('Use the assistant fallback only under rule 6');
    expect(prompt).toContain('concept/mechanism/process questions');
    expect(prompt).toContain('first substantive answer should come from the teacher by default');
    expect(prompt).toContain('or a teaching assistant when the teacher is unavailable');
    expect(prompt).toContain(
      'Students may react after the teacher/assistant has made the core point',
    );
    expect(prompt).toContain('do not let a student take the first substantive explanation');
  });

  it('lets the Director choose when useful classroom turns are complete', () => {
    const prompt = buildDirectorPrompt(makeBody(), agents);

    expect(prompt).not.toMatch(/at most \d+ classroom agent turns/);
    expect(prompt).toContain('Prefer 1-2 classroom agents');
    expect(prompt).not.toContain('classroom agent turn limit');
    expect(prompt).toContain('finish the turn with exactly one terminal tool');
    expect(prompt).not.toContain('turnKind');
    expect(prompt).not.toContain('wrap_up');
  });
});

describe('Pi history keeps the human turn distinct from agent turns (#511)', () => {
  const challenge =
    'Wait — the gate is a 3D structure. Can we really call a 3D object axisymmetric? Symmetry is usually for 2D shapes.';

  function uiMessage(id: string, role: 'user' | 'assistant', text: string) {
    return { id, role, parts: [{ type: 'text' as const, text }] };
  }

  function historyText(message: ReturnType<typeof toHistoryMessages>[number]): string {
    if (message.role === 'user') {
      return typeof message.content === 'string' ? message.content : '';
    }
    if (message.role === 'assistant') {
      return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    }
    return '';
  }

  const issueMessages = [
    uiMessage(
      'a-1',
      'assistant',
      'Today we study axial symmetry. The Tiananmen gate is a great example.',
    ),
    uiMessage('a-2', 'assistant', 'Yes, the gate looks symmetric from the front!'),
    uiMessage('u-1', 'user', challenge),
  ];

  it('passes the challenge to the Director as a user turn after the agent turns', () => {
    const history = toHistoryMessages(issueMessages, null);

    expect(history.map((message) => message.role)).toEqual(['assistant', 'assistant', 'user']);
    expect(history.map(historyText)).toEqual([
      'Today we study axial symmetry. The Tiananmen gate is a great example.',
      'Yes, the gate looks symmetric from the front!',
      challenge,
    ]);
    expect(buildUserPrompt(makeBody({ messages: issueMessages }))).toContain(
      `Latest user message: ${challenge}`,
    );
  });

  it('keeps the latest human question when an agent spoke after it', () => {
    const messages = [
      ...issueMessages,
      uiMessage('a-3', 'assistant', 'Good question, let us look at the gate again.'),
    ];
    const history = toHistoryMessages(messages, null);

    expect(history.map((message) => message.role)).toEqual([
      'assistant',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(historyText(history[2])).toBe(challenge);
    expect(buildUserPrompt(makeBody({ messages }))).toContain(`Latest user message: ${challenge}`);
  });
});

it('only claims hidden board tools are available when a board service exists', () => {
  const without = buildDirectorPrompt(makeBody(), agents, false);
  expect(without).toContain('request-start scene/panel context');
  expect(without).not.toContain('A hidden panel');
  expect(buildDirectorPrompt(makeBody(), agents, true)).toContain(
    'A hidden panel does not mean drawing tools are unavailable.',
  );
});

describe('classroom fetch_url prompt sections (#1925)', () => {
  it('tells the Director about Child web reading only when fetch_url is available', () => {
    const withFetch = buildDirectorPrompt(makeBody(), agents, false, {
      searchConfigured: true,
    });
    expect(withFetch).toContain('Child web_search: configured and available.');
    expect(withFetch).toContain('Child fetch_url: available.');

    const withoutFetch = buildDirectorPrompt(makeBody(), agents, false);
    expect(withoutFetch).not.toContain('Child web capabilities');
    expect(withoutFetch).not.toContain('fetch_url');
  });

  it('adds the Child reading section only with fetch_url in the inventory', () => {
    const withFetch = buildNativeChildPrompt(
      makeBody(),
      agents[0],
      [],
      ['web_search', 'fetch_url'],
    );
    const searchOnly = buildNativeChildPrompt(makeBody(), agents[0], [], ['web_search']);

    expect(withFetch).toContain('# Reading web evidence');
    expect(withFetch).toContain('Base your answer on the returned preview');
    expect(withFetch).not.toContain('nextOffset');
    expect(searchOnly).not.toContain('# Reading web evidence');
    expect(searchOnly).not.toContain('fetch_url');
  });
});
