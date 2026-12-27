/**
 * The `compat` setting of a chat provider: pi-ai's own description of how an
 * OpenAI-compatible server differs from OpenAI's API (`openai-completions`
 * compat). Validated against pi-ai's schema, so a key it does not know, or a
 * value of the wrong kind, is refused by name. pi-ai documents each key; it
 * auto-detects the rest from the base URL.
 */
import { OpenAICompletionsCompatSchema } from '@earendil-works/pi-ai/providers/compat-schema';
import { z } from 'zod';

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
};

const SCHEMA = OpenAICompletionsCompatSchema as unknown as JsonSchema;
const KEYS = Object.keys(SCHEMA.properties ?? {});

function fits(schema: JsonSchema, value: unknown): boolean {
  if (schema.anyOf) return schema.anyOf.some((option) => fits(option, value));
  if ('const' in schema) return value === schema.const;
  if (schema.enum) return schema.enum.includes(value);
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (!types.length) return true;
  return types.some((type) => {
    switch (type) {
      case 'boolean':
        return typeof value === 'boolean';
      case 'string':
        return typeof value === 'string';
      case 'number':
        return typeof value === 'number' && Number.isFinite(value);
      case 'integer':
        return Number.isInteger(value);
      case 'null':
        return value === null;
      case 'object':
        // Nested objects (routing preferences, template arguments) are pi-ai's
        // to read; their shape is not checked here.
        return typeof value === 'object' && value !== null && !Array.isArray(value);
      case 'array':
        return Array.isArray(value);
      default:
        return true;
    }
  });
}

export const chatCompatSchema = z.record(z.string(), z.unknown()).superRefine((compat, ctx) => {
  for (const [key, value] of Object.entries(compat)) {
    const schema = SCHEMA.properties?.[key];
    if (!schema) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `unknown compat setting; known: ${KEYS.join(', ')}`,
      });
    } else if (!fits(schema, value)) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'not a value this setting takes' });
    }
  }
});

export type ChatCompat = z.infer<typeof chatCompatSchema>;
