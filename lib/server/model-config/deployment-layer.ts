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

export function loadDeploymentLayer(): DeploymentLayer {
  const loaded = loadModelConfigFile(process.env);
  const notices: string[] = [];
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
