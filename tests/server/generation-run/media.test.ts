/**
 * The media lane's pure parts: which media an outline asks for and in what
 * order, how a failure is remembered (the code and message the browser's
 * route answers with), the states a snapshot reports, the retry command, and
 * how the lane answers media work left from before AI image and video
 * generation were removed.
 */
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  storeGeneratedAsset: vi.fn(),
}));

vi.mock('@/lib/server/store-generated-asset', () => ({
  storeGeneratedAsset: mocks.storeGeneratedAsset,
}));
import type { MediaProviderFetch } from '@/lib/media/types';
import { callMediaProvider } from '@/lib/server/media-provider-fetch';
import { StepRefusal } from '@/lib/server/generation/steps/context';
import { parseRetry } from '@/lib/server/generation/run/input';
import { mediaFailure, runMediaLane, runMediaStates } from '@/lib/server/generation/run/media';
import { mediaItemsOf } from '@/lib/server/generation/run/plan';
import type { SceneOutline } from '@/lib/types/generation';

describe('the media lane', () => {
  it('takes the media in outline order, each placeholder once', () => {
    const outlines = [
      {
        id: 'o1',
        mediaGenerations: [
          { type: 'video', prompt: 'v', elementId: 'gen_vid_1' },
          { type: 'image', prompt: 'i', elementId: 'gen_img_1' },
        ],
      },
      { id: 'o2' },
      { id: 'o3', mediaGenerations: [{ type: 'image', prompt: 'again', elementId: 'gen_img_1' }] },
      { id: 'o4', mediaGenerations: [{ type: 'image', prompt: 'j', elementId: 'gen_img_2' }] },
    ] as SceneOutline[];
    expect(mediaItemsOf(outlines).map((item) => [item.request.elementId, item.sceneIndex])).toEqual(
      [
        ['gen_vid_1', 0],
        ['gen_img_1', 0],
        ['gen_img_2', 3],
      ],
    );
  });

  it("remembers a failure by the route's code and fixed message, not the provider's text", () => {
    expect(mediaFailure(new Error('HTTP 500 {"secret":"detail"}'), 'image')).toEqual({
      message: 'Image generation failed',
    });
    expect(mediaFailure(new Error('OutputImageSensitiveContentDetected'), 'image')).toEqual({
      message: 'The image provider rejected this prompt under its content safety policy',
      errorCode: 'CONTENT_SENSITIVE',
    });
    expect(mediaFailure(new StepRefusal('missing-api-key', 'No API key'), 'video')).toEqual({
      message: 'No API key',
      errorCode: 'MISSING_API_KEY',
    });
    expect(
      mediaFailure(new StepRefusal('task-connection-changed', 'Slot changed'), 'video'),
    ).toEqual({ message: 'Slot changed', errorCode: 'TASK_CONNECTION_CHANGED' });
    // Only this media item fails; the message lists the supported values.
    expect(
      mediaFailure(new StepRefusal('invalid-options', 'Unsupported video options: …'), 'video'),
    ).toEqual({ message: 'Unsupported video options: …', errorCode: 'INVALID_REQUEST' });
    expect(
      mediaFailure(new StepRefusal('missing-model', 'No image model'), 'image').errorCode,
    ).toBe('MODEL_CONFIG_INVALID');
    const timeout = Object.assign(new Error('media:gen_vid_1 did not finish within 300 s'), {
      name: 'StepTimeoutError',
    });
    expect(mediaFailure(timeout, 'video')).toEqual({ message: timeout.message });
  });

  it('says by the status of the provider why an item failed', async () => {
    const answered = (status: number, body = '{"error":"sk-secret"}') =>
      callMediaProvider(
        {
          fetchImpl: (async () => new Response(body, { status })) as MediaProviderFetch,
        },
        async ({ fetchImpl }) => {
          const response = await fetchImpl('https://images.example.test/v1');
          throw new Error(`Image API ${response.status}: ${await response.text()}`);
        },
      ).catch((error: unknown) => mediaFailure(error, 'image'));
    const message = 'Image generation failed';
    expect(await answered(401)).toEqual({ message, errorCode: 'PROVIDER_AUTH_FAILED' });
    expect(await answered(404)).toEqual({ message, errorCode: 'PROVIDER_NOT_FOUND' });
    expect(await answered(429)).toEqual({ message, errorCode: 'RATE_LIMITED' });
    expect(await answered(429, '{"error":{"code":"insufficient_quota"}}')).toEqual({
      message,
      errorCode: 'PROVIDER_QUOTA_EXHAUSTED',
    });
    expect(await answered(500)).toEqual({ message, errorCode: 'UPSTREAM_ERROR' });
    // The provider answered; what went wrong after that is not its refusal.
    expect(await answered(200)).toEqual({ message });
  });

  it('tells a provider that gave no answer from a call that was cancelled', async () => {
    const failing = (error: Error) =>
      callMediaProvider(
        { fetchImpl: (() => Promise.reject(error)) as MediaProviderFetch },
        ({ fetchImpl }) => fetchImpl('https://images.example.test/v1'),
      ).catch((thrown: unknown) => thrown);
    expect(mediaFailure(await failing(new TypeError('fetch failed')), 'video')).toEqual({
      message: 'Video generation failed',
      errorCode: 'PROVIDER_UNREACHABLE',
    });
    const aborted = new DOMException('Aborted', 'AbortError');
    expect(await failing(aborted)).toBe(aborted);
  });

  it('reports the states a client renders, with the Retry rule of the browser', () => {
    expect(
      runMediaStates(
        new Map([
          ['a', { mediaType: 'image', status: 'queued' }],
          ['b', { mediaType: 'video', status: 'submitted', task: {} as never }],
          ['c', { mediaType: 'image', status: 'stored', assetId: 'ast_c' }],
          ['g', { mediaType: 'image', status: 'generating' }],
          ['s', { mediaType: 'video', status: 'skipped' }],
          ['d', { mediaType: 'video', status: 'done', assetId: 'ast_d', posterAssetId: 'ast_p' }],
          [
            'e',
            { mediaType: 'image', status: 'failed', message: 'x', errorCode: 'CONTENT_SENSITIVE' },
          ],
          ['f', { mediaType: 'image', status: 'failed', message: 'y' }],
        ]),
      ),
    ).toEqual({
      a: { mediaType: 'image', status: 'pending' },
      b: { mediaType: 'video', status: 'generating' },
      // Stored bytes are done once the course names them.
      c: { mediaType: 'image', status: 'generating' },
      g: { mediaType: 'image', status: 'generating' },
      s: { mediaType: 'video', status: 'disabled' },
      d: { mediaType: 'video', status: 'done', assetId: 'ast_d', posterAssetId: 'ast_p' },
      e: {
        mediaType: 'image',
        status: 'failed',
        message: 'x',
        errorCode: 'CONTENT_SENSITIVE',
        retryable: false,
      },
      f: { mediaType: 'image', status: 'failed', message: 'y', retryable: true },
    });
  });

  it('parses a retry, and refuses one of a media element', () => {
    expect(parseRetry({ commandId: 'c1' })).toEqual({ ok: true, value: { commandId: 'c1' } });
    expect(parseRetry({ commandId: 'c1', media: { elementId: 'gen_img_1' } })).toMatchObject({
      ok: false,
      message: 'Image and video generation were removed; media cannot be retried',
    });
    expect(parseRetry({ media: { elementId: 'gen_img_1' } })).toMatchObject({ ok: false });
  });
});

