import { PROVIDER_MIGRATION_NOTICE, PROVIDER_MIGRATION_URL } from '@/lib/config/provider-migration';
import { deprecatedProviderSettings, legacyForceOffSettings } from '@/lib/server/provider-config';
import {
  sandboxConfigurationSchema,
  legacySandboxConfiguration,
} from '@/lib/sandbox/config-schema';
import { ModelConfigError } from './openmaic-yml';
import { loadModelConfigFile } from '@/lib/server/model-config/openmaic-yml';
import { usesServerCredentials, selectsUpstreamModel } from './model-authorization';
import { getProviderPreset } from '@/lib/config/provider-presets';
import type { SlotCapability } from '@/lib/config/model-slots';
import type { ModelConfigLayer } from '@/lib/server/model-config/resolve-slot';

export interface DeploymentLayer {
  /** Providers, server defaults and locks: openmaic.yml, or the legacy configuration. */
  layer: ModelConfigLayer | null;
  /**
   * The layer came from legacy environment settings rather than a YAML file.
   * In production the remaining translation only supplies sandbox settings.
   */
  legacy: boolean;
  /** How the layer was built, and what did not carry over. */
  notices: string[];
}

/**
 * One startup notice per `enabled: false` entry still left in the retired
 * server-providers.yml. The entry keeps applying until the file is deleted, so
 * the notice names the switch that replaces it. The migration prefix makes the
 * startup log print it at error level.
 */
function legacyForceOffNotices(): string[] {
  return legacyForceOffSettings().map(({ section, id, setting, replacement }) =>
    replacement
      ? `${PROVIDER_MIGRATION_NOTICE} server-providers.yml ${setting}. Set ${replacement}=false instead, then delete server-providers.yml once every entry in it is migrated; until then this entry still turns the provider off unless ${replacement} is set to a value that turns it on (non-empty and not false, 0, no or off). Migration: ${PROVIDER_MIGRATION_URL}`
      : `${PROVIDER_MIGRATION_NOTICE} server-providers.yml ${setting}. No environment variable replaces it: ${id} is not a built-in ${section} provider with an off switch. It still applies until server-providers.yml is deleted. Migration: ${PROVIDER_MIGRATION_URL}`,
  );
}

export function loadDeploymentLayer(): DeploymentLayer {
  const referencedEnv = new Set<string>();
  const env = new Proxy(process.env, {
    get(target, name) {
      if (typeof name === 'string') referencedEnv.add(name);
      return Reflect.get(target, name);
    },
  });
  const loaded = loadModelConfigFile(env);
  const deprecated = deprecatedProviderSettings(process.env, referencedEnv);
  const notices = [
    ...(deprecated.length
      ? [
          `${PROVIDER_MIGRATION_NOTICE} ${deprecated.join(', ')}. Provider configuration comes from openmaic.yml or Model Settings. Migration: ${PROVIDER_MIGRATION_URL}`,
        ]
      : []),
    ...legacyForceOffNotices(),
  ];
  if (loaded) {
    const file = loaded;
    validateSandboxSdkEnvironment(file.sandbox?.enabled);
    return {
      layer: { source: 'deployment', config: file },
      legacy: false,
      notices: [
        ...notices,
        ...Object.entries(file.providers ?? {})
          .filter(
            ([, provider]) =>
              usesServerCredentials(provider) &&
              Object.keys(getProviderPreset(provider.preset)?.capabilities ?? {}).some(
                (capability) => selectsUpstreamModel(provider.preset, capability as SlotCapability),
              ) &&
              !provider.models?.length,
          )
          .map(
            ([id]) =>
              `Server-managed provider "${id}" has no explicit model list. Set openmaic.yml providers.${id}.models; only default/fallback models are usable.`,
          ),
      ],
    };
  }
  const legacySandbox = legacySandboxConfiguration(process.env);
  if (legacySandbox) {
    const parsed = sandboxConfigurationSchema.safeParse(legacySandbox);
    if (!parsed.success)
      throw new ModelConfigError(
        'legacy environment',
        parsed.error.issues.map((issue) => `sandbox.${issue.path.join('.')}: ${issue.message}`),
      );
    validateSandboxSdkEnvironment(parsed.data.enabled);
    return {
      layer: { source: 'deployment', config: { sandbox: parsed.data } },
      legacy: true,
      notices,
    };
  }
  return { layer: null, legacy: false, notices };
}

function validateSandboxSdkEnvironment(enabled?: boolean) {
  if (!enabled) return;
  for (const name of ['E2B_SANDBOX_URL', 'E2B_ACCESS_TOKEN']) {
    if (process.env[name])
      throw new ModelConfigError('environment', [
        `${name}: unset this SDK override; configure sandbox.apiUrl and sandbox.domain instead`,
      ]);
  }
}
