'use client';

/**
 * The generation preview: a view of the server-side run that generates the
 * course (RFC #1754 §E). The page renders the run's events (steps, the
 * outline as it streams, the outline review, the agent cards) and sends the
 * run its commands (confirm the outline, retry a failed step); the run itself
 * goes on whether or not this page is open. Once the course's first scene is
 * ready, the classroom takes over.
 */
import { useEffect, useMemo, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion, AnimatePresence } from 'motion/react';
import { AlertCircle, ArrowLeft, Bot, Check, Circle, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Shimmer } from '@/components/ai-elements/shimmer';
import { OutlinesEditor } from '@/components/generation/outlines-editor';
import { TechnicalDetails } from '@/components/technical-details';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/lib/store/settings';
import { useI18n } from '@/lib/hooks/use-i18n';
import { useModelCapabilities } from '@/lib/model-settings/use-model-settings';
import type { SceneOutline } from '@/lib/types/generation';
import { AgentRevealModal } from '@/components/agent/agent-reveal-modal';
import { createLogger } from '@/lib/logger';
import { errorText } from '@/lib/i18n/error-text';
import { RunApiError, runErrorText } from '@/lib/generation-run-client/api';
import { toast } from 'sonner';
import {
  isNarrationFailureStep,
  runFailureText,
  translateFailureText,
} from '@/lib/generation-run-client/failure-message';
import { confirmOutline, holdOutline, retryPausedRun } from '@/lib/generation-run-client/commands';
import { nextPreviewPhase, type PreviewPhase } from '@/lib/generation-run-client/outline-review';
import { previewStepIds, previewStepIndex } from '@/lib/generation-run-client/preview-steps';
import { visibleOutlines } from '@/lib/generation-run-client/reducer';
import { useGenerationRun } from '@/lib/generation-run-client/use-generation-run';
import { ALL_STEPS } from './types';
import { StepVisualizer } from '@/components/generation/step-visualizers';

const log = createLogger('GenerationPreview');

/** Where the run is: one thin segment per step, done in green, current in blue. */
function StepBar({ steps, current }: { steps: { id: string }[]; current: number }) {
  return (
    <div
      className="flex gap-1"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={steps.length}
      aria-valuenow={current + 1}
    >
      {steps.map((step, idx) => (
        <div
          key={step.id}
          className={cn(
            'h-1 flex-1 rounded-full',
            idx < current ? 'bg-n-green' : idx === current ? 'bg-n-blue' : 'bg-n-line',
          )}
        />
      ))}
    </div>
  );
}

/** The learner opened the outline review of this run (kept across a reload of the page). */
function reviewIntentKey(runId: string): string {
  return `generationRunReviewIntent:${runId}`;
}

function readReviewIntent(runId: string): boolean {
  try {
    return sessionStorage.getItem(reviewIntentKey(runId)) === '1';
  } catch {
    return false;
  }
}

function writeReviewIntent(runId: string, intent: boolean): void {
  try {
    if (intent) sessionStorage.setItem(reviewIntentKey(runId), '1');
    else sessionStorage.removeItem(reviewIntentKey(runId));
  } catch {
    /* sessionStorage unavailable: the intent lasts for this page only */
  }
}

/** A failure on the page: its sentence, and what is under its technical details. */
interface ShownFailure {
  text: string;
  code?: string;
  message?: string;
}