describe('media work left from before the removal', () => {
  function laneContext(checkpoints: Record<string, unknown>) {
    const steps = new Map<string, unknown>(
      Object.entries(checkpoints).map(([id, output]) => [`media:${id}`, output]),
    );
    const commits: unknown[] = [];
    return {
      steps,
      commits,
      ctx: {
        runId: 'run-x',
        signal: new AbortController().signal,
        stopping: () => false,
        items: Object.keys(checkpoints).map((elementId) => ({
          request: {
            type: elementId.startsWith('gen_vid') ? 'video' : 'image',
            prompt: 'p',
            elementId,
          },
          sceneIndex: 0,
        })),
        steps,
        commit: async (change: { steps?: Array<{ id: string; output: unknown }> }) => {
          commits.push(change);
          for (const step of change.steps ?? []) steps.set(step.id, step.output);
        },
      },
    };
  }

  it('answers each queued, generating or submitted item as skipped in one commit', async () => {
    const { ctx, steps, commits } = laneContext({
      gen_img_1: { mediaType: 'image', status: 'queued' },
      gen_vid_1: { mediaType: 'video', status: 'submitted', task: {} },
      gen_img_2: { mediaType: 'image', status: 'generating' },
      gen_img_3: { mediaType: 'image', status: 'done', assetId: 'ast_3' },
    });
    await runMediaLane(ctx as never);
    expect(commits).toHaveLength(1);
    expect(Object.fromEntries(steps)).toEqual({
      'media:gen_img_1': { mediaType: 'image', status: 'skipped' },
      'media:gen_vid_1': { mediaType: 'video', status: 'skipped' },
      'media:gen_img_2': { mediaType: 'image', status: 'skipped' },
      'media:gen_img_3': { mediaType: 'image', status: 'done', assetId: 'ast_3' },
    });
    expect(
      (commits[0] as { events: Array<{ data: { status: string } }> }).events.map(
        (event) => event.data.status,
      ),
    ).toEqual(['disabled', 'disabled', 'disabled']);
    expect(mocks.storeGeneratedAsset).not.toHaveBeenCalled();
  });

  it('commits nothing when nothing is left to answer', async () => {
    const { ctx, commits } = laneContext({
      gen_img_1: { mediaType: 'image', status: 'failed', message: 'x' },
    });
    await runMediaLane(ctx as never);
    expect(commits).toEqual([]);
  });
});
