// The public demo: `npm run web`. Every visitor gets made-up payments of their own.
import OpenAI from 'openai';
import { OpenAiLlm } from '../agent/openai-llm.ts';
import { createWebServer } from './server.ts';

const llm = process.env.OPENAI_API_KEY
  ? new OpenAiLlm(process.env.OPENAI_MODEL || undefined, new OpenAI({ timeout: 30_000, maxRetries: 1 }), 400)
  : undefined;
if (!llm) console.error('OPENAI_API_KEY is not set: the page opens, but questions are refused.');

const tokensPerDay = Number(process.env.DEMO_TOKENS_PER_DAY) || undefined;
const port = Number(process.env.PORT ?? 3000);
const server = createWebServer({
  llm,
  limits: tokensPerDay ? { tokensPerDay } : {},
  trustProxy: process.env.TRUST_PROXY === '1',
});
server.listen(port, () => console.log(`payment-ops-agent demo on http://localhost:${port}`));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
