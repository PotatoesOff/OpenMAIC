/**
 * The media lane of a run. AI image and video generation were removed, so the
 * lane no longer generates anything: the images and videos an older outline
 * asks for are answered as skipped (their elements render as disabled), and
 * bytes an older run already stored are still placed into the course, as
 * before:
 *
 * - the course's slots that hold the item's placeholder are rewritten to the
 *   stored asset id (a video's `src` and `mediaRef` together, its poster into
 *   an empty poster slot). An item whose scene is not in the course yet is
 *   held and written with that scene.
 *
 * Every item is checkpointed (`media:<elementId>`, see
 * {@link GenerationRunMediaCheckpoint}).
 */
import { ModelAuthorizationError } from '@/lib/server/model-config/model-authorization';
import { isAbortError } from '@openmaic/generation';
import { toAssetId } from '@openmaic/storage';

import {
  rewriteSceneMediaReference,
  rewriteStageMediaReference,
} from '@/lib/media/generated-media-references';
import { assetPrincipalForOwner } from '@/lib/persistence/owner-assets';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { classifyHostFailure } from '@/lib/server/generation-run-hooks/runtime';
import { StepRefusal } from '@/lib/server/generation/steps/context';
import type { Scene, Stage } from '@/lib/types/stage';

import {
  hostErrorCode,
  type ErrorCode,
  type HostErrorCode,
} from '@/runtime/contract/schema/error-codes';

import { runFailureCode } from './failure-code';
import { isRetryableRunMedia, mediaStepId, type RunMediaItem } from './plan';
import type { RunStepServices } from './services';
import { isGenerationRunLeaseLostError, type RunLease, type StepCommit } from './store';
import type {
  GenerationRunMediaCheckpoint,
  GenerationRunMediaState,
  GenerationRunOutline,
  NewGenerationRunEvent,
} from './types';

/** The statuses that still need the lane (stored bytes wait for their scene instead). */
export function isMediaWork(checkpoint: GenerationRunMediaCheckpoint | undefined): boolean {
  return (
    checkpoint?.status === 'queued' ||
    checkpoint?.status === 'generating' ||
    checkpoint?.status === 'submitted'
  );
}

/** The event a checkpoint reports, as the browser's media task states read. */
export function mediaEvent(
  elementId: string,
  checkpoint: GenerationRunMediaCheckpoint,
): NewGenerationRunEvent {
  return { type: 'media', data: { elementId, ...mediaState(checkpoint) } };
}

function mediaState(checkpoint: GenerationRunMediaCheckpoint): GenerationRunMediaState {
  const { mediaType } = checkpoint;
  switch (checkpoint.status) {
    case 'queued':
      return { mediaType, status: 'pending' };
    case 'generating':
    case 'submitted':
    // Stored bytes are done once the course names them.
    case 'stored':
      return { mediaType, status: 'generating' };
    case 'skipped':
      return { mediaType, status: 'disabled' };
    case 'done':
      return {
        mediaType,
        status: 'done',
        assetId: checkpoint.assetId,
        ...(checkpoint.posterAssetId ? { posterAssetId: checkpoint.posterAssetId } : {}),
      };
    case 'failed':
      return {
        mediaType,
        status: 'failed',
        message: checkpoint.message,
        ...(checkpoint.errorCode ? { errorCode: checkpoint.errorCode } : {}),
        retryable: isRetryableRunMedia(checkpoint),
      };
  }
}

/** The media states a run snapshot shows, by element id, for the media the run has reached. */
export function runMediaStates(
  checkpoints: ReadonlyMap<string, GenerationRunMediaCheckpoint>,
): Record<string, GenerationRunMediaState> {
  return Object.fromEntries(
    [...checkpoints.entries()].map(([elementId, checkpoint]) => [
      elementId,
      mediaState(checkpoint),
    ]),
  );
}

/**
 * What a failed item is remembered by: its code, which the element says why
 * by, and a fixed message (a provider's own error text is only logged).
 * A failure the host classified as its own keeps the host's code and message
 * (and its Retry).
 */
