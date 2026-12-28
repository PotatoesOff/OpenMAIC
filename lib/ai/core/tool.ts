/* eslint-disable @typescript-eslint/no-explicit-any -- a tool's input and output are typed by the tool's own schema and code. */
/** Tool definitions: `tool`, `jsonSchema`, and a tool's schema as JSON and as a validator. */
import { z } from 'zod';

import type { Schema, Tool } from './types';

const SCHEMA = Symbol.for('vercel.ai.schema');

/** The input type a tool's schema describes. */
export type InferToolInput<SCHEMA> = SCHEMA extends z.ZodType
  ? z.infer<SCHEMA>
  : SCHEMA extends Schema<infer T>
    ? T
    : any;

/** A tool, its `execute` input typed by its schema. */
export function tool<SCHEMA, OUTPUT = any>(
  definition: Omit<Tool<InferToolInput<SCHEMA>, OUTPUT>, 'inputSchema'> & { inputSchema: SCHEMA },
): Tool<InferToolInput<SCHEMA>, OUTPUT> {
  return definition as Tool<InferToolInput<SCHEMA>, OUTPUT>;
}

/** A JSON schema as a tool's input schema; `validate` is optional. */
export function jsonSchema<T = unknown>(
  schema: object | (() => object),
  options: { validate?: Schema<T>['validate'] } = {},
): Schema<T> {
  let resolved: Record<string, unknown> | undefined;
  return {
    [SCHEMA]: true,
    get jsonSchema() {
      resolved ??= (typeof schema === 'function' ? schema() : schema) as Record<string, unknown>;
      return resolved;
    },
    ...(options.validate ? { validate: options.validate } : {}),
  } as Schema<T>;
}

function isSchema(value: unknown): value is Schema {
  return (
    value != null &&
    typeof value === 'object' &&
    (value as Record<symbol, unknown>)[SCHEMA] === true
  );
}

function isZodSchema(value: unknown): value is z.ZodType {
  return value != null && typeof value === 'object' && '_zod' in value;
}

/** JSON schema objects get `additionalProperties: false`, as the AI SDK sent them. */
function closeObjects(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closeObjects);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    out[key] =
      key === 'properties' && value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, closeObjects(v)]))
        : closeObjects(value);
  }
  if (out.type === 'object' && out.additionalProperties === undefined) {
    out.additionalProperties = false;
  }
  return out;
}

/** A tool's input schema (zod, `jsonSchema` or plain JSON schema) as a {@link Schema}. */
export function asSchema(input: unknown): Schema {
  if (isSchema(input)) return input;
  if (isZodSchema(input)) {
    const zodSchema = input;
    return jsonSchema(
      () =>
        closeObjects(
          z.toJSONSchema(zodSchema, { target: 'draft-7', io: 'input', reused: 'inline' }),
        ) as Record<string, unknown>,
      {
        validate: async (value) => {
          const result = await zodSchema.safeParseAsync(value);
          return result.success
            ? { success: true, value: result.data }
            : { success: false, error: result.error };
        },
      },
    );
  }
  if (input && typeof input === 'object') return jsonSchema(input as Record<string, unknown>);
  return jsonSchema({ type: 'object', properties: {}, additionalProperties: false });
}
