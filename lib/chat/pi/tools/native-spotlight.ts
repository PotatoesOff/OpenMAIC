import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type, type Static } from 'typebox';
import { nanoid } from 'nanoid';
import type { AgentConfig } from '@/lib/orchestration/registry/types';
import type { SendEvent } from '../types';

const NativeSpotlightParams = Type.Object({
  elementId: Type.String({ minLength: 1 }),
  dimOpacity: Type.Optional(Type.Number()),
});
const NativeLaserParams = Type.Object({
  elementId: Type.String({ minLength: 1 }),
  color: Type.Optional(Type.String()),
});
const NativePlayVideoParams = Type.Object({
  elementId: Type.String({ minLength: 1 }),
});

type NativeSpotlightParams = Static<typeof NativeSpotlightParams>;

/** The slide actions a Native child dispatches to the browser, as Legacy children did. */
export type NativeSlideActionName = 'spotlight' | 'laser' | 'play_video';

export interface NativeSpotlightDetails {
  actionId: string;
  actionName: NativeSlideActionName;
  params: Record<string, unknown>;
  dispatchedAction: true;
}

function abortError(signal: AbortSignal): DOMException {
  return new DOMException(
    typeof signal.reason === 'string' ? signal.reason : 'Operation aborted',
    'AbortError',
  );
}

async function dispatchWithAbort(
  dispatch: () => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!signal) {
    await dispatch();
    return;
  }
  if (signal.aborted) throw abortError(signal);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => settle(() => reject(abortError(signal)));
    signal.addEventListener('abort', onAbort, { once: true });

    let operation: Promise<void>;
    try {
      operation = Promise.resolve(dispatch());
    } catch (error) {
      settle(() => reject(error));
      return;
    }
    void operation.then(
      () => settle(resolve),
      (error) => settle(() => reject(error)),
    );
  });
}

interface SlideActionSpec {
  name: NativeSlideActionName;
  label: string;
  description: string;
  parameters:
    | typeof NativeSpotlightParams
    | typeof NativeLaserParams
    | typeof NativePlayVideoParams;
  accepted: string;
  /** The params sent to the browser: only the fields the action defines. */
  params: (args: Record<string, unknown>) => Record<string, unknown>;
}

const SLIDE_ACTIONS: Record<NativeSlideActionName, SlideActionSpec> = {
  spotlight: {
    name: 'spotlight',
    label: 'Spotlight slide element',
    description:
      'Focus attention on one exact elementId from the attached request-start current-scene evidence.',
    parameters: NativeSpotlightParams,
    accepted: 'Spotlight was accepted for best-effort dispatch.',
    params: (args) => ({
      elementId: args.elementId,
      ...(args.dimOpacity === undefined ? {} : { dimOpacity: args.dimOpacity }),
    }),
  },
  laser: {
    name: 'laser',
    label: 'Point at slide element',
    description:
      'Point at one exact elementId from the attached request-start current-scene evidence with a laser pointer, without dimming the rest of the slide.',
    parameters: NativeLaserParams,
    accepted: 'The laser pointer was accepted for best-effort dispatch.',
    params: (args) => ({
      elementId: args.elementId,
      ...(args.color === undefined ? {} : { color: args.color }),
    }),
  },
  play_video: {
    name: 'play_video',
    label: 'Play slide video',
    description:
      'Start one video element of the current slide, by its exact elementId from the attached request-start current-scene evidence. Introduce the video in speech first.',
    parameters: NativePlayVideoParams,
    accepted: 'Video playback was accepted for best-effort dispatch.',
    params: (args) => ({ elementId: args.elementId }),
  },
};

function buildSlideActionTool(
  spec: SlideActionSpec,
  opts: {
    agent: AgentConfig;
    messageId: string;
    send: SendEvent;
    authorizedElementIds: ReadonlySet<string>;
  },
): AgentTool<SlideActionSpec['parameters'], NativeSpotlightDetails> {
  const assertAuthorizedTarget = (elementId: string) => {
    if (!opts.authorizedElementIds.has(elementId)) {
      throw new Error(
        `${spec.name} target ${JSON.stringify(elementId)} is not authorized by request-start current-Scene evidence.`,
      );
    }
  };

  return {
    name: spec.name,
    label: spec.label,
    description: spec.description,
    parameters: spec.parameters,
    executionMode: 'sequential',
    prepareArguments: (args) => {
      if (
        args &&
        typeof args === 'object' &&
        !Array.isArray(args) &&
        typeof (args as { elementId?: unknown }).elementId === 'string' &&
        (args as { elementId: string }).elementId.length > 0
      ) {
        assertAuthorizedTarget((args as { elementId: string }).elementId);
      }
      return args as Static<SlideActionSpec['parameters']>;
    },
    execute: async (_toolCallId, params, signal) => {
      // Recheck at the effect boundary; prompt text and preflight are not authority.
      assertAuthorizedTarget(params.elementId);
      const actionId = nanoid();
      const sent = spec.params(params as Record<string, unknown>);
      await dispatchWithAbort(
        () =>
          opts.send({
            type: 'action',
            data: {
              actionId,
              actionName: spec.name,
              params: sent,
              agentId: opts.agent.id,
              messageId: opts.messageId,
            },
          }),
        signal,
      );
      return {
        content: [{ type: 'text', text: spec.accepted }],
        details: {
          actionId,
          actionName: spec.name,
          params: sent,
          dispatchedAction: true,
        },
      };
    },
  };
}

export function buildNativeSpotlightTool(opts: {
  agent: AgentConfig;
  messageId: string;
  send: SendEvent;
  authorizedElementIds: ReadonlySet<string>;
}): AgentTool<SlideActionSpec['parameters'], NativeSpotlightDetails> {
  return buildSlideActionTool(SLIDE_ACTIONS.spotlight, opts);
}

/**
 * The slide actions of a Native child: spotlight and laser on any element the
 * request-start current-Scene evidence authorizes, and play_video on the
 * authorized elements that are videos. Each one only when the agent's role
 * allows it. Empty when nothing on the slide is authorized.
 */
export function buildNativeSlideActionTools(opts: {
  agent: AgentConfig;
  messageId: string;
  send: SendEvent;
  authorizedElementIds: ReadonlySet<string>;
  /** The authorized elements that are videos on the current slide. */
  videoElementIds: ReadonlySet<string>;
}): AgentTool[] {
  if (opts.authorizedElementIds.size === 0) return [];
  const allowed = new Set(opts.agent.allowedActions);
  const tools: AgentTool[] = [];
  for (const name of ['spotlight', 'laser'] as const) {
    if (allowed.has(name)) tools.push(buildSlideActionTool(SLIDE_ACTIONS[name], opts) as AgentTool);
  }
  const videos = new Set(
    [...opts.videoElementIds].filter((id) => opts.authorizedElementIds.has(id)),
  );
  if (allowed.has('play_video') && videos.size > 0) {
    tools.push(
      buildSlideActionTool(SLIDE_ACTIONS.play_video, {
        ...opts,
        authorizedElementIds: videos,
      }) as AgentTool,
    );
  }
  return tools;
}
