const MODEL_ID_ALIASES: ReadonlyMap<string, string> = new Map([['openai:gpt-5.6-sol', 'gpt-5.6']]);

/** Resolve aliases used for local catalog, settings, capability, and usage lookups. */
export function getCanonicalModelId(providerId: string, modelId: string): string {
  return MODEL_ID_ALIASES.get(`${providerId}:${modelId}`) ?? modelId;
}

export function modelIdsMatch(providerId: string, left: string, right: string): boolean {
  return getCanonicalModelId(providerId, left) === getCanonicalModelId(providerId, right);
}

/**
 * Ids that are the same model as an existing catalog row, including its
 * windows and vision. Catalog lookups only: the id sent on the wire does not
 * change. Empty since the plan and vendor catalogs went.
 */
const CATALOG_MODEL_ALIASES: ReadonlyMap<string, string> = new Map();

/**
 * Catalog id to borrow when this provider has no row of its own.
 * Retired ids already in MODEL_ID_ALIASES are borrowed the same way.
 * An id with no alias is not searched across providers, so `doubao` +
 * `gpt-5.6` cannot pick up OpenAI's row.
 */
export function getCatalogAliasModelId(providerId: string, modelId: string): string | undefined {
  const aliased = CATALOG_MODEL_ALIASES.get(`${providerId}:${modelId}`);
  if (aliased) return aliased;
  const canonical = getCanonicalModelId(providerId, modelId);
  return canonical !== modelId ? canonical : undefined;
}

/** Find a model using canonical IDs without changing the model ID sent on the wire. */
export function findModelById<T extends { id: string }>(
  providerId: string,
  models: readonly T[] | undefined,
  modelId: string,
): T | undefined {
  const canonicalModelId = getCanonicalModelId(providerId, modelId);
  return (
    models?.find((model) => model.id === canonicalModelId) ??
    models?.find((model) => modelIdsMatch(providerId, model.id, modelId))
  );
}
