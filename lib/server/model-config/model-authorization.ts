import { getSlot, isSlotId, type SlotCapability } from '@/lib/config/model-slots';
import { getProviderPreset } from '@/lib/config/provider-presets';
import { TTS_PROVIDERS, ASR_PROVIDERS } from '@/lib/audio/constants';
import type { ModelConfigFile } from './openmaic-yml';

/** Whether this provider uses a key or a key pair. */
export function usesServerCredentials(provider: {
  preset?: string;
  apiKey?: string;
  credentials?: Record<string, string>;
}): boolean {
  return Boolean(provider.apiKey || Object.values(provider.credentials ?? {}).some(Boolean));
}

/** Whether the capability sends a selected model to the provider. */
export function selectsUpstreamModel(presetId: string, capability: SlotCapability): boolean {
  const preset = getProviderPreset(presetId);
  const target = preset?.capabilities[capability];
  return Boolean(target && (capability === 'chat' || deploymentDefaultModel(presetId, capability)));
}

/** Fixed text: a refusal must not expose the operator's model catalogue or key. */
export class ModelAuthorizationError extends Error {
  readonly code = 'PROVIDER_DISABLED';
  readonly httpStatus = 403;

  constructor() {
    super('This model is not authorized for server-managed credentials');
    this.name = 'ModelAuthorizationError';
  }
}

/** The single adapter default a deployment's provider-only slot references. */
export function deploymentDefaultModel(
  presetId: string,
  capability: SlotCapability,
): string | undefined {
  const preset = getProviderPreset(presetId);
  const target = preset?.capabilities[capability];
  if (!target) return undefined;
  if (target.defaultModel) return target.defaultModel;
  if (preset?.trustsModelCatalogue === false) return undefined;
  const id = target.registryId;
  if (capability === 'tts') {
    // A custom-endpoint adapter with no catalogue default sends its fallback.
    const entry = TTS_PROVIDERS[id as keyof typeof TTS_PROVIDERS];
    return entry?.defaultModelId || entry?.fallbackModelId || undefined;
  }
  if (capability === 'asr')
    return ASR_PROVIDERS[id as keyof typeof ASR_PROVIDERS]?.defaultModelId || undefined;
  return undefined;
}

const legacyReferences = new WeakMap<ModelConfigFile, string[]>();

/** Preserve a legacy fallback even when there is no default assignment to hold it. */
export function authorizeLegacyReferences(config: ModelConfigFile, references: string[]): void {
  legacyReferences.set(config, references);
}

/** Shared source for authorization and the deployment provider's model picker. */
export function deploymentAuthorizedModels(
  config: ModelConfigFile | undefined,
  providerId: string,
  capability: SlotCapability = 'chat',
): string[] {
  const providers = config?.providers;
  if (!providers || !Object.hasOwn(providers, providerId)) return [];
  const provider = providers[providerId];
  const models = new Set(provider.models ?? []);
  const prefix = `${providerId}:`;
  const addReference = (reference: string | undefined) => {
    if (reference?.startsWith(prefix)) models.add(reference.slice(prefix.length));
    else if (reference === providerId) {
      const model = deploymentDefaultModel(provider.preset, capability);
      if (model) models.add(model);
    }
  };

  for (const [slot, assignment] of Object.entries(config?.slots ?? {})) {
    if (!isSlotId(slot) || getSlot(slot).capability !== capability) continue;
    if (typeof assignment === 'string') {
      addReference(assignment);
    } else if (assignment) {
      addReference(assignment.model);
      addReference(assignment.fallback);
    }
  }
  if (capability === 'chat')
    for (const ref of legacyReferences.get(config!) ?? []) addReference(ref);
  return [...models];
}

/** A model limit for the credentials this provider uses, or undefined for its own account. */
export function providerModelAllowlist(
  config: ModelConfigFile | undefined,
  providerId: string,
  registryId: string,
  capability: SlotCapability,
): string[] | undefined {
  const providers = config?.providers;
  if (!providers) return undefined;
  const declared = Object.hasOwn(providers, providerId) ? providers[providerId] : undefined;
  const registryFor = (preset: string) =>
    getProviderPreset(preset)?.capabilities[capability]?.registryId;
  if (declared && registryFor(declared.preset) === registryId && usesServerCredentials(declared)) {
    return deploymentAuthorizedModels(config, providerId, capability);
  }
  return undefined;
}

/** Only operator declarations grant access; workspace assignments and SDK catalogues do not. */
export function assertDeploymentModelAuthorized(
  config: ModelConfigFile | undefined,
  providerId: string,
  modelId: string,
  capability: SlotCapability = 'chat',
): void {
  if (!deploymentAuthorizedModels(config, providerId, capability).includes(modelId)) {
    throw new ModelAuthorizationError();
  }
}
