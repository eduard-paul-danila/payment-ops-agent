// Interactive payment-ops agent: `npm run agent`.
// Needs OPENAI_API_KEY and a running payment-webhooks server (see README).
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Agent } from './agent/agent.ts';
import { McpToolHost } from './agent/mcp-tool-host.ts';
import { OpenAiLlm } from './agent/openai-llm.ts';
import type { Message } from './agent/types.ts';

if (!process.env.OPENAI_API_KEY) {
  console.error('Set OPENAI_API_KEY (for example in .env, then: node --env-file=.env src/cli.ts).');
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;

const tools = await McpToolHost.spawnLocal(fileURLToPath(new URL('./mcp/server.ts', import.meta.url)));
const agent = new Agent({
  llm: new OpenAiLlm(),
  tools,
  approve: async ({ name, args }) => {
    const answer = await rl.question(`\n⚠  The agent wants to run ${name} ${JSON.stringify(args)}. Allow? [y/N] `);
    return answer.trim().toLowerCase() === 'y';
  },
  onEvent: (event) => {
    if (event.type === 'tool_call') console.log(dim(`  → ${event.name} ${JSON.stringify(event.args)}`));
    if (event.type === 'tool_result' && event.result.isError) console.log(dim(`  ✗ ${event.result.text}`));
  },
});

console.log('Payment ops agent. Ask about payments or dead letters; empty line to quit.');
let history: Message[] = [];
for (;;) {
  const question = (await rl.question('\n> ')).trim();
  if (!question) break;
  try {
    const run = await agent.ask(question, history);
    history = run.messages;
    console.log(`\n${run.answer}`);
    console.log(dim(`  (${run.steps} steps, ${run.usage.inputTokens} in / ${run.usage.outputTokens} out tokens)`));
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
  }
}
rl.close();
await tools.close();
