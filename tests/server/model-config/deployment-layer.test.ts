import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_MIGRATION_NOTICE, PROVIDER_MIGRATION_URL } from '@/lib/config/provider-migration';
import { deprecatedProviderSettings } from '@/lib/server/provider-config';
import { loadDeploymentLayer } from '@/lib/server/model-config/deployment-layer';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmaic-deployment-layer-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  for (const name of [
    'OPENMAIC_CONFIG',
    'ANTHROPIC_BASE_URL',
    'DEFAULT_MODEL',
    'MODEL_ROUTES',
    'MODEL_FALLBACK',
    'WEB_SEARCH_KIMI_ENABLED',
    'WEB_SEARCH_DEEPSEEK_ENABLED',
    'JINA_API_KEY',
    'JINA_BASE_URL',
    'JINA_MODELS',
    'JINA_ENABLED',
    'VIDEO_VEO_API_KEY',
    'VIDEO_VEO_BASE_URL',
    'VIDEO_VEO_MODELS',
  ]) {
    vi.stubEnv(name, '');
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('loadDeploymentLayer', () => {
  it('has no layer when nothing is configured', () => {
    expect(loadDeploymentLayer()).toEqual({ layer: null, legacy: false, notices: [] });
  });

  it('does not report legacy settings for a stock .env.example', () => {
    const template = fs.readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(deprecatedProviderSettings(parseEnv(template), new Set())).toEqual([]);
  });

  it('reports deprecated setting names without configuring a model', () => {
    vi.stubEnv('OPENAI_API_KEY', 'operator-secret');
    vi.stubEnv('DEFAULT_MODEL', 'openai:gpt-5.6');
    vi.stubEnv('MODEL_ROUTES', 'legacy-routes');
    vi.stubEnv('MODEL_FALLBACK', 'legacy-fallback');
    fs.writeFileSync(path.join(dir, 'server-providers.yml'), 'not even valid YAML: [');
    const { layer, notices } = loadDeploymentLayer();
    expect(layer).toBeNull();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(
      'DEFAULT_MODEL, MODEL_FALLBACK, MODEL_ROUTES, OPENAI_API_KEY, server-providers.yml',
    );
    expect(notices[0]).toContain('#migrating-from-the-legacy-configuration');
    expect(notices[0]).not.toMatch(/operator-secret|legacy-routes|legacy-fallback/);
  });

  it('keeps an un-migrated force-off entry and logs each with the switch that replaces it', async () => {
    vi.stubEnv('TTS_QWEN_ENABLED', '');
    vi.stubEnv('SEARXNG_ENABLED', '');
    fs.writeFileSync(
      path.join(dir, 'server-providers.yml'),
      'tts:\n  qwen-tts: { enabled: false }\nweb-search:\n  searxng: { enabled: false }\n',
    );
    const { layer, notices } = loadDeploymentLayer();
    expect(layer).toBeNull();
    expect(notices).toEqual([
      `${PROVIDER_MIGRATION_NOTICE} server-providers.yml tts.qwen-tts.enabled: false. Set TTS_QWEN_ENABLED=false instead, then delete server-providers.yml once every entry in it is migrated; until then this entry still turns the provider off unless TTS_QWEN_ENABLED is set to a value that turns it on (non-empty and not false, 0, no or off). Migration: ${PROVIDER_MIGRATION_URL}`,
      `${PROVIDER_MIGRATION_NOTICE} server-providers.yml web-search.searxng.enabled: false. Set SEARXNG_ENABLED=false instead, then delete server-providers.yml once every entry in it is migrated; until then this entry still turns the provider off unless SEARXNG_ENABLED is set to a value that turns it on (non-empty and not false, 0, no or off). Migration: ${PROVIDER_MIGRATION_URL}`,
    ]);
    expect(PROVIDER_MIGRATION_URL).toContain('#migrating-from-the-legacy-configuration');
    // The entries still turn the providers off (the switch is read once per module load).
    vi.resetModules();
    const { isServerProviderDisabled } = await import('@/lib/server/provider-config');
    expect(isServerProviderDisabled('tts', 'qwen-tts')).toBe(true);
    expect(isServerProviderDisabled('webSearch', 'searxng')).toBe(true);
  });

  it('still logs a force-off entry that a matching switch overrides', () => {
    vi.stubEnv('TTS_QWEN_ENABLED', 'true');
    fs.writeFileSync(
      path.join(dir, 'server-providers.yml'),
      'tts:\n  qwen-tts: { enabled: false }\n',
    );
    const { notices } = loadDeploymentLayer();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('server-providers.yml tts.qwen-tts.enabled: false.');
    expect(notices[0]).toContain('Set TTS_QWEN_ENABLED=false instead');
  });

  it('logs a force-off entry that no switch replaces', async () => {
    fs.writeFileSync(
      path.join(dir, 'server-providers.yml'),
      'tts:\n  not-a-provider: { enabled: false }\n',
    );
    const { notices } = loadDeploymentLayer();
    expect(notices).toEqual([
      `${PROVIDER_MIGRATION_NOTICE} server-providers.yml tts.not-a-provider.enabled: false. No environment variable replaces it: not-a-provider is not a built-in tts provider with an off switch. It still applies until server-providers.yml is deleted. Migration: ${PROVIDER_MIGRATION_URL}`,
    ]);
    // It fails closed: the entry still applies.
    vi.resetModules();
    const { isServerProviderDisabled } = await import('@/lib/server/provider-config');
    expect(isServerProviderDisabled('tts', 'not-a-provider')).toBe(true);
  });

  it.each([
    'providers:\n  openai: { enabled: false }\n',
    'web-search:\n  searxng: { enabled: true }\n',
  ])('warns when server-providers.yml contains ignored settings (%s)', (yaml) => {
    fs.writeFileSync(path.join(dir, 'server-providers.yml'), yaml);
    const { layer, notices } = loadDeploymentLayer();
    expect(layer).toBeNull();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Deprecated provider settings detected: server-providers.yml.');
    expect(notices.join(' ')).not.toContain('.enabled: false');
  });

  it('reports ignored settings and the force-off entry of the same provider separately', () => {
    vi.stubEnv('TTS_QWEN_ENABLED', '');
    fs.writeFileSync(
      path.join(dir, 'server-providers.yml'),
      'tts:\n  qwen-tts: { enabled: false, apiKey: example-key }\n',
    );
    const { notices } = loadDeploymentLayer();
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain('Deprecated provider settings detected: server-providers.yml.');
    expect(notices[1]).toContain('server-providers.yml tts.qwen-tts.enabled: false.');
    expect(notices.join(' ')).not.toContain('example-key');
  });

  it('accepts an env variable referenced by openmaic.yml and warns about unused legacy settings', () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'operator-secret');
    vi.stubEnv('DEFAULT_MODEL', 'openai:gpt-5.6');
    fs.writeFileSync(
      path.join(dir, 'openmaic.yml'),
      [
        'providers:',
        '  or:',
        '    preset: openrouter',
        '    apiKey: ${OPENROUTER_API_KEY}',
        '    models: [deepseek/deepseek-v4-pro]',
        'slots:',
        '  llm: or:deepseek/deepseek-v4-pro',
      ].join('\n'),
    );
    const { layer, notices } = loadDeploymentLayer();
    expect(layer?.config.slots).toEqual({ llm: 'or:deepseek/deepseek-v4-pro' });
    expect(layer?.config.providers?.or?.apiKey).toBe('operator-secret');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('DEFAULT_MODEL');
    expect(notices[0]).not.toMatch(/OPENROUTER_API_KEY|operator-secret/);
  });

  it('refuses an old file whose chat names a removed vendor preset', () => {
    fs.writeFileSync(
      path.join(dir, 'openmaic.yml'),
      [
        'providers:',
        '  ds:',
        '    preset: deepseek',
        '    apiKey: k',
        'slots:',
        '  llm: ds:deepseek-v4-pro',
      ].join('\n'),
    );
    expect(() => loadDeploymentLayer()).toThrow(
      /slots\.llm: provider "ds" \(preset "deepseek"\) does not offer chat/,
    );
  });

  it('warns about a legacy AliDocMind endpoint unless the deployment references it', () => {
    vi.stubEnv('ALIDOCMIND_BASE_URL', 'https://example.com');
    const old = loadDeploymentLayer();
    expect(old.layer).toBeNull();
    expect(old.notices.join(' ')).toContain('ALIDOCMIND_BASE_URL');
    expect(old.notices.join(' ')).not.toContain('https://example.com');
    fs.writeFileSync(
      path.join(dir, 'openmaic.yml'),
      [
        'providers:',
        '  docs:',
        '    preset: alidocmind',
        '    baseUrl: ${ALIDOCMIND_BASE_URL}',
      ].join('\n'),
    );
    const migrated = loadDeploymentLayer();
    expect(migrated.layer?.config.providers?.docs.baseUrl).toBe('https://example.com');
    expect(migrated.notices.join(' ')).not.toContain('ALIDOCMIND_BASE_URL');
  });

  it('refuses an old file that names image or video presets and slots', () => {
    fs.writeFileSync(
      path.join(dir, 'openmaic.yml'),
      [
        'providers:',
        '  google-video:',
        '    preset: veo',
        '    apiKey: k',
        'slots:',
        '  video: google-video:veo-3.1-generate-preview',
        '',
      ].join('\n'),
    );
    expect(() => loadDeploymentLayer()).toThrow(/slots\.video: unknown slot/);
  });

  it('says nothing about image and video variables, which this build does not read', () => {
    vi.stubEnv('VIDEO_VEO_API_KEY', 'sk-veo');
    vi.stubEnv('IMAGE_SEEDREAM_API_KEY', 'sk-image');
    expect(loadDeploymentLayer()).toEqual({ layer: null, legacy: false, notices: [] });
  });

  it('does not mention the legacy configuration when there is none', () => {
    fs.writeFileSync(path.join(dir, 'custom.yml'), 'slots:\n  asr: null\n');
    vi.stubEnv('OPENMAIC_CONFIG', 'custom.yml');
    expect(loadDeploymentLayer()).toEqual({
      layer: { source: 'deployment', config: { slots: { asr: null } } },
      legacy: false,
      notices: [],
    });
  });
  it('names the YAML models key for every credentialed provider without a list', () => {
    fs.writeFileSync(
      path.join(dir, 'openmaic.yml'),
      `providers:
  chat:
    preset: openai
    apiKey: operator-chat
  speech:
    preset: openai-tts
    apiKey: operator-speech
  listed:
    preset: openai-whisper
    apiKey: operator-asr
    models: [whisper-1]
  keyless:
    preset: ollama
`,
    );
    const warnings = loadDeploymentLayer().notices;
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('providers.chat.models');
    expect(warnings[1]).toContain('providers.speech.models');
    expect(warnings.join('\n')).not.toContain('operator-chat');
  });
});
