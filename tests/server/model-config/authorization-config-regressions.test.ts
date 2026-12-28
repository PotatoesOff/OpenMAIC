import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-authorization-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  for (const key of [
    'DATABASE_URL',
    'OPENMAIC_CONFIG',
    'DEFAULT_MODEL',
    'MODEL_FALLBACK',
    'MODEL_ROUTES',
    'OLLAMA_API_KEY',
    'OLLAMA_BASE_URL',
    'TAVILY_API_KEY',
    'PDF_MINERU_CLOUD_API_KEY',
    'WEB_SEARCH_CLAUDE_API_KEY',
    'TTS_AZURE_API_KEY',
    'ASR_AZURE_API_KEY',
  ])
    vi.stubEnv(key, '');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});
it('normalizes YAML model lists, defaults and fallbacks before authorization and SDK construction', async () => {
  const { parseModelConfig } = await import('@/lib/server/model-config/openmaic-yml');
  const config = parseModelConfig(`providers:
  chat:
    preset: openai
    apiKey: server-key
    models: [" allowed "]
slots:
  llm:
    model: "chat: allowed "
    fallback: "chat: fallback "
`);
  expect(config.providers?.chat.models).toEqual(['allowed']);
  expect(config.slots?.llm).toEqual({ model: 'chat:allowed', fallback: 'chat:fallback' });
  expect(() =>
    parseModelConfig('providers:\n  chat:\n    preset: openai\n    models: [" "]'),
  ).toThrow(/providers.chat.models.0/);
  expect(() => parseModelConfig('slots:\n  llm: "chat: "')).toThrow(/model id must not be blank/);
});
it.each(['ollama', 'lemonade', 'openai-compatible'])(
  'keyless YAML %s retains arbitrary assignments and picker models',
  async (preset) => {
    const { parseModelConfig } = await import('@/lib/server/model-config/openmaic-yml');
    const config = parseModelConfig(
      `providers:\n  local:\n    preset: ${preset}\n    baseUrl: http://localhost:11434\n`,
    );
    const { resolveSlot } = await import('@/lib/server/model-config/resolve-slot');
    const layers = [
      { source: 'deployment' as const, config },
      { source: 'workspace' as const, config: { slots: { llm: 'local:custom-model' } } },
    ];
    expect(resolveSlot('course.content', layers)).toMatchObject({ modelId: 'custom-model' });
    const runtime = await import('@/lib/server/model-config/runtime');
    runtime.setDeploymentConfigForTests({ layer: layers[0], legacy: false, notices: [] });
    const { modelSettingsView } = await import('@/lib/server/model-config/settings');
    const view = modelSettingsView(null);
    const { PROVIDER_PRESETS } = await import('@/lib/config/provider-presets');
    const { presetModels } = await import('@/lib/config/provider-presets');
    expect(view.providers[0].capabilities.chat?.models).toEqual(
      preset === 'openai-compatible'
        ? []
        : presetModels(PROVIDER_PRESETS.find((p) => p.id === preset)!, 'chat'),
    );
  },
);
it('startup warns only for credentialed model selection in YAML and legacy configuration', async () => {
  const { loadDeploymentLayer } = await import('@/lib/server/model-config/deployment-layer');
  fs.writeFileSync(
    path.join(dir, 'openmaic.yml'),
    `providers:
  parser:
    preset: mineru-cloud
    apiKey: key
  search:
    preset: tavily
    apiKey: key
  chat:
    preset: openai
    apiKey: key
  local:
    preset: ollama
  voice:
    preset: azure-tts
    apiKey: key
  speech:
    preset: azure-asr
    apiKey: key
`,
  );
  expect(loadDeploymentLayer().notices.filter((n) => n.includes('no explicit model list'))).toEqual(
    [expect.stringContaining('providers.chat.models')],
  );
  fs.unlinkSync(path.join(dir, 'openmaic.yml'));
  vi.stubEnv('WEB_SEARCH_CLAUDE_API_KEY', 'legacy-key');
  const { layer, notices } = loadDeploymentLayer();
  expect(layer).toBeNull();
  expect(notices).toContainEqual(
    expect.stringContaining('WEB_SEARCH_CLAUDE_* is set but no longer used'),
  );
  expect(notices.join(' ')).not.toContain('legacy-key');
});