function GenerationPreviewContent() {
  const router = useRouter();
  const { t } = useI18n();
  const runId = useSearchParams().get('run');
  const { view, status, refusalCode, caughtUp, refresh } = useGenerationRun(runId);
  const capabilities = useModelCapabilities();

  // Sticky: true once the learner opens the review of a run that waits for
  // it while the outline streams, until they collapse it again (kept across a
  // reload).
  const outlineReviewIntentRef = useRef(false);
  // The phase the outline step is shown in: the progress card or the review editor.
  const [phase, setPhase] = useState<PreviewPhase>('progress');
  const [editedOutlines, setEditedOutlines] = useState<SceneOutline[] | null>(null);
  const [isConfirmingOutlines, setIsConfirmingOutlines] = useState(false);
  const [commandError, setCommandError] = useState<ShownFailure | null>(null);
  // This page's confirmation lost to one made elsewhere: its edits stay shown.
  const [confirmConflict, setConfirmConflict] = useState(false);
  // The seq of a step Retry: the run shows as retrying until a step starts after it.
  const [retrySeq, setRetrySeq] = useState<number | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [showAgentReveal, setShowAgentReveal] = useState(false);
  // The agent cards were shown and are still being revealed: the classroom
  // waits for them, as generation did.
  const [agentRevealPending, setAgentRevealPending] = useState(false);
  const agentRevealShownRef = useRef(false);
  // Whether this page has caught up with the run yet.
  const attachedRef = useRef(false);
  const reviewOutlineEnabled = useSettingsStore((s) => s.reviewOutlineEnabled);
  const setReviewOutlineEnabled = useSettingsStore((s) => s.setReviewOutlineEnabled);

  useEffect(() => {
    if (runId) outlineReviewIntentRef.current = readReviewIntent(runId);
  }, [runId]);

  const steps = useMemo(() => {
    if (!view) return [];
    const ids = previewStepIds({
      webSearch: !!capabilities.webSearch,
      autoAgents: view.input.agents.mode === 'auto',
    });
    return ids.map((id) => ALL_STEPS.find((step) => step.id === id)!);
  }, [view, capabilities.webSearch]);
  const currentStepIndex = view
    ? previewStepIndex(
        view,
        steps.map((step) => step.id),
      )
    : 0;

  const outlines = view ? visibleOutlines(view) : [];
  const isOutlineStreaming =
    !!view && (view.state === 'preparing' || view.state === 'outlining') && !view.outline;
  // The run confirms its own outline at its deadline unless the learner holds it.
  const outlineCountdown = view?.input.outlineReview === 'countdown';

  const commandFailure = (error: unknown, fallbackKey: string): ShownFailure => ({
    text: runErrorText(error, t, fallbackKey),
    ...(error instanceof RunApiError
      ? { code: error.errorCode ?? `HTTP_${error.status}`, message: error.serverMessage }
      : { message: error instanceof Error ? error.message : String(error) }),
  });

  const sendConfirm = async (edits: SceneOutline[] | null) => {
    if (!view?.outline) return;
    setIsConfirmingOutlines(true);
    setCommandError(null);
    try {
      await confirmOutline(view, edits ?? undefined);
      outlineReviewIntentRef.current = false;
      writeReviewIntent(view.runId, false);
      setPhase('progress');
      void refresh();
    } catch (error) {
      log.warn('Confirming the outline failed:', error);
      if (error instanceof RunApiError && error.errorCode === 'RUN_STATE_CONFLICT') {
        // Confirmed (or changed) elsewhere: what the learner edited here stays
        // in view, with what happened.
        if (edits) {
          setConfirmConflict(true);
          setPhase('review');
          setCommandError({ text: t('generation.outlineConfirmedElsewhere') });
        }
        await refresh();
      } else {
        setCommandError(commandFailure(error, 'generation.outlineGenerateFailed'));
      }
    } finally {
      setIsConfirmingOutlines(false);
    }
  };
  // A run that waits for its outline shows the review once the outline is
  // ready, in whichever tab or page shows it, until the learner confirms it.
  useEffect(() => {
    if (!view || !caughtUp) return;
    const firstAttach = !attachedRef.current;
    attachedRef.current = true;
    const next = nextPreviewPhase({
      phase,
      state: view.state,
      outlineReview: view.input.outlineReview,
      outlineStreaming: isOutlineStreaming,
      hasOutline: !!view.outline,
      firstAttach,
      reviewIntent: outlineReviewIntentRef.current,
      confirmConflict,
    });
    if (next !== phase) setPhase(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.state, caughtUp]);

  // The generated roster's cards, revealed as generation goes on.
  useEffect(() => {
    if (!view?.generatedAgents || agentRevealShownRef.current) return;
    if (view.input.agents.mode !== 'auto' || view.stageId) return;
    agentRevealShownRef.current = true;
    setAgentRevealPending(true);
    setShowAgentReveal(true);
  }, [view?.generatedAgents, view?.input.agents.mode, view?.stageId]);

  // The first scene is in the course: the classroom takes over.
  // A confirmation that lost to another tab keeps its edits on screen until
  // the learner acknowledges it.
  useEffect(() => {
    if (!view?.stageId || agentRevealPending || confirmConflict) return;
    if (view.state === 'ended') return;
    router.replace(`/classroom/${encodeURIComponent(view.stageId)}`);
  }, [view?.stageId, view?.state, agentRevealPending, confirmConflict, router]);

  // A Retry is queued until a step starts after it (a media item in flight
  // finishes first).
  const retryQueued =
    !!view && retrySeq !== null && view.state !== 'paused' && view.stepStartedSeq <= retrySeq;

  const handleRetry = async () => {
    if (!view || isRetrying) return;
    setIsRetrying(true);
    setCommandError(null);
    try {
      setRetrySeq(await retryPausedRun(view));
      void refresh();
    } catch (error) {
      log.warn('Retrying the run failed:', error);
      if (error instanceof RunApiError && error.errorCode === 'RUN_STATE_CONFLICT') {
        // Retried (or changed) elsewhere.
        toast.info(t('generation.runChangedElsewhere'));
        await refresh();
      } else {
        setCommandError(commandFailure(error, 'generation.sceneGenerateFailed'));
      }
    } finally {
      setIsRetrying(false);
    }
  };

  // Leaving does not stop the run: its course card goes on showing it.
  const goBackToHome = () => {
    router.push('/');
  };

  // Triggered when the user clicks the outline card, mid-stream or on the
  // outline-ready card. A run that would confirm its outline itself is held
  // first: it then waits for the learner's confirmation.
  const handleExpandStreamingOutline = () => {
    if (!view) return;
    outlineReviewIntentRef.current = true;
    writeReviewIntent(view.runId, true);
    setPhase('review');
    if (!outlineCountdown) return;
    void holdOutline(view).catch(async (error) => {
      log.warn('Holding the outline failed:', error);
      if (error instanceof RunApiError && error.errorCode === 'RUN_STATE_CONFLICT') {
        // The run already went on with its outline: the review says so, and
        // its button follows the run.
        setConfirmConflict(true);
        setPhase('review');
        setCommandError({ text: t('generation.outlineAlreadyContinued') });
        await refresh();
      } else {
        setCommandError(commandFailure(error, 'generation.outlineGenerateFailed'));
      }
    });
  };

  // Inverse of expand, while the outline streams: back to the streaming card.
  // Once the outline is ready the run waits for the review, which stays open.
  const handleCollapseEditor = () => {
    if (!view) return;
    outlineReviewIntentRef.current = false;
    writeReviewIntent(view.runId, false);
    setPhase('progress');
  };

  const handleOutlinesChange = (next: SceneOutline[]) => {
    // The editor is read-only while the outline streams.
    if (isOutlineStreaming) return;
    setEditedOutlines(next);
  };

  const handleConfirmOutlines = () => {
    // The outline was confirmed elsewhere: follow the run as it goes.
    if (confirmConflict) {
      setConfirmConflict(false);
      setCommandError(null);
      setPhase('progress');
      return;
    }
    const finalOutlines = editedOutlines ?? outlines;
    if (finalOutlines.length === 0) return;
    void sendConfirm(editedOutlines);
  };

  const signedOut: ShownFailure | null =
    status === 'signed-out'
      ? { text: errorText(t, refusalCode, 'generation.runLoadFailed') }
      : null;

  // The run cannot be read now; the page keeps trying, unless the sign-in has ended.
  if (runId && (status === 'error' || (signedOut && !view))) {
    return (
      <div className="min-h-[100dvh] w-full bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-lg border border-n-line bg-card p-8">
          <div className="text-center space-y-4">
            {signedOut ? (
              <AlertCircle className="size-8 text-n-ink-3 mx-auto" />
            ) : (
              <div className="size-8 border-2 border-muted-foreground border-t-transparent rounded-full animate-spin mx-auto" />
            )}
            <h2 className="text-xl font-semibold">{t('generation.runLoadFailed')}</h2>
            <p className="text-sm text-muted-foreground">
              {signedOut?.text ?? t('generation.runLoadRetrying')}
            </p>
            <Button variant="outline" onClick={() => router.push('/')} className="w-full">
              <ArrowLeft className="size-4 mr-2" />
              {t('generation.backToHome')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Still reading the run
  if (status === 'loading' && runId) {
    return (
      <div className="min-h-[100dvh] w-full bg-background flex items-center justify-center p-4">
        <div className="text-center text-muted-foreground">
          <div className="size-8 border-2 border-current border-t-transparent rounded-full animate-spin mx-auto" />
        </div>
      </div>
    );
  }

  // No run (or it was discarded)
  if (!view || status === 'missing' || view.state === 'ended') {
    return (
      <div className="min-h-[100dvh] w-full bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-lg border border-n-line bg-card p-8">
          <div className="text-center space-y-4">
            <AlertCircle className="size-8 text-n-ink-3 mx-auto" />
            <h2 className="text-xl font-semibold">{t('generation.sessionNotFound')}</h2>
            <p className="text-sm text-muted-foreground">{t('generation.sessionNotFoundDesc')}</p>
            <Button onClick={() => router.push('/')} className="w-full">
              <ArrowLeft className="size-4 mr-2" />
              {t('generation.backToHome')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const isReviewingOutlines = phase === 'review';
  // The run confirms its outline itself unless the learner opens the review.
  const isOutlineReady = phase === 'outline-ready';
  const paused = view.state === 'paused';
  const failureText = paused && view.error ? runFailureText(view.error) : null;
  const failure: ShownFailure | null =
    signedOut ??
    commandError ??
    (failureText && view.error
      ? {
          text: translateFailureText(failureText, t, view.error.errorCode),
          code: view.error.errorCode,
          message: view.error.message,
        }
      : null);
  const error = failure?.text;
  const pausedAtNarration = paused && isNarrationFailureStep(view.error?.step);
  const errorHeading = signedOut
    ? t('generation.runLoadFailed')
    : pausedAtNarration &&
        !commandError &&
        !(failureText && 'key' in failureText && failureText.key === 'generation.speechFailed')
      ? t('generation.speechFailed')
      : t('generation.generationFailed');
  const statusMessage = view.outlineRetrying
    ? t('generation.outlineRetrying')
    : retryQueued
      ? t('generation.retryingScene')
      : isOutlineReady
        ? t('generation.reviewOutlineAutoContinue')
        : '';
  const webSearchSources = view.researchSources;
  const generatedAgents = view.generatedAgents ?? [];

  const activeStep =
    steps.length > 0 ? steps[Math.min(currentStepIndex, steps.length - 1)] : ALL_STEPS[0];

  if (isReviewingOutlines) {
    const outlineStepIndex = Math.max(
      0,
      steps.findIndex((step) => step.id === 'outline'),
    );
    // Editor source-of-truth: the learner's edit; else the run's outline (the
    // streamed items until it is ready).
    const editorOutlines = editedOutlines ?? outlines;

    return (
      <div className="min-h-[100dvh] w-full bg-background flex flex-col items-center p-4 relative overflow-hidden">
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="absolute top-4 left-4 z-20"
        >
          <Button variant="ghost" size="sm" onClick={goBackToHome} disabled={isConfirmingOutlines}>
            <ArrowLeft className="size-4 mr-2" />
            {t('generation.backToHome')}
          </Button>
        </motion.div>

        <div className="z-10 w-full max-w-3xl pt-16 pb-8">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="space-y-6"
          >
            <StepBar steps={steps} current={outlineStepIndex} />

            <div className="max-w-2xl space-y-1 mx-auto">
              <h2 className="text-2xl font-bold text-n-ink">
                {t('generation.reviewOutlineTitle')}
              </h2>
              <p className="text-n-ink-2 text-sm">
                {isOutlineStreaming
                  ? t('generation.reviewOutlineStreamingDesc')
                  : t('generation.reviewOutlineDesc')}
              </p>
            </div>

            {error && (
              <div className="mx-auto max-w-2xl rounded-md bg-n-red-bg px-4 py-3 text-sm text-n-red">
                {error}
                <TechnicalDetails code={failure?.code} message={failure?.message} align="start" />
              </div>
            )}

            <OutlinesEditor
              outlines={editorOutlines}
              onChange={handleOutlinesChange}
              onConfirm={handleConfirmOutlines}
              onBack={goBackToHome}
              alwaysReview={reviewOutlineEnabled}
              onAlwaysReviewChange={setReviewOutlineEnabled}
              isLoading={isConfirmingOutlines}
              isStreaming={isOutlineStreaming}
              onCollapse={isOutlineStreaming ? handleCollapseEditor : undefined}
            />
          </motion.div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] w-full bg-background flex flex-col items-center p-4">
      <div className="absolute top-3 left-3 z-20">
        <Button variant="ghost" size="sm" onClick={goBackToHome}>
          <ArrowLeft className="size-4 mr-2" />
          {t('generation.backToHome')}
        </Button>
      </div>

      <div className="w-full max-w-[640px] pt-20 pb-10 space-y-8">
        <div className="space-y-1">
          {error ? (
            <h2 className="text-2xl font-bold text-n-ink">{errorHeading}</h2>
          ) : (
            <Shimmer as="h2" className="text-2xl font-bold" duration={2.5}>
              {t(activeStep.title)}
            </Shimmer>
          )}
          <p className={cn('text-sm', error ? 'text-n-red' : 'text-n-ink-2')}>
            {error ? error : statusMessage || t(activeStep.description)}
          </p>
          <TechnicalDetails
            code={failure?.code}
            message={failure?.message}
            onRetry={paused ? handleRetry : undefined}
            align="start"
          />
        </div>

        <ol className="space-y-0.5" data-testid="generation-steps">
          {steps.map((step, idx) => {
            const state =
              idx < currentStepIndex
                ? 'done'
                : idx === currentStepIndex
                  ? error
                    ? 'failed'
                    : 'current'
                  : 'next';
            return (
              <li
                key={step.id}
                data-state={state}
                className={cn(
                  'flex items-center gap-3 rounded-md px-2 py-1.5 text-sm',
                  state === 'current' && 'bg-n-sel text-n-ink font-medium',
                  state === 'failed' && 'bg-n-red-bg text-n-red font-medium',
                  state === 'done' && 'text-n-ink-2',
                  state === 'next' && 'text-n-ink-3',
                )}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {state === 'done' ? (
                    <Check className="size-4 text-n-green" />
                  ) : state === 'failed' ? (
                    <AlertCircle className="size-4" />
                  ) : state === 'current' ? (
                    <Loader2 className="size-4 animate-spin text-n-blue" />
                  ) : (
                    <Circle className="size-3" />
                  )}
                </span>
                {t(step.title)}
              </li>
            );
          })}
        </ol>

        {!error && (
          <div className="relative flex h-56 items-center justify-center overflow-hidden rounded-lg border border-n-line bg-n-side">
            <AnimatePresence mode="popLayout">
              <motion.div
                key={activeStep.id}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <StepVisualizer
                  stepId={activeStep.id}
                  outlines={outlines}
                  webSearchSources={webSearchSources}
                  onExpandOutline={
                    activeStep.id === 'outline' ? handleExpandStreamingOutline : undefined
                  }
                />
              </motion.div>
            </AnimatePresence>
          </div>
        )}

        <div className="flex min-h-10 items-center">
          {error ? (
            <div className="flex w-full max-w-sm gap-2">
              {paused && !signedOut && (
                <Button
                  className="flex-1"
                  onClick={handleRetry}
                  disabled={isRetrying}
                  data-testid="generation-retry"
                >
                  <RefreshCw className={cn('size-4 mr-2', isRetrying && 'animate-spin')} />
                  {t('generation.retryScene')}
                </Button>
              )}
              <Button variant="outline" className="flex-1" onClick={goBackToHome}>
                {paused || signedOut ? t('generation.backToHome') : t('generation.goBackAndRetry')}
              </Button>
            </div>
          ) : !isOutlineReady ? (
            <div className="flex items-center gap-3 text-sm text-n-ink-3">
              {t('generation.aiWorking')}
              {generatedAgents.length > 0 && !showAgentReveal && (
                <button
                  onClick={() => setShowAgentReveal(true)}
                  className="flex items-center gap-1.5 rounded-md bg-n-purple-bg px-2 py-1 text-xs font-medium text-n-purple transition-colors hover:opacity-80"
                >
                  <Bot className="size-3" />
                  {t('generation.viewAgents')}
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Agent Reveal Modal */}
      <AgentRevealModal
        agents={generatedAgents}
        open={showAgentReveal}
        onClose={() => {
          setShowAgentReveal(false);
          setAgentRevealPending(false);
        }}
        onAllRevealed={() => setAgentRevealPending(false)}
      />
    </div>
  );
}

export default function GenerationPreviewPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[100dvh] w-full bg-background flex items-center justify-center">
          <div className="animate-pulse space-y-4 text-center">
            <div className="h-8 w-48 bg-muted rounded mx-auto" />
            <div className="h-4 w-64 bg-muted rounded mx-auto" />
          </div>
        </div>
      }
    >
      <GenerationPreviewContent />
    </Suspense>
  );
}
