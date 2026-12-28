/** A model with its calls wrapped: `wrapLanguageModel` and its middleware. */
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamResult,
} from './provider';

export interface LanguageModelMiddleware {
  specificationVersion?: 'v3';
  transformParams?: (options: {
    type: 'generate' | 'stream';
    params: LanguageModelV3CallOptions;
    model: LanguageModelV3;
  }) => PromiseLike<LanguageModelV3CallOptions>;
  wrapGenerate?: (options: {
    doGenerate: () => PromiseLike<LanguageModelV3GenerateResult>;
    doStream: () => PromiseLike<LanguageModelV3StreamResult>;
    params: LanguageModelV3CallOptions;
    model: LanguageModelV3;
  }) => PromiseLike<LanguageModelV3GenerateResult>;
  wrapStream?: (options: {
    doGenerate: () => PromiseLike<LanguageModelV3GenerateResult>;
    doStream: () => PromiseLike<LanguageModelV3StreamResult>;
    params: LanguageModelV3CallOptions;
    model: LanguageModelV3;
  }) => PromiseLike<LanguageModelV3StreamResult>;
}

export function wrapLanguageModel({
  model,
  middleware,
  modelId,
  providerId,
}: {
  model: LanguageModelV3;
  middleware: LanguageModelMiddleware | LanguageModelMiddleware[];
  modelId?: string;
  providerId?: string;
}): LanguageModelV3 {
  const layers = Array.isArray(middleware) ? [...middleware].reverse() : [middleware];
  return layers.reduce<LanguageModelV3>(
    (inner, layer) => wrapOnce(inner, layer, modelId, providerId),
    model,
  );
}

function wrapOnce(
  model: LanguageModelV3,
  { transformParams, wrapGenerate, wrapStream }: LanguageModelMiddleware,
  modelId?: string,
  providerId?: string,
): LanguageModelV3 {
  const prepare = async (type: 'generate' | 'stream', params: LanguageModelV3CallOptions) =>
    transformParams ? transformParams({ type, params, model }) : params;
  return {
    specificationVersion: 'v3',
    provider: providerId ?? model.provider,
    modelId: modelId ?? model.modelId,
    supportedUrls: model.supportedUrls,
    async doGenerate(params) {
      const transformed = await prepare('generate', params);
      const doGenerate = () => model.doGenerate(transformed);
      const doStream = () => model.doStream(transformed);
      return wrapGenerate
        ? wrapGenerate({ doGenerate, doStream, params: transformed, model })
        : doGenerate();
    },
    async doStream(params) {
      const transformed = await prepare('stream', params);
      const doGenerate = () => model.doGenerate(transformed);
      const doStream = () => model.doStream(transformed);
      return wrapStream
        ? wrapStream({ doGenerate, doStream, params: transformed, model })
        : doStream();
    },
  };
}
