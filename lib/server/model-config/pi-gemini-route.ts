/** The one Google compatible route known to be unsuitable for Pi tool calling. */
export function isPiGeminiCompatibleRoute(
  providerType: string | undefined,
  baseUrl: string | undefined,
): boolean {
  if (providerType !== 'openai' || !baseUrl) return false;
  try {
    const url = new URL(baseUrl);
    return (
      url.hostname === 'generativelanguage.googleapis.com' &&
      (url.pathname === '/v1beta/openai' || url.pathname === '/v1beta/openai/')
    );
  } catch {
    return false;
  }
}

export class PiGeminiNativeRequiredError extends Error {
  constructor() {
    super(
      "Gemini's OpenAI-compatible endpoint cannot run classroom interaction. Reach Gemini through OpenRouter instead: add OpenRouter in Settings → Model Services and select it for Classroom Interaction in Course Model Config, or contact your administrator if this configuration is managed.",
    );
    this.name = 'PiGeminiNativeRequiredError';
  }
}
