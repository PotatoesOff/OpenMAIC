/**
 * Preset ids (RFC #1701), as plain data: which preset a capability's registry
 * entry becomes. Client-safe (no registry imports), so the
 * browser settings import can name presets without loading provider code;
 * `provider-presets.ts` builds the presets from the same tables.
 */
import type { SlotCapability } from '@/lib/config/model-slots';

/**
 * Preset ids for registry entries whose own id is taken. None today: every
 * built-in registry entry's preset has its registry id.
 */
export const PRESET_ID_OVERRIDES: Partial<Record<SlotCapability, Record<string, string>>> = {};

/** The preset of a capability's built-in registry entry. */
export function presetIdFor(capability: SlotCapability, registryId: string): string {
  return PRESET_ID_OVERRIDES[capability]?.[registryId] ?? registryId;
}
