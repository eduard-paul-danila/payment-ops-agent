# payment-ops-agent

An LLM agent for payment support. It answers questions like *"why did ch_1002 fail?"* or
*"are there stuck status updates?"* by calling tools exposed through an **MCP server** over the
ops API of [payment-webhooks](https://github.com/eduard-paul-danila/payment-webhooks), and it
**asks a human before any action that changes state**.

```
you ─▶ CLI ─▶ Agent loop ─▶ OpenAI (tool calling)
                 │
                 └─▶ MCP client ══ stdio ══ MCP server ─▶ payment-webhooks /ops API
```

## What it demonstrates

| Concern | How |
|---|---|
| Tools through a standard protocol | MCP server (`src/mcp`) with zod-validated inputs; any MCP client (Claude Desktop, an IDE) can use it too |
| Human in the loop | Tools declare `readOnlyHint`; the loop **in code** asks for approval before anything not read-only. A rejected call is never run |
| No double actions | The same state-changing call runs at most once per conversation; the API itself is idempotent (`already_requeued`) |
| Bounded cost | Step limit per question, tool output truncation, token usage reported per answer |
| Robustness | Unknown tools, invalid JSON arguments and API errors become tool errors the model can read, not crashes |
| Provider-neutral core | The loop only knows `Llm` and `ToolHost` interfaces; OpenAI lives in one file (`openai-llm.ts`) |
| Tested without a model | 16 tests with a scripted fake LLM and the real MCP server/client linked in memory |
| Behaviour checked with the real model | `npm run eval`: 8 cases (right tool used, facts in the answer, no invented data, no action without approval). 8/8 on gpt-4.1-mini in three runs in a row, about 13k tokens per run |

## Run it

Node 22.18+ runs the TypeScript directly; there is no build step.

```bash
npm install
npm test                      # 16 tests, no API key needed
npm run typecheck

# in ../payment-webhooks: a server with a simulated broker outage, plus demo data
DEMO_BROKER_OUTAGE_MS=30000 OUTBOX_BASE_DELAY_MS=500 OUTBOX_MAX_ATTEMPTS=3 npm start
node scripts/seed-demo.js

cp .env.example .env          # add your OPENAI_API_KEY
node --env-file=.env --disable-warning=ExperimentalWarning src/cli.ts
node --env-file=.env --disable-warning=ExperimentalWarning evals/run.ts
```

## Layout

```
src/mcp/        MCP server and the four payment tools
src/agent/      agent loop, OpenAI adapter, MCP tool host, system prompt
src/cli.ts      interactive CLI with approval prompts
evals/          eval cases, harness and a fixed snapshot of the payment system
test/           agent loop, MCP tools and eval harness tests
```
