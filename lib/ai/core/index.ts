/**
 * OpenMAIC's model-call layer: `generateText`, `streamText`, tools, and the
 * model interface pi-ai's adapter implements (lib/ai/pi/language-model.ts).
 *
 * It replaces the AI SDK, keeping only what the code used, with the same
 * names and shapes so the call sites stay as they were.
 */
export * from './provider';
export * from './types';
export { tool, jsonSchema, asSchema } from './tool';
export { generateText, type GenerateTextParams } from './generate-text';
export { streamText, type StreamTextParams } from './stream-text';
export { stepCountIs, hasToolCall } from './steps';
export { wrapLanguageModel, type LanguageModelMiddleware } from './wrap';
