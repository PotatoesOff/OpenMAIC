import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { ModelConfigFile } from '@/lib/server/model-config/openmaic-yml';

import { RECORDING, speechCall } from '../helpers/speech-call';

// Force-off route guards (#665): mirror the TTS contract — a server-disabled
// provider is rejected with 403 PROVIDER_DISABLED before any credential or
// generation logic runs, and a disabled provider is never picked as the
// server-side default.

const mocks = vi.hoisted(() => ({
  transcribeAudio: vi.fn(),
}));

vi.mock('@/lib/audio/asr-providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/audio/asr-providers')>();
  return { ...actual, transcribeAudio: mocks.transcribeAudio };
});

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const CAP_ENV_PREFIXES = [
  'ASR_OPENAI',
  'ASR_QWEN',
  'ASR_AZURE',
  'ASR_FUNASR',
  'ASR_LEMONADE',
  'ASR_BROWSER_NATIVE',
];

function clearCapabilityEnv() {
  for (const prefix of CAP_ENV_PREFIXES) {
    delete process.env[`${prefix}_API_KEY`];
    delete process.env[`${prefix}_BASE_URL`];
    delete process.env[`${prefix}_MODELS`];
    delete process.env[`${prefix}_ENABLED`];
  }
}

async function deployment(config: ModelConfigFile | null) {
  const { setDeploymentConfigForTests } = await import('@/lib/server/model-config/runtime');
  setDeploymentConfigForTests({
    layer: config && { source: 'deployment', config },
    legacy: false,
    notices: [],
  });
}

function jsonRequest(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('capability force-off route guards (#665)', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    clearCapabilityEnv();
    await deployment(null);
    mocks.transcribeAudio.mockReset().mockResolvedValue({ text: 'hello' });
  });

  describe('image and video', () => {
    it('rejects a retired header before anything is called', async () => {
      vi.stubEnv('ACCESS_CODE', '');
      const { proxy } = await import('@/proxy');
      const response = await proxy(
        jsonRequest(
          'http://localhost/api/generate/tts',
          { prompt: 'a cat' },
          {
            'x-image-provider': 'openai-image',
            'x-api-key': 'client-key',
          },
        ),
      );
      expect(response.status).toBe(400);
    });

    it('has no image or video check: AI image and video generation were removed', async () => {
      const { Value } = await import('typebox/value');
      const { CheckProviderBody } = await import('@/runtime/contract/schema/model-settings');
      expect(Value.Check(CheckProviderBody, { capability: 'chat' })).toBe(true);
      for (const capability of ['image', 'video']) {
        expect(Value.Check(CheckProviderBody, { capability }), capability).toBe(false);
      }
    });
  });

  describe('asr (transcription)', () => {
    it('fails loudly instead of guessing a vendor when no enabled ASR backend exists', async () => {
      vi.stubEnv('ASR_OPENAI_API_KEY', 'sk-asr');
      vi.stubEnv('ASR_OPENAI_ENABLED', 'false');

      // No enabled server backend must not fall through to a hardcoded vendor.
      const res = await speechCall('transcribe', { body: RECORDING });
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json).toMatchObject({ error: { code: 'MISSING_PROVIDER' } });
      expect(mocks.transcribeAudio).not.toHaveBeenCalled();
    });

    it('uses the configured server ASR backend', async () => {
      vi.stubEnv('ASR_OPENAI_API_KEY', 'sk-openai');
      vi.stubEnv('ASR_OPENAI_ENABLED', 'false');
      await deployment({
        providers: { speech: { preset: 'qwen-asr', apiKey: 'sk-qwen' } },
        slots: { asr: 'speech:qwen3-asr-flash' },
      });

      const res = await speechCall('transcribe', { body: RECORDING });

      expect(res.status).toBe(200);
      expect(mocks.transcribeAudio).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: 'qwen-asr', apiKey: 'sk-qwen' }),
        expect.any(File),
      );
    });
  });
});
