import type { Llm, LlmReply, Message, ToolSpec } from '../src/agent/types.ts';

/** Replays scripted replies in order and records what the agent sent. */
export class ScriptedLlm implements Llm {
  readonly calls: Message[][] = [];
  private readonly replies: LlmReply[];

  constructor(replies: Array<Partial<LlmReply>>) {
    this.replies = replies.map((r) => ({ content: null, toolCalls: [], ...r }));
  }

  async complete(messages: Message[], _tools: ToolSpec[]): Promise<LlmReply> {
    this.calls.push(structuredClone(messages));
    const reply = this.replies.shift();
    if (!reply) throw new Error('ScriptedLlm ran out of replies');
    return reply;
  }
}

export const call = (name: string, args: unknown, id = `call_${name}`) => ({
  id,
  name,
  arguments: typeof args === 'string' ? args : JSON.stringify(args),
});
