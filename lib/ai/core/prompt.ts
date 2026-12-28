/** A call's system prompt and messages as the model's prompt. */
import type {
  DataContent,
  LanguageModelV3FilePart,
  LanguageModelV3Message,
  LanguageModelV3TextPart,
  LanguageModelV3Prompt,
  LanguageModelV3ToolResultOutput,
} from './provider';
import type { ModelMessage, ToolResultOutput } from './types';

export interface StandardizedPrompt {
  system?: string;
  messages: ModelMessage[];
}

export function standardizePrompt({
  system,
  prompt,
  messages,
}: {
  system?: string;
  prompt?: string | ModelMessage[];
  messages?: ModelMessage[];
}): StandardizedPrompt {
  if (prompt != null && messages != null) {
    throw new Error('Provide either `prompt` or `messages`, not both.');
  }
  if (prompt == null && messages == null) {
    throw new Error('Provide `prompt` or `messages`.');
  }
  const list: ModelMessage[] =
    typeof prompt === 'string' ? [{ role: 'user', content: prompt }] : (prompt ?? messages ?? []);
  if (list.length === 0) throw new Error('The prompt has no messages.');
  return { ...(system != null ? { system } : {}), messages: list };
}

const SIGNATURES: Array<[string, number[]]> = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46]],
  ['image/webp', [0x52, 0x49, 0x46, 0x46]],
];

function bytesOf(data: string | Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) return data;
  try {
    return Buffer.from(data.slice(0, 24), 'base64');
  } catch {
    return new Uint8Array();
  }
}

function detectImageType(data: string | Uint8Array): string | undefined {
  const bytes = bytesOf(data);
  for (const [type, signature] of SIGNATURES) {
    if (signature.every((byte, index) => bytes[index] === byte)) return type;
  }
  return undefined;
}

/** Data as the model takes it: base64 text, bytes or a URL, and a data URL's type. */
function dataContent(data: DataContent | URL): {
  data: string | Uint8Array | URL;
  mediaType?: string;
} {
  if (data instanceof URL) {
    if (data.protocol === 'data:') return dataContent(data.toString());
    return { data };
  }
  if (typeof data === 'string') {
    const inline = /^data:([^;,]+)?(?:;base64)?,([\s\S]*)$/.exec(data);
    if (inline) return { data: inline[2], mediaType: inline[1] };
    try {
      return { data: new URL(data) };
    } catch {
      return { data };
    }
  }
  if (data instanceof ArrayBuffer) return { data: new Uint8Array(data) };
  return { data: new Uint8Array(data) };
}

function toolResultOutput(output: ToolResultOutput): LanguageModelV3ToolResultOutput {
  return output;
}

function userPart(
  part: Exclude<Extract<ModelMessage, { role: 'user' }>['content'], string>[number],
): LanguageModelV3TextPart | LanguageModelV3FilePart {
  if (part.type === 'text') {
    return { type: 'text', text: part.text, providerOptions: part.providerOptions };
  }
  const original = part.type === 'image' ? part.image : part.data;
  const converted = dataContent(original);
  let mediaType = converted.mediaType ?? part.mediaType;
  if (part.type === 'image' && !(converted.data instanceof URL)) {
    mediaType = detectImageType(converted.data as string | Uint8Array) ?? mediaType;
  }
  if (part.type === 'file' && mediaType == null) {
    throw new Error('Media type is missing for file part');
  }
  return {
    type: 'file',
    mediaType: mediaType ?? 'image/*',
    filename: part.type === 'file' ? part.filename : undefined,
    data: converted.data,
    providerOptions: part.providerOptions,
  } satisfies LanguageModelV3FilePart;
}

function convertMessage(message: ModelMessage): LanguageModelV3Message {
  switch (message.role) {
    case 'system':
      return { role: 'system', content: message.content, providerOptions: message.providerOptions };
    case 'user':
      return {
        role: 'user',
        content:
          typeof message.content === 'string'
            ? [{ type: 'text', text: message.content }]
            : message.content
                .map(userPart)
                .filter((part) => part.type !== 'text' || part.text !== ''),
        providerOptions: message.providerOptions,
      };
    case 'assistant':
      return {
        role: 'assistant',
        content:
          typeof message.content === 'string'
            ? [{ type: 'text', text: message.content }]
            : message.content
                .filter(
                  (part) =>
                    part.type !== 'text' || part.text !== '' || part.providerOptions != null,
                )
                .map((part) => {
                  switch (part.type) {
                    case 'file': {
                      const converted = dataContent(part.data);
                      return {
                        type: 'file',
                        data: converted.data,
                        filename: part.filename,
                        mediaType: converted.mediaType ?? part.mediaType,
                        providerOptions: part.providerOptions,
                      };
                    }
                    case 'tool-result':
                      return { ...part, output: toolResultOutput(part.output) };
                    default:
                      return part;
                  }
                }),
        providerOptions: message.providerOptions,
      };
    case 'tool':
      return {
        role: 'tool',
        content: message.content
          .filter((part) => part.type === 'tool-result')
          .map((part) => ({ ...part, output: toolResultOutput(part.output) })),
        providerOptions: message.providerOptions,
      };
  }
}

/** The model's prompt: the system prompt first, then the messages, with tool messages merged. */
export function toModelPrompt(prompt: StandardizedPrompt): LanguageModelV3Prompt {
  const converted: LanguageModelV3Message[] = [
    ...(prompt.system != null ? [{ role: 'system' as const, content: prompt.system }] : []),
    ...prompt.messages.map(convertMessage),
  ];
  const combined: LanguageModelV3Message[] = [];
  for (const message of converted) {
    const last = combined.at(-1);
    if (message.role === 'tool' && last?.role === 'tool') last.content.push(...message.content);
    else combined.push(message);
  }
  return combined.filter((message) => message.role !== 'tool' || message.content.length > 0);
}
