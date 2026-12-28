import { presetIdFor } from '@/lib/config/preset-ids';
import { WEB_SEARCH_PROVIDERS } from '@/lib/web-search/constants';
import {
  assertDeploymentModelAuthorized,
  selectsUpstreamModel,
  deploymentAuthorizedModels,
  deploymentDefaultModel,
  ModelAuthorizationError,
} from '@/lib/server/model-config/model-authorization';
import { deploymentConfig } from '@/lib/server/model-config/runtime';
import type { SlotCapability } from '@/lib/config/model-slots';
/**
 * Server-side Provider Configuration
 *
 * Operator force-off policy and compatibility helpers for server configuration.
 */

import {
  DEFAULT_QWEN_VOICE_CLONE_TARGET,
  QWEN_VOICE_CLONE_GROUP_ID,
  isQwenCatalogVoice,
  isQwenVoiceCloneModel,
  isVoiceCloneGroupId,
  TTS_PROVIDERS,
} from '@/lib/audio/constants';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ServerProviderEntry {
  apiKey: string;
  baseUrl?: string;
  models?: string[];
  proxy?: string;
  /** Aliyun AccessKey ID (AliDocMind — uses AK/SK instead of a single apiKey). */
  accessKeyId?: string;
  /** Aliyun AccessKey Secret (AliDocMind). */
  accessKeySecret?: string;
}

export interface ServerConfig {
  providers: Record<string, ServerProviderEntry>;
  tts: Record<string, ServerProviderEntry>;
  asr: Record<string, ServerProviderEntry>;
  pdf: Record<string, ServerProviderEntry>;
  webSearch: Record<string, ServerProviderEntry>;
  /** Provider IDs the operator force-disabled per capability section (server precedence). */
  disabled: Record<CapabilitySection, Set<string>>;
}

// ---------------------------------------------------------------------------
// Env-var prefix mappings
// ---------------------------------------------------------------------------

const TTS_ENV_MAP: Record<string, string> = {
  TTS_OPENAI: 'openai-tts',
  TTS_AZURE: 'azure-tts',
  TTS_GLM: 'glm-tts',
  TTS_QWEN: 'qwen-tts',
  TTS_VOXCPM: 'voxcpm-tts',
  TTS_DOUBAO: 'doubao-tts',
  TTS_ELEVENLABS: 'elevenlabs-tts',
  TTS_MINIMAX: 'minimax-tts',
  TTS_XIAOMI: 'xiaomi-tts',
  TTS_DEEPSEEK: 'deepseek-tts',
  TTS_GOOGLE: 'google-tts',
  TTS_LEMONADE: 'lemonade-tts',
};

const ASR_ENV_MAP: Record<string, string> = {
  ASR_OPENAI: 'openai-whisper',
  ASR_QWEN: 'qwen-asr',
  ASR_AZURE: 'azure-asr',
  ASR_FUNASR: 'funasr-asr',
  ASR_LEMONADE: 'lemonade-asr',
  ASR_XIAOMI: 'xiaomi-asr',
  ASR_DEEPSEEK: 'deepseek-asr',
};

const WEB_SEARCH_ENV_MAP: Record<string, string> = {
  TAVILY: 'tavily',
  EXA: 'exa',
  FIRECRAWL: 'firecrawl',
  ...Object.fromEntries(
    Object.values(WEB_SEARCH_PROVIDERS).flatMap(({ id, legacyEnvPrefix }) =>
      legacyEnvPrefix ? [[legacyEnvPrefix, id] as const] : [],
    ),
  ),
  BOCHA: 'bocha',
  BRAVE: 'brave',
  BAIDU: 'baidu',
  SEARXNG: 'searxng',
};

// ---------------------------------------------------------------------------
// Force-disable maps
// ---------------------------------------------------------------------------

/**
 * Capability sections that support the operator force-off switch
 * (`<CAP>_<PREFIX>_ENABLED=false`). LLM and PDF are intentionally not included:
 * their enablement stays purely credential-driven.
 */
type CapabilitySection = 'tts' | 'asr' | 'webSearch';

/**
 * Env prefixes of the operator force-off switch, per capability: the supported
 * way to turn one built-in provider off for the whole deployment, whoever
 * assigns it (#665). Built from the per-section env maps plus the client-only
 * keyless providers that have no credential env (browser-native).
 * `<PREFIX>_ENABLED=false` disables the provider; an unset or empty value turns
 * nothing off by itself, and the switch never force-enables a provider. Read
 * once per process, so a change applies on restart.
 */
