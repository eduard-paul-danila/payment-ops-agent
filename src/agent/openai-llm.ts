import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import type { Llm, LlmReply, Message, ToolSpec } from './types.ts';

/** The only file that knows about OpenAI. Swapping the model provider means another class like this one. */
export class OpenAiLlm implements Llm {
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly maxOutputTokens?: number;

  constructor(model = process.env.OPENAI_MODEL ?? 'gpt-4.1-mini', client = new OpenAI(), maxOutputTokens?: number) {
    this.model = model;
    this.maxOutputTokens = maxOutputTokens;
    this.client = client;
  }

  async complete(messages: Message[], tools: ToolSpec[]): Promise<LlmReply> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      temperature: 0,
      max_completion_tokens: this.maxOutputTokens,
      messages: messages.map(toOpenAi),
      tools: tools.map(
        (tool): ChatCompletionTool => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
        }),
      ),
    });

    const message = response.choices[0]?.message;
    return {
      content: message?.content ?? null,
      toolCalls: (message?.tool_calls ?? [])
        .filter((call) => call.type === 'function')
        .map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments })),
      usage: response.usage
        ? { inputTokens: response.usage.prompt_tokens, outputTokens: response.usage.completion_tokens }
        : undefined,
    };
  }
}

function toOpenAi(message: Message): ChatCompletionMessageParam {
  switch (message.role) {
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function' as const,
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    default:
      return { role: message.role, content: message.content };
  }
}
