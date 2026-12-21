// MCP server over stdio. Any MCP client (this repo's agent, Claude Desktop,
// an IDE) can use it to read payments and requeue dead letters.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { HttpPaymentsApi } from '../payments-api.ts';
import { registerPaymentTools } from './payment-tools.ts';

export function createServer(api = new HttpPaymentsApi(
  process.env.PAYMENTS_API_URL ?? 'http://localhost:3000',
  process.env.OPS_API_KEY ?? 'dev_ops_key',
)): McpServer {
  const server = new McpServer({ name: 'payment-ops', version: '1.0.0' });
  registerPaymentTools(server, api);
  return server;
}

if (import.meta.main ?? process.argv[1]?.endsWith('server.ts')) {
  // stdout belongs to the protocol: log to stderr only.
  await createServer().connect(new StdioServerTransport());
  console.error('payment-ops MCP server ready on stdio');
}