const DISABLE_ENV_MAPS: Record<CapabilitySection, Record<string, string>> = {
  tts: {
    ...TTS_ENV_MAP,
    TTS_BROWSER_NATIVE: 'browser-native-tts',
  },
  asr: {
    ...ASR_ENV_MAP,
    ASR_BROWSER_NATIVE: 'browser-native',
  },
  webSearch: {
    ...WEB_SEARCH_ENV_MAP,
    WEB_SEARCH_KIMI: 'kimi',
    WEB_SEARCH_DEEPSEEK: 'deepseek',
  },
};

// ---------------------------------------------------------------------------
// Env-var helpers
// ---------------------------------------------------------------------------

/** Parse a boolean-ish env value. Falsey words ⇒ false; anything else ⇒ true. */
function parseBooleanEnv(raw: string): boolean {
  return !/^(false|0|no|off)$/i.test(raw.trim());
}

/**
 * Collect provider IDs the operator force-disabled per capability section: the
 * `<CAP>_<PREFIX>_ENABLED` switches. Unset / empty values are "no opinion". The
 * `_ENABLED` vars can only disable; they never create or force-enable a
 * provider entry.
 */
function collectDisabledProviders(): Record<CapabilitySection, Set<string>> {
  const disabled: Record<CapabilitySection, Set<string>> = {
    tts: new Set<string>(),
    asr: new Set<string>(),
    webSearch: new Set<string>(),
  };
  for (const section of Object.keys(DISABLE_ENV_MAPS) as CapabilitySection[]) {
    for (const [prefix, providerId] of Object.entries(DISABLE_ENV_MAPS[section])) {
      const raw = process.env[`${prefix}_ENABLED`];
      // Treat unset / empty (e.g. a blank CI-templated value) as "no opinion".
      if (raw === undefined || raw.trim() === '') continue;
      if (!parseBooleanEnv(raw)) disabled[section].add(providerId);
    }
  }
  return disabled;
}

// ---------------------------------------------------------------------------
// Module-level cache (process singleton)
// ---------------------------------------------------------------------------

let config: ServerConfig | undefined;

function getConfig(): ServerConfig {
  return (config ??= {
    providers: {},
    tts: {},
    asr: {},
    pdf: {},
    webSearch: {},
    disabled: collectDisabledProviders(),
  });
}

// ---------------------------------------------------------------------------
// Managed-provider resolution
//
// A provider is "server-managed" iff the operator configured it (an entry is
// present in the server config). Managed providers are admin-owned and NOT
// overridable from the client: the server key and base URL are authoritative
// and any client-sent key/baseUrl is ignored. Unmanaged providers (the user's
// own custom credentials) resolve purely from the client value. This single
// rule removes the tri-state where a client base URL could partially override
// server config (the bug class #533 patched route-by-route).
// ---------------------------------------------------------------------------

type ProviderSection = 'providers' | 'tts' | 'asr' | 'pdf' | 'webSearch';

/**
 * The operator's entry for a provider, or undefined. Provider ids come from
 * requests, so only the section's own keys count: an id such as `constructor`
 * or `__proto__` must not resolve to an inherited object property.
 */
function serverEntry(
  section: ProviderSection,
  providerId: string,
): ServerProviderEntry | undefined {
  const entries = getConfig()[section];
  return Object.hasOwn(entries, providerId) ? entries[providerId] : undefined;
}

/** Whether the operator force-disabled this provider in the given capability section (server precedence). */
export function isServerProviderDisabled(section: CapabilitySection, providerId: string): boolean {
  return getConfig().disabled[section].has(providerId);
}

/**
 * Enabled-provider resolver: the provider IDs of a capability listing that
 * this deployment actually serves — present in the listing and not
 * force-disabled (`{ disabled: true }`, #665). The provider-config API
 * deliberately includes force-disabled providers so admin surfaces can show
 * them; every capability consumer (agent tool selectors and gates, server
 * default resolution) must resolve enabledness through this — disable wins.
 */
export function enabledProviderIds<T extends { disabled?: boolean }>(
  listing: Record<string, T>,
): string[] {
  return Object.keys(listing).filter((id) => !listing[id]?.disabled);
}

function resolveSectionApiKey(
  section: ProviderSection,
  providerId: string,
  clientKey?: string,
): string {
  const entry = serverEntry(section, providerId);
  if (entry) return entry.apiKey || ''; // managed: server key is authoritative
  return clientKey || ''; // unmanaged: client-supplied key only
}

