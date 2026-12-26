import { SYSTEM_PROMPT } from './prompt.ts';
import type { AgentEvent, Approver, Llm, Message, ToolCall, ToolHost, ToolResult, ToolSpec } from './types.ts';

export interface AgentOptions {
  llm: Llm;
  tools: ToolHost;
  approve: Approver;
  /** Hard cap on model calls per question, so a confused model cannot loop forever. */
  maxSteps?: number;
  /** Tool output is cut to this many characters before it goes back to the model. */
  maxToolResultChars?: number;
  onEvent?: (event: AgentEvent) => void;
}

export interface AgentRun {
  answer: string;
  /** The whole conversation so far; pass it back in to ask a follow-up question. */
  messages: Message[];
  steps: number;
  stoppedEarly: boolean;
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * The agent loop: ask the model, run the tools it asks for, feed the results
 * back, until it answers in plain text or runs out of steps.
 *
 * Safety lives here, in code, not in the prompt:
 * - a tool that is not read-only runs only after `approve` returns true;
 * - the same state-changing call is never executed twice in one conversation;
 * - unknown tools and invalid arguments become error results, not crashes;
 * - a step limit and a cap on tool output size bound cost.
 */
export class Agent {
  private readonly options: Required<Omit<AgentOptions, 'onEvent'>> & Pick<AgentOptions, 'onEvent'>;
  private toolSpecs?: Promise<ToolSpec[]>;
  private readonly executedWrites = new Set<string>();

  constructor(options: AgentOptions) {
    this.options = { maxSteps: 8, maxToolResultChars: 4000, ...options };
  }

  async ask(question: string, history: Message[] = []): Promise<AgentRun> {
    const specs = await (this.toolSpecs ??= this.options.tools.listTools());
    const messages: Message[] = history.length
      ? [...history, { role: 'user', content: question }]
      : [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: question }];
    const usage = { inputTokens: 0, outputTokens: 0 };

    for (let step = 1; step <= this.options.maxSteps; step++) {
      const reply = await this.options.llm.complete(messages, specs);
      usage.inputTokens += reply.usage?.inputTokens ?? 0;
      usage.outputTokens += reply.usage?.outputTokens ?? 0;

      if (reply.toolCalls.length === 0) {
        const answer = reply.content ?? '';
        messages.push({ role: 'assistant', content: answer });
        return { answer, messages, steps: step, stoppedEarly: false, usage };
      }

      messages.push({ role: 'assistant', content: reply.content, toolCalls: reply.toolCalls });
      for (const call of reply.toolCalls) {
        const result = await this.execute(call, specs);
        messages.push({ role: 'tool', toolCallId: call.id, content: this.truncate(result.text) });
      }
    }

    const answer = `I stopped after ${this.options.maxSteps} steps without a final answer. Try a more specific question.`;
    messages.push({ role: 'assistant', content: answer });
    return { answer, messages, steps: this.options.maxSteps, stoppedEarly: true, usage };
  }

  private async execute(call: ToolCall, specs: ToolSpec[]): Promise<ToolResult> {
    const spec = specs.find((s) => s.name === call.name);
    if (!spec) {
      return { isError: true, text: `Unknown tool "${call.name}". Available: ${specs.map((s) => s.name).join(', ')}` };
    }

    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(call.arguments || '{}');
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
      args = parsed;
    } catch {
      return { isError: true, text: `Arguments for ${call.name} must be a JSON object; got: ${call.arguments}` };
    }

    const { onEvent, approve, tools } = this.options;
    if (!spec.readOnly) {
      const key = writeKey(call.name, args);
      if (this.executedWrites.has(key)) {
        return { isError: false, text: 'Already done earlier in this conversation; not repeated.' };
      }
      const approved = await approve({ name: call.name, args });
      onEvent?.({ type: 'approval', name: call.name, approved });
      if (!approved) {
        return { isError: true, text: 'The operator rejected this action, so it was not run and nothing changed. Do not retry it.' };
      }
      this.executedWrites.add(key);
    }

    onEvent?.({ type: 'tool_call', name: call.name, args });
    let result: ToolResult;
    try {
      result = await tools.callTool(call.name, args);
    } catch (err) {
      result = { isError: true, text: `Tool failed: ${(err as Error).message}` };
    }
    // A failed write did not happen, so it may be asked for (and approved) again.
    if (!spec.readOnly && result.isError) this.executedWrites.delete(writeKey(call.name, args));
    onEvent?.({ type: 'tool_result', name: call.name, result });
    return result;
  }

  private truncate(text: string): string {
    const max = this.options.maxToolResultChars;
    return text.length <= max ? text : `${text.slice(0, max)}\n[truncated ${text.length - max} characters]`;
  }
}

function writeKey(name: string, args: Record<string, unknown>): string {
  return `${name}:${JSON.stringify(Object.keys(args).sort().map((k) => [k, args[k]]))}`;
}
