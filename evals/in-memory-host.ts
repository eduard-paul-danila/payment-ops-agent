import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpToolHost } from '../src/agent/mcp-tool-host.ts';
import { registerPaymentTools } from '../src/mcp/payment-tools.ts';
import type { PaymentsApi } from '../src/payments-api.ts';

/** The real MCP server and client, connected in memory instead of over stdio. */
export async function inMemoryToolHost(api: PaymentsApi): Promise<McpToolHost> {
  const server = new McpServer({ name: 'payment-ops', version: '1.0.0' });
  registerPaymentTools(server, api);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  return McpToolHost.connect(clientSide);
}