export function mediaFailure(
  error: unknown,
  mediaType: 'image' | 'video',
): { message: string; errorCode?: ErrorCode | HostErrorCode } {
  if (error instanceof ModelAuthorizationError)
    return { message: error.message, errorCode: error.code };
  const label = mediaType === 'image' ? 'Image' : 'Video';
  const host = classifyHostFailure(error);
  if (host) {
    return {
      message:
        error instanceof Error && error.message ? error.message : `${label} generation failed`,
      errorCode: hostErrorCode(host.errorCode),
    };
  }
  if (error instanceof StepRefusal) {
    const codes: Record<string, ErrorCode> = {
      'missing-api-key': 'MISSING_API_KEY',
      'missing-model': 'MODEL_CONFIG_INVALID',
      'task-connection-changed': 'TASK_CONNECTION_CHANGED',
      'invalid-options': 'INVALID_REQUEST',
    };
    return {
      message: error.message,
      ...(codes[error.reason] ? { errorCode: codes[error.reason] } : {}),
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.name === 'StepTimeoutError') return { message };
  if (message.includes('SensitiveContent') || message.includes('sensitive information')) {
    return {
      message: `The ${mediaType} provider rejected this prompt under its content safety policy`,
      errorCode: 'CONTENT_SENSITIVE',
    };
  }
  const { errorCode } = runFailureCode(error);
  return {
    message: `${label} generation failed`,
    ...(errorCode !== 'INTERNAL_ERROR' ? { errorCode } : {}),
  };
}

/** Whether the owner's asset pool still holds an allocation (a pending one expires). */
export async function ownerAssetExists(ownerId: string, assetId: string): Promise<boolean> {
  const { assetStore } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
  try {
    return (
      (await assetStore.identify(assetPrincipalForOwner(ownerId), toAssetId(assetId))) !== null
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AssetNotFoundError') return false;
    throw error;
  }
}

/** Rewrite a scene's slots that hold `elementId`'s placeholder; whether any did. */
export function placeInScene(
  scene: Scene,
  elementId: string,
  stored: { assetId: string; posterAssetId?: string },
): boolean {
  return rewriteSceneMediaReference(scene, rewriteOf(elementId, stored));
}

/** {@link placeInScene} for the whiteboard of the course itself. */
export function placeOnWhiteboard(
  stage: Stage,
  elementId: string,
  stored: { assetId: string; posterAssetId?: string },
): boolean {
  return rewriteStageMediaReference(stage, rewriteOf(elementId, stored));
}

const rewriteOf = (
  elementId: string,
  { assetId, posterAssetId }: { assetId: string; posterAssetId?: string },
) => ({ placeholderRef: elementId, assetId, ...(posterAssetId ? { posterAssetId } : {}) });

/** What the lane needs from the engine executing its run. */
export interface MediaLaneContext {
  runId: string;
  lease: RunLease;
  /** Aborted when the run loses its lease or its course, or the lane must stop now. */
  signal: AbortSignal;
  services: RunStepServices;
  /** The owner the run works for now, followed through claims before each item. */
  owner(): string;
  refreshOwner(): Promise<void>;
  stageId: string;
  outline: GenerationRunOutline;
  items: readonly RunMediaItem[];
  /** The run's checkpoints, shared with the engine (media entries included). */
  steps: Map<string, unknown>;
  /** The engine's commit (it keeps `steps` current). */
  commit(change: StepCommit): Promise<void>;
  /**
   * Write stored bytes into the course's scenes that hold the placeholder,
   * with `checkpoint` (the item done) and `events` in the same transaction;
   * false, with nothing written, when no scene in the course holds it yet.
   */
  place(
    elementId: string,
    checkpoint: Extract<GenerationRunMediaCheckpoint, { status: 'done' }>,
    events: NewGenerationRunEvent[],
  ): Promise<boolean>;
  /** Asked before an item is generated: does the course still wait for it? */
  wanted(elementId: string): Promise<boolean>;
  /** Asked between items: stop after the item in hand (the run is pausing). */
  stopping(): boolean;
  /** Told the item the lane works on now. */
  onItemStarted?(item: RunMediaItem): void;
}

/** A failure that ends the lane rather than one item: the run lost its lease or its course. */
export function endsLane(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    isAbortError(error) ||
    isGenerationRunLeaseLostError(error) ||
    (error instanceof Error && error.name === 'RunCourseDeletedError')
  );
}

/**
 * Answer the run's media work left from before AI image and video generation
 * were removed (an item queued, generating or waiting on a provider task):
 * each is recorded as skipped, so its element renders as disabled. Stored
 * bytes are not work and are placed by the engine as before.
 */
export async function runMediaLane(ctx: MediaLaneContext): Promise<void> {
  if (ctx.signal.aborted || ctx.stopping()) return;
  const open = ctx.items.filter((item) =>
    isMediaWork(
      ctx.steps.get(mediaStepId(item.request.elementId)) as
        | GenerationRunMediaCheckpoint
        | undefined,
    ),
  );
  if (open.length === 0) return;
  const skipped = open.map(({ request }) => ({
    elementId: request.elementId,
    checkpoint: { mediaType: request.type, status: 'skipped' } as GenerationRunMediaCheckpoint,
  }));
  await ctx.commit({
    steps: skipped.map(({ elementId, checkpoint }) => ({
      id: mediaStepId(elementId),
      output: checkpoint,
    })),
    events: skipped.map(({ elementId, checkpoint }) => mediaEvent(elementId, checkpoint)),
  });
}

/**
 * Placements of stored bytes that may fail in a row before the item fails:
 * past it the fault is not passing, and a completed run would otherwise be
 * claimed for the placement on every scan.
 */
export const MAX_PLACEMENT_ATTEMPTS = 3;

/** The code of an item whose bytes could not be placed in the course (retryable). */
export const MEDIA_PLACEMENT_FAILED = 'MEDIA_PLACEMENT_FAILED';

type StoredCheckpoint = Extract<GenerationRunMediaCheckpoint, { status: 'stored' }>;

/** The done checkpoint of stored bytes. */
export function doneOf(
  stored: StoredCheckpoint,
): Extract<GenerationRunMediaCheckpoint, { status: 'done' }> {
  return {
    mediaType: stored.mediaType,
    status: 'done',
    assetId: stored.assetId,
    ...(stored.posterAssetId ? { posterAssetId: stored.posterAssetId } : {}),
  };
}

/** Write stored bytes into the scenes that hold their placeholder, if any is in the course. */
export async function placeStored(
  ctx: Pick<MediaLaneContext, 'place'>,
  elementId: string,
  stored: StoredCheckpoint,
): Promise<boolean> {
  const done = doneOf(stored);
  return ctx.place(elementId, done, [mediaEvent(elementId, done)]);
}
