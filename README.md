# payment-ops-agent

[![CI](https://github.com/eduard-paul-danila/payment-ops-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/eduard-paul-danila/payment-ops-agent/actions/workflows/ci.yml)

An LLM agent for payment support. It answers questions like *"why did ch_1002 fail?"* or
*"are there stuck status updates?"* by calling tools exposed through an **MCP server** over the
ops API of [payment-webhooks](https://github.com/eduard-paul-danila/payment-webhooks), and it
**asks a human before any action that changes state**.

**[Try it live](https://agent.eduarddanila.dev)** · [Decisions and trade-offs](https://eduarddanila.dev/work/payment-ops-agent)

```
you ─▶ CLI or web page ─▶ Agent loop ─▶ OpenAI (tool calling)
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
| Tested without a model | 28 tests with a scripted fake LLM and the real MCP server/client linked in memory |
| Behaviour checked with the real model | `npm run eval`: 10 cases (right tool used, facts in the answer, no invented data, no action without approval, no claim about an action that was rejected). 10/10 on gpt-4.1-mini in three runs in a row, about 24k tokens per run |

## Run it

Node 22.18+ runs the TypeScript directly; there is no build step.

```bash
npm install
npm test                      # 28 tests, no API key needed
npm run typecheck

# in ../payment-webhooks: a server with a simulated broker outage, plus demo data
DEMO_BROKER_OUTAGE_MS=30000 OUTBOX_BASE_DELAY_MS=500 OUTBOX_MAX_ATTEMPTS=3 npm start
node scripts/seed-demo.js

cp .env.example .env          # add your OPENAI_API_KEY
node --env-file=.env --disable-warning=ExperimentalWarning src/cli.ts
node --env-file=.env --disable-warning=ExperimentalWarning evals/run.ts
```

## Web demo

`node --env-file=.env --disable-warning=ExperimentalWarning src/web/main.ts` serves a page on port 3000. It uses the same agent and MCP tools, but every visitor works on a private copy of made-up payments instead of payment-webhooks, with client and server linked in memory. Each step is streamed to the page, and the agent waits there for an approval. No answer within two minutes, or a closed page, counts as a no.

Because a public page spends real money, it has limits: 10 questions per conversation, 20 per visitor per day, 6 model calls per question and 500,000 tokens per day for everybody together, checked before every model call. The counters live in memory, so prepaid credit without automatic top-up at the model provider is the final cap.

To host it, copy the repo to the server, run `docker compose up -d --build`, then `bash scripts/set-key.sh`. The container joins an external `web` network behind a reverse proxy.

## Layout

```
src/mcp/        MCP server and the four payment tools
src/agent/      agent loop, OpenAI adapter, MCP tool host, system prompt
src/cli.ts      interactive CLI with approval prompts
src/web/        web demo: server, visitor sandboxes and limits (page in public/)
src/demo/       a fixed snapshot of the payment system, for the demo, tests and evals
evals/          eval cases and harness
test/           agent loop, MCP tools, web demo and eval harness tests
```
