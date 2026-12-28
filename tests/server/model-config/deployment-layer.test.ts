import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('says nothing about old provider variables or a server-providers.yml left over', () => {
    vi.stubEnv('OPENAI_API_KEY', 'operator-secret');
    vi.stubEnv('DEFAULT_MODEL', 'openai:gpt-5.6');
    vi.stubEnv('ALIDOCMIND_BASE_URL', 'https://example.com');
    fs.writeFileSync(
      path.join(dir, 'server-providers.yml'),
      'tts:\n  qwen-tts:\n    enabled: false\n',
    );
    expect(loadDeploymentLayer()).toEqual({ layer: null, legacy: false, notices: [] });
  });
  it('accepts an env variable referenced by openmaic.yml', () => {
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
    expect(notices).toEqual([]);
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
