/**
 * What a run's steps call: the shared step functions, with what their API
 * routes resolve for them (the owner's slot models, the web-search and tts
 * connections, the material bytes) resolved for the run's owner instead.
 *
 * The engine depends on this interface only, so a test runs the engine with
 * its own step outputs and checks the inputs each step received.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import type { AgentConfig } from '@/lib/orchestration/registry/types';
import { MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES } from '@/lib/constants/generation';
import { assetPrincipalForOwner } from '@/lib/persistence/owner-assets';
import { resolveOwnedAsset } from '@/lib/persistence/resolve-server-asset';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { extractionFinished } from '@/lib/persistence/material-extraction-format';
import { getReadyOwnerMaterials } from '@/lib/persistence/owner-materials';
import { decodeDataUrl } from '@/lib/server/provider-result-fetch';
import type { PdfImage } from '@/lib/types/generation';

import { TTS_PROVIDERS } from '@/lib/audio/constants';
import type { BuiltInTTSProviderId, TTSProviderId } from '@/lib/audio/types';
import {
  buildDocumentBundle,
  bundleTruncation,
  type ParsedDocumentPart,
} from '@/lib/document/bundle';
import { normalizeDocumentMimeType } from '@/lib/document/mime';
import { resolveAgentsForOwner } from '@/lib/server/agents/registry';
import { resolveClassroomMaterials } from '@/lib/server/classroom-materials';
import { classroomMediaMimeType } from '@/lib/server/classroom-storage';
import { resolveServerGenerationCapabilities } from '@/lib/server/generation-capabilities';
import {
  generateAgentProfiles,
  type AgentProfilesInput,
  type GeneratedAgentProfile,
} from '@/lib/server/generation/steps/agent-profiles';
import type {
  StepContext,
  VisionImageResolver,
  VisionPromptImage,
} from '@/lib/server/generation/steps/context';
import { synthesizeNarration } from '@/lib/server/generation/steps/narration';
import {
  generateOutlines,
  type OutlineEvent,
  type OutlineInput,
  type OutlineResult,
} from '@/lib/server/generation/steps/outline';
import { research, type ResearchResult } from '@/lib/server/generation/steps/research';
import {
  generateSceneActions,
  type SceneActionsInput,
  type SceneActionsResult,
} from '@/lib/server/generation/steps/scene-actions';
import {
  generateSceneContent,
  type SceneContentInput,
  type SceneContentResult,
} from '@/lib/server/generation/steps/scene-content';
import { readCourseMaterial } from '@/lib/server/materials/course-materials';
import { imagesAreInline, inlineRemoteImages } from '@/lib/server/materials/inline-images';
import { awaitOwnerMaterialExtractions } from '@/lib/server/materials/await-extraction';
import { resolveMediaSlot } from '@/lib/server/model-config/media';
import {
  backgroundWorkspaceId,
  SlotDisabledError,
  SlotUnassignedError,
} from '@/lib/server/model-config/runtime';
import { LLM_STAGES, type LlmStage } from '@/lib/server/model-routes';
import { getParallelSceneConcurrency } from '@/lib/server/provider-config';
import type { SlotResolvedModel } from '@/lib/server/model-config/llm';
import { resolveModel } from '@/lib/server/resolve-model';
import { addressed, connectionsOf, hidingConnections } from '@/lib/server/connection-text';
import { storeGeneratedAsset } from '@/lib/server/store-generated-asset';
import { resolveWebSearchConnection } from '@/lib/server/web-search-config';

import { STEP_DEADLINES_MS } from './deadline';
import { ownerAssetExists } from './media';
import type { RunNarrationTarget } from './narration-voice';

export interface NarrateClipInput {
  target: RunNarrationTarget;
  stageId: string;
  text: string;
  /** The request label (`tts_s<order>_<actionId>`); the stored clip gets an allocated id. */
  audioId: string;
  voice: string;
  speed: number;
  /** The voice's provider options (a VoxCPM voice prompt, say). */
  providerOptions?: Record<string, unknown>;
  /** The run's lease check, on the clip's asset allocation. */
  fence: (tx: Queryable) => Promise<void>;
}

/** Generated or extracted bytes and their media type. */
export interface RunMediaBytes {
  bytes: Uint8Array;
  mimeType: string;
}

/** One image of the owner's materials, as the document bundle numbers it, with its bytes. */
export type RunMaterialImage = Omit<PdfImage, 'src' | 'assetId'> & RunMediaBytes;

export interface AnalyzedMaterials {
  /** The bundle's text: the outline's source text. */
  text: string;
  /** The bundle's images, in its order (the engine stores them as course assets). */
  images: RunMaterialImage[];
  /** What the bundle left out, as the generation preview warned about it. */
  truncated?: MaterialTruncation;
}