function resolveSectionBaseUrl(
  section: ProviderSection,
  providerId: string,
  clientBaseUrl?: string,
): string | undefined {
  const entry = serverEntry(section, providerId);
  if (entry) return entry.baseUrl; // managed: server base URL is authoritative
  return clientBaseUrl; // unmanaged: client-supplied base URL only
}

// ---------------------------------------------------------------------------
// Public API — TTS
// ---------------------------------------------------------------------------

/**
 * Returns TTS providers the client must know about: server-managed providers
 * (presence = managed flag, no base URLs) plus operator force-disabled
 * providers (`{ disabled: true }`). A force-disabled provider is reported as
 * disabled even when it is otherwise configured — disable wins (#665).
 */
export function getServerTTSProviders(): Record<string, { disabled?: boolean }> {
  const cfg = getConfig();
  const result: Record<string, { disabled?: boolean }> = {};
  for (const id of Object.keys(cfg.tts)) result[id] = {};
  for (const id of cfg.disabled.tts) result[id] = { disabled: true };
  return result;
}

/**
 * TTS providers this deployment actually serves: present in server config and
 * not force-disabled. Browser-native voices are excluded (no static voice list
 * and no server-side synthesis without a configured backend).
 */
export function enabledServerTTSProviderIds(): string[] {
  return Object.entries(getServerTTSProviders())
    .filter(([id, info]) => id !== 'browser-native-tts' && !info.disabled)
    .map(([id]) => id);
}

/** Whether the operator force-disabled this TTS provider (server precedence, #665). */
export function isServerTTSProviderDisabled(providerId: string): boolean {
  return isServerProviderDisabled('tts', providerId);
}

/** Resolve the server-only Qwen VC model override without exposing env values to clients. */
export function resolveQwenVoiceCloneModel(): string {
  const configured = process.env.TTS_QWEN_VOICE_CLONE_MODEL?.trim();
  return !configured || configured === QWEN_VOICE_CLONE_GROUP_ID
    ? DEFAULT_QWEN_VOICE_CLONE_TARGET
    : configured;
}

export class TTSModelNotAllowedError extends Error {
  readonly code = 'INVALID_REQUEST';
  readonly httpStatus = 400;

  constructor(providerId: string, modelId: string) {
    super(`Model "${modelId}" is not allowed for provider "${providerId}"`);
    this.name = 'TTSModelNotAllowedError';
  }
}

/**
 * The TTS model of a configured slot: its own model, with only the voice
 * compatibility rules of `resolveTTSModel` applied (a cloned voice speaks
 * through the clone model, a catalog voice never does). Legacy server pins do
 * not apply.
 */
export function slotTTSModel(
  providerId: string,
  modelId: string | undefined,
  voiceId?: string,
  configuredVoices?: readonly { id: string }[],
): string | undefined {
  return ttsModelFor(providerId, [], modelId, voiceId, configuredVoices);
}

/** Resolve a TTS model authorized by the deployment, or the BYOK client's choice. */
export function resolveTTSModel(
  providerId: string,
  clientModel?: string,
  voiceId?: string,
  configuredVoices?: readonly { id: string }[],
): string | undefined {
  // Saved clone groups do not name upstream models. Resolve those before authorization;
  // explicit model requests and the final wire model both still need authorization.
  const requestedModel = isVoiceCloneGroupId(providerId, clientModel?.trim())
    ? ttsModelFor(providerId, [], clientModel?.trim(), voiceId, configuredVoices)
    : clientModel;
  const requested = resolveManagedMediaModel('tts', providerId, requestedModel);
  const model = ttsModelFor(providerId, [], requested, voiceId, configuredVoices);
  // Voice compatibility may change the wire model; it still needs authorization.
  return resolveManagedMediaModel('tts', providerId, model);
}

