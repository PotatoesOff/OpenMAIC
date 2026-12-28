'use client';

/**
 * The media-only runs of a course no generation run produced (generated in the
 * browser by an older version, or copied with failed media).
 *
 * AI image and video generation were removed, so no new such run starts:
 * the classroom still shows what the runs an earlier version started report,
 * and places what they stored. The course stays editable throughout.
 */
import { useEffect, useState } from 'react';

import { useMayGenerateForStage } from '@/lib/classroom/generation-permission';
import { createLogger } from '@/lib/logger';
import { hasUnsavedSceneEdit, useStageStore } from '@/lib/store/stage';
import type { Scene } from '@/lib/types/stage';
import { fetchScenesByIds, fetchStageManifest } from '@/lib/workbench/stage-freshness';

import { listCourseMediaRuns } from './api';
import { runIsMoving } from './follower';
import { runIdOfCourse } from './run-id';
import { RunCourseSceneSync } from './run-course';
import type { RunView } from './types';
import { followRun } from './use-generation-run';
import { mirrorRunMedia } from './use-run-course';

const log = createLogger('CourseMediaRuns');

const LIST_RETRY_MS = 1_000;
const MAX_LIST_RETRY_MS = 30_000;

/**
 * The course's media as its runs report it. A later run holds an element only
 * once the earlier one was over with it, so the last one decides.
 */
export function mediaOfRuns(views: Iterable<RunView | null>): RunView['media'] {
  const media: RunView['media'] = {};
  for (const view of views) {
    for (const [elementId, state] of Object.entries(view?.media ?? {})) {
      media[elementId] =
        // Final for its run, but an undo brings the element back, and then a
        // new run may generate it.
        state.errorCode === 'MEDIA_ELEMENT_REMOVED' ? { ...state, retryable: true } : state;
    }
  }
  return media;
}

function takeServerScenes(stageId: string, fetched: readonly Scene[]): void {
  const state = useStageStore.getState();
  if (state.stage?.id !== stageId) return;
  const byId = new Map(
    fetched
      // An edit on screen stays; saving it writes the placed asset (`recordMediaAllocation`).
      .filter((scene) => !hasUnsavedSceneEdit(stageId, scene.id))
      .map((scene) => [scene.id, scene]),
  );
  // Only scenes the classroom still has: one the author just deleted must not come back.
  useStageStore.setState({ scenes: state.scenes.map((scene) => byId.get(scene.id) ?? scene) });
}

export function useCourseMediaRuns(input: { classroomId: string; ready: boolean }): void {
  const stageId = input.classroomId;
  const mayGenerate = useMayGenerateForStage(stageId);
  const loadedId = useStageStore((s) => s.stage?.id ?? null);
  // The run that produces a course retries its media itself (`useRunCourse`).
  const produced = useStageStore(
    (s) => runIdOfCourse(s.outlineProducer, s.outlineProducerRef) !== null,
  );
  const enabled = input.ready && loadedId === stageId && mayGenerate && !produced;
  const [followed, setFollowed] = useState<{
    media: RunView['media'];
    placed: Record<string, string>;
    sync: RunCourseSceneSync;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let listTimer: ReturnType<typeof setTimeout> | null = null;
    const placed: Record<string, string> = {};
    const views = new Map<string, RunView | null>();
    const followers = new Map<string, ReturnType<typeof followRun>>();
    const sync = new RunCourseSceneSync(stageId, {
      fetchManifest: fetchStageManifest,
      fetchScenes: fetchScenesByIds,
      knownSceneIds: () => useStageStore.getState().scenes.map((scene) => scene.id),
      apply: (scenes) => takeServerScenes(stageId, scenes),
      onWarn: (message, error) => log.warn(`${message}:`, error),
    });

    const follow = (runId: string) => {
      const follower = followers.get(runId);
      if (follower) {
        void follower.wake();
        return;
      }
      if (!views.has(runId)) views.set(runId, null);
      followers.set(
        runId,
        followRun(runId, { notified: true }, ({ view }) => {
          if (closed || !view) return;
          views.set(runId, view);
          setFollowed({ media: mediaOfRuns(views.values()), placed, sync });
          // Nothing left to report: a later Retry of its media is a new run.
          if (
            !runIsMoving(view) &&
            Object.values(view.media).every((state) => state.status === 'done')
          ) {
            followers.get(runId)?.close();
            followers.delete(runId);
          }
        }),
      );
    };

    const list = async (failures: number): Promise<void> => {
      try {
        const runs = await listCourseMediaRuns(stageId);
        if (closed) return;
        // Oldest first, before a run this page started meanwhile.
        const started = [...views];
        views.clear();
        for (const run of runs) views.set(run.id, null);
        for (const [runId, view] of started) views.set(runId, view);
        for (const run of runs) if (!followers.has(run.id)) follow(run.id);
      } catch (error) {
        if (closed) return;
        log.warn('Reading the media runs of this course failed:', error);
        listTimer = setTimeout(
          () => void list(failures + 1),
          Math.min(LIST_RETRY_MS * 2 ** failures, MAX_LIST_RETRY_MS),
        );
      }
    };
    void list(0);

    return () => {
      closed = true;
      if (listTimer) clearTimeout(listTimer);
      for (const follower of followers.values()) follower.close();
      sync.close();
      setFollowed(null);
    };
  }, [enabled, stageId]);

  useEffect(() => {
    if (!followed) return;
    mirrorRunMedia(
      stageId,
      followed.media,
      { image: false, video: false },
      followed.placed,
      followed.sync,
    );
  }, [followed, stageId]);
}