/** The material text and images the outline does not see in full. */
export interface MaterialTruncation {
  /** The text was longer than the outline's budget: only this many characters are used. */
  textChars?: number;
  /** More images than the outline looks at: `total` found, the first `max` used. */
  images?: { total: number; max: number };
}

export interface RunStepServices {
  /**
   * Whether each of the owner's materials (in order) is audio or video, which
   * the preview names while it is analyzed ("Analyzing audio/video").
   */
  materialKinds(ownerId: string, materialIds: string[]): Promise<Array<'document' | 'media'>>;
  /**
   * Whether every one of the owner's materials is extracted already (since
   * its upload): the step then only reads the results, and the preview shows
   * no analysis.
   */
  materialsReady(ownerId: string, materialIds: string[]): Promise<boolean>;
  /** Extract and bundle the owner's materials: the outline's source text and the images. */
  analyzeMaterials(
    ownerId: string,
    materialIds: string[],
    ctx: StepContext,
  ): Promise<AnalyzedMaterials>;
  /** Research the requirement; null when the webSearch slot resolves to nothing. */
  research(
    ownerId: string,
    input: { query: string; pdfText?: string },
    ctx: StepContext,
  ): Promise<ResearchResult | null>;
  outline(
    ownerId: string,
    input: Omit<OutlineInput, 'model'>,
    ctx: StepContext<OutlineEvent>,
  ): Promise<OutlineResult>;
  agentProfiles(
    ownerId: string,
    input: Omit<AgentProfilesInput, 'model'>,
    ctx: StepContext,
  ): Promise<GeneratedAgentProfile[]>;
  presetAgents(ownerId: string, agentIds: readonly string[]): Promise<AgentConfig[]>;
  sceneContent(
    ownerId: string,
    input: Omit<SceneContentInput, 'model'>,
    ctx: StepContext,
  ): Promise<SceneContentResult>;
  sceneActions(
    ownerId: string,
    input: Omit<SceneActionsInput, 'model'>,
    ctx: StepContext,
  ): Promise<SceneActionsResult>;
  /** The tts slot when it narrates on the server; null when it is off or browser speech. */
  narrationTarget(ownerId: string): Promise<RunNarrationTarget | null>;
  /** Synthesize and store one clip; its asset id, or null when the asset store had no room. */
  narrateClip(ownerId: string, input: NarrateClipInput, ctx: StepContext): Promise<string | null>;
  /** Release allocations no commit names (a narration attempt's clips, unused material images). */
  releaseAssets(ownerId: string, assetIds: readonly string[], ctx: StepContext): Promise<void>;
  /** How many scenes (and clips) may generate at once; 0 or 1 is serial. */
  parallelSceneConcurrency(): number;
  /** The wait between retries. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/**
 * The media type of a narration clip in `format`: the classroom media types
 * that are audio, and the containers that are audio when TTS returns them
 * (webm), which the shared map types as video. Undefined for any other.
 */
function narrationMimeType(format: string): string | undefined {
  if (format.toLowerCase() === 'webm') return 'audio/webm';
  const mimeType = classroomMediaMimeType(`.${format}`);
  return mimeType?.startsWith('audio/') ? mimeType : undefined;
}

/** The model of `stage` for the owner the run works for now (a claim may have moved it). */
async function stageModel(ownerId: string, stage: LlmStage): Promise<SlotResolvedModel> {
  return resolveModel({ stage, workspaceId: await backgroundWorkspaceId(ownerId) });
}

/**
 * Vision images for the owner the run works for: the material images are
 * course assets, resolved to data URLs for the prompt. The run keeps them
 * alive until it ends, so one that is gone is a fault, and the step fails
 * loud instead of generating without it; one over the size limit is dropped,
 * as the routes drop it.
 */
function ownerVisionImages(ownerId: string, log: StepContext['log']): VisionImageResolver {
  return async (images) => {
    const resolved: VisionPromptImage[] = [];
    for (const image of images) {
      if (!image.src) continue;
      if (/^(?:data:|https?:)/i.test(image.src)) {
        resolved.push(image);
        continue;
      }
      const resolution = await resolveOwnedAsset(
        image.src,
        ownerId,
        process.env.DATABASE_URL ?? '',
        MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES,
      );
      if (resolution.status === 'missing') throw new MaterialImageMissingError(image.id);
      if (resolution.status !== 'resolved') {
        log.warn(`Vision image "${image.id}" does not resolve (${resolution.status}); dropping it`);
        continue;
      }
      resolved.push({
        id: image.id,
        src: `data:${resolution.mimeType};base64,${resolution.buffer.toString('base64')}`,
        ...(image.width !== undefined ? { width: image.width } : {}),
        ...(image.height !== undefined ? { height: image.height } : {}),
      });
    }
    return resolved;
  };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export const defaultRunStepServices: RunStepServices = {
  async materialKinds(ownerId, materialIds) {
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const records = await getReadyOwnerMaterials(pool, ownerId, materialIds);
    const byId = new Map(records.map((record) => [record.id, record]));
    return materialIds.map((id) => {
      const record = byId.get(id);
      const mime = normalizeDocumentMimeType({
        mimeType: record?.mime,
        fileName: record?.originalName,
      });
      return mime.startsWith('audio/') || mime.startsWith('video/') ? 'media' : 'document';
    });
  },

  async materialsReady(ownerId, materialIds) {
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const records = await getReadyOwnerMaterials(pool, ownerId, materialIds);
    return records.length === materialIds.length && records.every(extractionFinished);
  },

  async analyzeMaterials(ownerId, materialIds, ctx) {
    // Extracted in the background since their upload
    // (lib/server/material-extraction/owner-extraction.ts): the step waits for what is still extracting, and reads
    // the stored results.
    const records = await awaitOwnerMaterialExtractions(
      await resolveClassroomMaterials(ownerId, materialIds),
      ctx.signal,
    );
    const parts: ParsedDocumentPart[] = [];
    // The run gives this step no deadline of its own: the downloads of
    // images an older result only links to (all materials together) get this
    // budget, past which the images not downloaded are left out.
    const linkedImagesDeadline = new AbortController();
    const linkedImagesTimer = setTimeout(
      () => linkedImagesDeadline.abort(new Error('linked image downloads ran out of time')),
      STEP_DEADLINES_MS.materialAnalysis,
    );
    linkedImagesTimer.unref?.();
    try {
      for (const [order, record] of records.entries()) {
        const fileName = record.originalName ?? record.id;
        const result = await readCourseMaterial(record, {
          signal: ctx.signal,
          warn: (message) => ctx.log.warn(message),
        });
        // A result stored before extraction downloaded an extractor's image
        // URLs: its images are downloaded now (or left out), never decoded.
        if (!imagesAreInline(result.images)) {
          const inlined = await inlineRemoteImages(result.images, {
            signal: ctx.signal,
            deadline: linkedImagesDeadline.signal,
          });
          if (inlined.skipped > 0) {
            ctx.log.warn(
              `Material ${record.id}: ${inlined.skipped} linked image(s) could not be downloaded; left out`,
            );
          }
          result.images = inlined.images;
        }
        parts.push({
          source: {
            id: record.id,
            name: fileName,
            size: record.bytes,
            ...(record.mime ? { mimeType: record.mime } : {}),
            order,
          },
          text: result.text,
          rawTextLength: result.text.length,
          ...(result.pageCount !== undefined ? { pageCount: result.pageCount } : {}),
          images: result.images,
        });
      }
    } finally {
      clearTimeout(linkedImagesTimer);
    }
    const bundle = buildDocumentBundle(parts);
    const truncated: MaterialTruncation = bundleTruncation(bundle);
    return {
      ...(Object.keys(truncated).length > 0 ? { truncated } : {}),
      text: bundle.text,
      // An image whose bytes cannot be read is left out, never failing the step.
      images: bundle.images.flatMap(({ src, ...image }) => {
        let decoded;
        try {
          if (!src.startsWith('data:')) throw new Error('no inline bytes');
          decoded = decodeDataUrl(src, MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES);
        } catch (error) {
          ctx.log.warn(
            `Material image ${image.id} is not readable; left out`,
            error instanceof Error ? error.message : error,
          );
          return [];
        }
        return [
          {
            ...image,
            bytes: decoded.bytes,
            mimeType:
              decoded.mimeType && decoded.mimeType.startsWith('image/')
                ? decoded.mimeType
                : 'image/png',
          },
        ];
      }),
    };
  },

  async research(ownerId, input, ctx) {
    const workspaceId = await backgroundWorkspaceId(ownerId);
    const capabilities = await resolveServerGenerationCapabilities(workspaceId);
    if (!capabilities.webSearch) return null;
    const config = await resolveWebSearchConnection(workspaceId);
    let rewriteModel: SlotResolvedModel | undefined;
    try {
      rewriteModel = await stageModel(ownerId, 'web-search-query-rewrite');
    } catch (error) {
      ctx.log.warn(
        'Search query rewrite model unavailable, falling back to raw requirement:',
        error,
      );
    }
    // A rewrite that fails is only logged, unless the host refused it: anything
    // else this throws is the search's.
    return hidingConnections([addressed('webSearch', config.providerId, config)], () =>
      research({ ...input, config, rewriteModel }, ctx),
    );
  },

  async outline(ownerId, input, ctx) {
    const model = await stageModel(ownerId, 'scene-outlines-stream');
    const workspaceId = await backgroundWorkspaceId(ownerId);
    return hidingConnections(connectionsOf(model), () =>
      generateOutlines(
        { ...input, model },
        { ...ctx, workspaceId, resolveVisionImages: ownerVisionImages(ownerId, ctx.log) },
      ),
    );
  },

  async agentProfiles(ownerId, input, ctx) {
    const model = await stageModel(ownerId, 'agent-profiles');
    return hidingConnections(connectionsOf(model), () =>
      generateAgentProfiles({ ...input, model }, ctx),
    );
  },

  presetAgents: resolveAgentsForOwner,

  async sceneContent(ownerId, input, ctx) {
    // A type with a content slot of its own resolves through it; any other
    // (a type no content path supports) through plain course.content, so it
    // reaches the content step's own refusal.
    const typed = `scene-content:${input.outline.type}`;
    const stage = (LLM_STAGES as readonly string[]).includes(typed)
      ? (typed as LlmStage)
      : 'scene-content';
    const imageMapping =
      input.imageMapping && (await storedImageMapping(ownerId, input.outline, input.imageMapping));
    const model = await stageModel(ownerId, stage);
    return hidingConnections(connectionsOf(model), () =>
      generateSceneContent(
        { ...input, ...(imageMapping ? { imageMapping } : {}), model },
        { ...ctx, resolveVisionImages: ownerVisionImages(ownerId, ctx.log) },
      ),
    );
  },

  async sceneActions(ownerId, input, ctx) {
    const model = await stageModel(ownerId, 'scene-actions');
    return hidingConnections(connectionsOf(model), () =>
      generateSceneActions({ ...input, model }, ctx),
    );
  },

  async narrationTarget(ownerId) {
    let connection;
    try {
      connection = await resolveMediaSlot('tts', {
        workspaceId: await backgroundWorkspaceId(ownerId),
      });
    } catch (error) {
      if (error instanceof SlotDisabledError || error instanceof SlotUnassignedError) return null;
      throw error;
    }
    if (connection.providerId === 'browser-native-tts') return null;
    const providerId = connection.providerId as TTSProviderId;
    const modelId =
      connection.modelId ||
      TTS_PROVIDERS[providerId as BuiltInTTSProviderId]?.defaultModelId ||
      undefined;
    return { connection, providerId, ...(modelId ? { modelId } : {}) };
  },

  async narrateClip(ownerId, input, ctx) {
    const { connection } = input.target;
    const connections = [addressed('tts', connection.providerId, connection)];
    const narration = await hidingConnections(connections, () =>
      synthesizeNarration(
        {
          text: input.text,
          audioId: input.audioId,
          connection,
          requestedVoice: input.voice,
          speed: input.speed,
          ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
        },
        ctx,
      ),
    );
    // The clip's real media type (mp3 is audio/mpeg), so it is served inline.
    const mimeType = narrationMimeType(narration.format);
    if (!mimeType) {
      throw new Error(`The TTS provider returned audio in an unknown format: ${narration.format}`);
    }
    const stored = await storeGeneratedAsset({
      ownerId,
      stageId: input.stageId,
      bytes: narration.audio,
      mimeType,
      kind: 'audio',
      fence: input.fence,
    });
    if (stored.status === 'refused') {
      // A clip the store has no room for leaves its line unvoiced, as the
      // browser does when storing narration fails; the scene goes on.
      ctx.log.warn(`Asset storage is full; leaving ${input.audioId} unvoiced`);
      return null;
    }
    return stored.assetId;
  },

  async releaseAssets(ownerId, assetIds, ctx) {
    if (assetIds.length === 0) return;
    const { assetStore } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    for (const assetId of assetIds) {
      try {
        await assetStore.releasePending(assetPrincipalForOwner(ownerId), assetId);
      } catch (error) {
        // Still pending: the collector reclaims it once its deadline passes.
        ctx.log.warn(`Could not release asset ${assetId}:`, error);
      }
    }
  },

  parallelSceneConcurrency: getParallelSceneConcurrency,
  sleep,
};

/** A material image the run stored is no longer in the owner's pool. */
export class MaterialImageMissingError extends Error {
  constructor(imageId: string) {
    super(`The material image ${imageId} is no longer stored`);
    this.name = 'MaterialImageMissingError';
  }
}

/**
 * The image mapping, once the images the outline is assigned are known to be
 * stored: an image element must never name bytes that are gone, and the run
 * keeps its material images alive, so a missing one fails the step.
 */
async function storedImageMapping(
  ownerId: string,
  outline: { suggestedImageIds?: string[] },
  imageMapping: Record<string, string>,
): Promise<Record<string, string>> {
  for (const imageId of outline.suggestedImageIds ?? []) {
    const assetId = imageMapping[imageId];
    if (assetId && !(await ownerAssetExists(ownerId, assetId))) {
      throw new MaterialImageMissingError(imageId);
    }
  }
  return imageMapping;
}