function ttsModelFor(
  providerId: string,
  pinnedModels: string[],
  clientModel?: string,
  voiceId?: string,
  configuredVoices?: readonly { id: string }[],
): string | undefined {
  if (providerId === 'qwen-tts') {
    const vcModel = resolveQwenVoiceCloneModel();
    const requestedIsVCSentinel = !!clientModel && isQwenVoiceCloneModel(clientModel, vcModel);
    const normalizedClientModel = requestedIsVCSentinel ? vcModel : clientModel;
    const allowedModels = new Set([...pinnedModels, vcModel]);

    if (
      pinnedModels.length > 0 &&
      normalizedClientModel &&
      !allowedModels.has(normalizedClientModel)
    ) {
      throw new TTSModelNotAllowedError(providerId, normalizedClientModel);
    }

    if (voiceId) {
      if (!isQwenCatalogVoice(voiceId, configuredVoices)) return vcModel;
      const pinnedCatalogModel = pinnedModels.find((model) => model !== vcModel);
      if (pinnedModels.length > 0 && !pinnedCatalogModel) {
        throw new TTSModelNotAllowedError(providerId, TTS_PROVIDERS['qwen-tts'].defaultModelId);
      }
      // Self-heal persisted VC-model + catalog-voice wedges. Prefer the first
      // operator-pinned non-VC model, otherwise the catalog default.
      if (normalizedClientModel === vcModel) {
        return pinnedCatalogModel || TTS_PROVIDERS['qwen-tts'].defaultModelId;
      }
    }

    if (normalizedClientModel) return normalizedClientModel;
    if (pinnedModels.length > 0) return pinnedModels[0];
    return undefined;
  }

  if (pinnedModels.length > 0) return pinnedModels[0];
  return clientModel;
}

// ---------------------------------------------------------------------------
// Public API — ASR
// ---------------------------------------------------------------------------

/**
 * Returns ASR providers the client must know about: server-managed providers
 * (presence = managed flag) plus operator force-disabled providers
 * (`{ disabled: true }`), mirroring the TTS listing — disable wins (#665).
 */
export function getServerASRProviders(): Record<string, { disabled?: boolean }> {
  const cfg = getConfig();
  const result: Record<string, { disabled?: boolean }> = {};
  for (const id of Object.keys(cfg.asr)) result[id] = {};
  for (const id of cfg.disabled.asr) result[id] = { disabled: true };
  return result;
}

// ---------------------------------------------------------------------------
// Public API — PDF
// ---------------------------------------------------------------------------

/** Returns server-configured PDF providers (managed flag only, no base URLs). */
export function getServerPDFProviders(): Record<string, Record<string, never>> {
  return Object.fromEntries(Object.keys(getConfig().pdf).map((id) => [id, {}]));
}

export function resolvePDFApiKey(providerId: string, clientKey?: string): string {
  return resolveSectionApiKey('pdf', providerId, clientKey);
}

export function resolvePDFBaseUrl(providerId: string, clientBaseUrl?: string): string | undefined {
  return resolveSectionBaseUrl('pdf', providerId, clientBaseUrl);
}

// ---------------------------------------------------------------------------
// Public API — Web Search
// ---------------------------------------------------------------------------

/**
 * Returns web-search providers the client must know about: server-managed
 * providers (presence = managed flag) plus operator force-disabled providers
 * (`{ disabled: true }`), mirroring the TTS listing — disable wins (#665).
 */
export function getServerWebSearchProviders(): Record<string, { disabled?: boolean }> {
  const cfg = getConfig();
  const result: Record<string, { disabled?: boolean }> = {};
  for (const id of Object.keys(cfg.webSearch)) result[id] = {};
  for (const id of cfg.disabled.webSearch) result[id] = { disabled: true };
  return result;
}

/**
 * Opt-in concurrency for parallel scene-content generation (#572).
 *
 * Returns the server-configured `PARALLEL_SCENE_CONCURRENCY`, clamped to
 * [0, 10]. `0` (the default) means the client keeps the original serial
 * generation loop; a value `> 1` enables the hybrid two-phase path. Kept
 * server-side because many deployments use API keys with low per-key
 * concurrency quotas, where a bursty default would surface as 429s.
 */
export function getParallelSceneConcurrency(): number {
  const raw = Number.parseInt(process.env.PARALLEL_SCENE_CONCURRENCY ?? '', 10);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, 10);
}

/** Legacy media requests may use only this deployment's capability models. */
function resolveManagedMediaModel(
  section: 'tts' | 'asr' | 'webSearch',
  providerId: string,
  clientModel?: string,
): string | undefined {
  clientModel = clientModel?.trim() || undefined;
  const entry = serverEntry(section, providerId);
  const id = presetIdFor(section as SlotCapability, providerId);
  if (!entry?.apiKey || !selectsUpstreamModel(id, section)) return clientModel;
  const deployment = deploymentConfig();
  if (!deployment.legacy) throw new ModelAuthorizationError();
  const config = deployment.layer?.config;
  const model = clientModel ?? deploymentAuthorizedModels(config, id, section)[0];
  if (model !== undefined) assertDeploymentModelAuthorized(config, id, model, section);
  else if (clientModel !== undefined || deploymentDefaultModel(id, section))
    throw new ModelAuthorizationError();
  return model;
}
