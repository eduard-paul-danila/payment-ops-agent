// Provider-neutral shapes: the agent loop never imports the OpenAI SDK or MCP,
// so both can be replaced by fakes in tests and evals.

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments, as the MCP server publishes it. */
  inputSchema: Record<string, unknown>;
  /** From the MCP `readOnlyHint` annotation. Anything not read-only needs human approval. */
  readOnly: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON text from the model: it may be invalid, so the loop parses it. */
  arguments: string;
}

export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export interface LlmReply {
  content: string | null;
  toolCalls: ToolCall[];
  usage?: { inputTokens: number; outputTokens: number };
}

export interface Llm {
  complete(messages: Message[], tools: ToolSpec[]): Promise<LlmReply>;
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface ToolHost {
  listTools(): Promise<ToolSpec[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

/** Asked before any tool that is not read-only. Returning false blocks the call. */
export type Approver = (call: { name: string; args: Record<string, unknown> }) => Promise<boolean>;

export type AgentEvent =
  | { type: 'tool_call'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; result: ToolResult }
  | { type: 'approval'; name: string; approved: boolean };
