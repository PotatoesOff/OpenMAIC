/**
 * Preset ids (RFC #1701), as plain data: which preset a capability's registry
 * entry becomes. Client-safe (no registry imports), so the
 * browser settings import can name presets without loading provider code;
 * `provider-presets.ts` builds the presets from the same tables.
 */
import type { SlotCapability } from '@/lib/config/model-slots';

/**
 * Preset ids for registry entries whose own id is taken: web search entries
 * that share an id with a chat provider.
 */
export const PRESET_ID_OVERRIDES: Partial<Record<SlotCapability, Record<string, string>>> = {
  // Retired, but kept so a legacy setting of theirs is named by its own retired preset.
  webSearch: { minimax: 'minimax-search', doubao: 'doubao-search' },
};

/** The preset of a capability's built-in registry entry. */
export function presetIdFor(capability: SlotCapability, registryId: string): string {
  return PRESET_ID_OVERRIDES[capability]?.[registryId] ?? registryId;
}

const IMAGE_GENERATION_REMOVED =
  'AI image generation was removed from this build; slides use uploaded images and material images instead';
const VIDEO_GENERATION_REMOVED = 'AI video generation was removed from this build';
const VENDOR_CHAT_REMOVED =
  "chat goes only to OpenAI-compatible endpoints in this build; reach this vendor's models through OpenRouter or another OpenAI-compatible endpoint";
const PLAN_REMOVED =
  'plan sign-ins were removed from this build; use an API key with OpenRouter or another OpenAI-compatible endpoint';
const VENDOR_CHAT_PRESETS = [
  'azure',
  'atlascloud',
  'anthropic',
  'bedrock',
  'google',
  'glm',
  'qwen',
  'minimax',
  'siliconflow',
  'doubao',
  'grok',
  'tencent-hunyuan',
  'xiaomi',
];
const PLAN_PRESETS = [
  'chatgpt-plan',
  'olive',
  'tokendance',
  'minimax-intl',
  'volcengine-ark',
  'xiaomi-token-plan',
  'xiaomi-intl',
  'kimi-coding-plan',
  'kimi-intl',
  'deepseek-token-plan',
];

/**
 * Presets earlier versions offered and this build no longer has, with why
 * they were removed and the environment prefix the legacy variables used. A
 * configuration that still declares a provider with one of them keeps
 * loading: the provider resolves nothing, and the slots that named it follow
 * their parents again (see retiredProviderIds in resolve-slot.ts).
 */
export const RETIRED_PRESETS: Readonly<Record<string, { reason: string; envPrefix?: string }>> = {
  veo: {
    reason:
      'the Veo video provider was removed because Google shut down its Veo 3.1 preview models on October 22, 2026',
    envPrefix: 'VIDEO_VEO',
  },
  seedream: {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_SEEDREAM',
  },
  'openai-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_OPENAI',
  },
  'qwen-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_QWEN_IMAGE',
  },
  'nano-banana': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_NANO_BANANA',
  },
  'minimax-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_MINIMAX',
  },
  'grok-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_GROK',
  },
  'glm-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_GLM',
  },
  'comfyui-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_COMFYUI',
  },
  'lemonade-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_LEMONADE',
  },
  'openrouter-image': {
    reason: IMAGE_GENERATION_REMOVED,
    envPrefix: 'IMAGE_OPENROUTER',
  },
  'openai-compatible-image': {
    reason: IMAGE_GENERATION_REMOVED,
  },
  seedance: {
    reason: VIDEO_GENERATION_REMOVED,
    envPrefix: 'VIDEO_SEEDANCE',
  },
  kling: {
    reason: VIDEO_GENERATION_REMOVED,
    envPrefix: 'VIDEO_KLING',
  },
  'minimax-video': {
    reason: VIDEO_GENERATION_REMOVED,
    envPrefix: 'VIDEO_MINIMAX',
  },
  'grok-video': {
    reason: VIDEO_GENERATION_REMOVED,
    envPrefix: 'VIDEO_GROK',
  },
  happyhorse: {
    reason: VIDEO_GENERATION_REMOVED,
    envPrefix: 'VIDEO_HAPPYHORSE',
  },
  'olive-video': {
    reason: VIDEO_GENERATION_REMOVED,
  },
  'openrouter-video': {
    reason: VIDEO_GENERATION_REMOVED,
    envPrefix: 'VIDEO_OPENROUTER',
  },
  ...Object.fromEntries(VENDOR_CHAT_PRESETS.map((id) => [id, { reason: VENDOR_CHAT_REMOVED }])),
  ...Object.fromEntries(PLAN_PRESETS.map((id) => [id, { reason: PLAN_REMOVED }])),
  claude: {
    reason: 'Claude web search was removed with direct Anthropic chat',
    envPrefix: 'WEB_SEARCH_CLAUDE',
  },
  'minimax-search': {
    reason: 'MiniMax web search needed a MiniMax coding plan, which this build no longer has',
    envPrefix: 'WEB_SEARCH_MINIMAX',
  },
  'doubao-search': {
    reason: 'Doubao web search needed a Volcengine Agent Plan, which this build no longer has',
    envPrefix: 'WEB_SEARCH_DOUBAO',
  },
  'olive-tts': { reason: PLAN_REMOVED },
  'olive-document': { reason: PLAN_REMOVED },
};

/**
 * Chat registry ids earlier versions had that this build no longer calls
 * directly, though a preset of the same id may remain for another capability
 * (DeepSeek and Kimi stay for web search and fetch).
 */
const REMOVED_CHAT_REGISTRY_IDS = new Set([...VENDOR_CHAT_PRESETS, 'deepseek', 'kimi']);

/** Why a legacy chat entry is not carried over, when its registry id is one this build removed. */
export function removedChatReason(registryId: string): string | undefined {
  return REMOVED_CHAT_REGISTRY_IDS.has(registryId) ? VENDOR_CHAT_REMOVED : undefined;
}

/** Why a preset was removed, when it is one this build retired. */
export function retiredPresetReason(presetId: string): string | undefined {
  return Object.hasOwn(RETIRED_PRESETS, presetId) ? RETIRED_PRESETS[presetId].reason : undefined;
}
