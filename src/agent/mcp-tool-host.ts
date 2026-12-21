import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { ToolHost, ToolResult, ToolSpec } from './types.ts';

/** Gives the agent the tools of any MCP server. */
export class McpToolHost implements ToolHost {
  private readonly client = new Client({ name: 'payment-ops-agent', version: '1.0.0' });

  static async connect(transport: Transport): Promise<McpToolHost> {
    const host = new McpToolHost();
    await host.client.connect(transport);
    return host;
  }

  /** Starts this repo's MCP server as a child process and talks to it over stdio. */
  static spawnLocal(serverPath: string, env: Record<string, string> = {}): Promise<McpToolHost> {
    return McpToolHost.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--disable-warning=ExperimentalWarning', serverPath],
        env: { ...(process.env as Record<string, string>), ...env },
        stderr: 'ignore',
      }),
    );
  }

  async listTools(): Promise<ToolSpec[]> {
    const { tools } = await this.client.listTools();
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema as Record<string, unknown>,
      readOnly: tool.annotations?.readOnlyHint === true,
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const result = await this.client.callTool({ name, arguments: args });
    const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
    return {
      text: content.map((part) => (part.type === 'text' ? part.text : `[${part.type}]`)).join('\n'),
      isError: result.isError === true,
    };
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
