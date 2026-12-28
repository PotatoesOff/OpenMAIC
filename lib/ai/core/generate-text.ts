/** `generateText`: one call to a model, with its tool steps. */
import type { LanguageModel, LanguageModelV3Content, ProviderOptions } from './provider';
import { standardizePrompt, toModelPrompt } from './prompt';
import {
  addUsage,
  asArray,
  callSettingsOf,
  checkMaxRetries,
  emptyUsage,
  executeToolCall,
  generateId,
  invalidCallError,
  mergeProviderOptions,
  parseToolCall,
  prepareTools,
  stepCountIs,
  stepResult,
  stopConditionMet,
  toResponseMessages,
  usageOf,
  withRetries,
  type CallSettings,
} from './steps';
import type {
  GenerateTextResult,
  ModelMessage,
  PrepareStepOptions,
  PrepareStepResult,
  StepContentPart,
  StepResult,
  StopCondition,
  ToolChoice,
  ToolSet,
  TypedToolCall,
  TypedToolError,
  TypedToolResult,
} from './types';

export interface CallParams<TOOLS extends ToolSet = ToolSet> extends CallSettings {
  model: LanguageModel;
  system?: string;
  prompt?: string | ModelMessage[];
  messages?: ModelMessage[];
  tools?: TOOLS;
  toolChoice?: ToolChoice<TOOLS>;
  activeTools?: Array<keyof TOOLS & string>;
  stopWhen?: StopCondition | StopCondition[];
  prepareStep?: (options: PrepareStepOptions) => PrepareStepResult | PromiseLike<PrepareStepResult>;
  experimental_prepareStep?: CallParams['prepareStep'];
  maxRetries?: number;
  abortSignal?: AbortSignal;
  headers?: Record<string, string | undefined>;
  providerOptions?: ProviderOptions;
  experimental_context?: unknown;
  onStepFinish?: (step: StepResult) => void | PromiseLike<void>;
}

export interface GenerateTextParams<TOOLS extends ToolSet = ToolSet> extends CallParams<TOOLS> {
  onFinish?: (
    event: StepResult & { steps: StepResult[]; totalUsage: GenerateTextResult['totalUsage'] },
  ) => void | PromiseLike<void>;
}

/** The content of a step: the model's own parts with the parsed tool calls and their outputs. */
export function stepContent(
  modelContent: LanguageModelV3Content[],
  toolCalls: TypedToolCall[],
  outputs: Array<TypedToolResult | TypedToolError>,
): StepContentPart[] {
  const content: StepContentPart[] = [];
  for (const part of modelContent) {
    switch (part.type) {
      case 'text':
      case 'reasoning':
        content.push(part);
        break;
      case 'file':
        content.push({
          type: 'file',
          file: {
            base64:
              typeof part.data === 'string' ? part.data : Buffer.from(part.data).toString('base64'),
            mediaType: part.mediaType,
          },
          providerMetadata: part.providerMetadata,
        });
        break;
      case 'source':
        content.push(part);
        break;
      case 'tool-call': {
        const call = toolCalls.find((item) => item.toolCallId === part.toolCallId);
        if (call) content.push(call);
        break;
      }
      case 'tool-result':
        content.push({
          type: part.isError ? 'tool-error' : 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: toolCalls.find((item) => item.toolCallId === part.toolCallId)?.input,
          ...(part.isError ? { error: part.result } : { output: part.result }),
          providerExecuted: true,
        } as TypedToolResult | TypedToolError);
        break;
    }
  }
  content.push(...outputs);
  return content;
}

export async function generateText<TOOLS extends ToolSet = ToolSet>(
  params: GenerateTextParams<TOOLS>,
): Promise<GenerateTextResult<TOOLS>> {
  const {
    model,
    tools,
    toolChoice,
    system,
    prompt,
    messages,
    abortSignal,
    headers,
    providerOptions,
    activeTools,
    onStepFinish,
    onFinish,
  } = params;
  const prepareStep = params.prepareStep ?? params.experimental_prepareStep;
  const stopConditions = asArray(params.stopWhen ?? stepCountIs(1));
  const maxRetries = checkMaxRetries(params.maxRetries);
  const settings = callSettingsOf(params);
  let context = params.experimental_context;

  const initial = standardizePrompt({ system, prompt, messages });
  const responseMessages: StepResult['response']['messages'] = [];
  const steps: StepResult[] = [];
  let clientCalls: TypedToolCall[] = [];
  let clientOutputs: Array<TypedToolResult | TypedToolError> = [];

  do {
    const stepInput = [...initial.messages, ...responseMessages];
    const prepared =
      (await prepareStep?.({
        model,
        steps,
        stepNumber: steps.length,
        messages: stepInput,
        experimental_context: context,
      })) || undefined;
    const stepModel = prepared?.model ?? model;
    const modelPrompt = toModelPrompt({
      system: prepared?.system ?? initial.system,
      messages: prepared?.messages ?? stepInput,
    });
    context = prepared?.experimental_context ?? context;
    const { tools: stepTools, toolChoice: stepToolChoice } = await prepareTools(
      tools,
      (prepared?.toolChoice ?? toolChoice) as ToolChoice | undefined,
      prepared?.activeTools ?? activeTools,
    );
    const stepProviderOptions = mergeProviderOptions(providerOptions, prepared?.providerOptions);

    const response = await withRetries(
      () =>
        stepModel.doGenerate({
          ...settings,
          tools: stepTools,
          toolChoice: stepToolChoice,
          prompt: modelPrompt,
          providerOptions: stepProviderOptions,
          abortSignal,
          headers,
        }),
      { maxRetries, abortSignal },
    );

    const calls = await Promise.all(
      response.content
        .filter(
          (part): part is Extract<LanguageModelV3Content, { type: 'tool-call' }> =>
            part.type === 'tool-call',
        )
        .map((call) => parseToolCall(call, tools)),
    );
    clientCalls = calls.filter((call) => !call.providerExecuted);
    clientOutputs = calls.filter((call) => call.invalid).map(invalidCallError);
    if (tools) {
      for (const call of clientCalls.filter((item) => !item.invalid)) {
        const output = await executeToolCall(call, tools, {
          messages: stepInput,
          abortSignal,
          experimental_context: context,
        });
        if (output) clientOutputs.push(output);
      }
    }

    const content = stepContent(response.content, calls, clientOutputs);
    responseMessages.push(...(await toResponseMessages(content, tools)));
    const step = stepResult({
      stepNumber: steps.length,
      model: { provider: stepModel.provider, modelId: stepModel.modelId },
      content,
      finishReason: response.finishReason,
      usage: usageOf(response.usage),
      warnings: response.warnings,
      request: response.request ?? {},
      response: {
        id: response.response?.id ?? generateId('resp'),
        timestamp: response.response?.timestamp ?? new Date(),
        modelId: response.response?.modelId ?? stepModel.modelId,
        headers: response.response?.headers,
        body: response.response?.body,
        messages: structuredClone(responseMessages),
      },
      providerMetadata: response.providerMetadata,
    });
    steps.push(step);
    await onStepFinish?.(step);
  } while (
    clientCalls.length > 0 &&
    clientOutputs.length === clientCalls.length &&
    !(await stopConditionMet(stopConditions, steps))
  );

  const last = steps[steps.length - 1];
  const totalUsage = steps.reduce((total, step) => addUsage(total, step.usage), emptyUsage());
  await onFinish?.({ ...last, steps, totalUsage });
  const { stepNumber: _stepNumber, model: _model, ...lastFields } = last;
  return { ...lastFields, steps, totalUsage } as GenerateTextResult<TOOLS>;
}
