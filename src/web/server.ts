import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Llm } from '../agent/types.ts';
import { DailyUsage, DEFAULT_LIMITS, DemoError, type Limits } from './limits.ts';
import { Sandboxes, type StreamEvent } from './sandboxes.ts';

export interface WebOptions {
  /** Left out while no API key is set: the page opens, but questions are refused. */
  llm?: Llm;
  limits?: Partial<Limits>;
  /** Behind a reverse proxy the visitor's address is the last entry of X-Forwarded-For. */
  trustProxy?: boolean;
  log?: (message: string) => void;
}

const MAX_BODY_BYTES = 4096;

const asset = (name: string, type: string) => ({
  type,
  body: readFileSync(new URL(`../../public/${name}`, import.meta.url)),
});

export function createWebServer({ llm, limits: overrides, trustProxy = false, log = console.error }: WebOptions): Server {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const offline: Llm = {
    complete: () => Promise.reject(new DemoError(503, 'The agent is not connected to a model right now.')),
  };
  const sandboxes = new Sandboxes(llm ?? offline, new DailyUsage(limits), limits);
  const assets: Record<string, { type: string; body: Buffer }> = {
    '/': asset('index.html', 'text/html; charset=utf-8'),
    '/style.css': asset('style.css', 'text/css; charset=utf-8'),
    '/app.js': asset('app.js', 'text/javascript; charset=utf-8'),
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (req.method === 'GET') {
      if (path === '/health') return json(res, llm ? 200 : 503, { model: llm ? 'connected' : 'missing' });
      const file = assets[path];
      if (!file) throw new DemoError(404, 'Not found');
      res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-cache' }).end(file.body);
      return;
    }

    const [, api, collection, id, action, extra] = path.split('/');
    if (req.method !== 'POST' || api !== 'api' || collection !== 'sandboxes' || extra !== undefined) {
      throw new DemoError(404, 'Not found');
    }
    if (id === undefined) {
      const sandbox = sandboxes.create(visitorOf(req, trustProxy));
      return json(res, 201, { id: sandbox.id, ...(await sandbox.state()) });
    }

    const body = await readJson(req);
    const sandbox = sandboxes.get(id);
    if (action === 'approvals') {
      sandbox.answerApproval(body.approvalId, body.approved === true);
      return json(res, 200, {});
    }
    if (action !== 'questions') throw new DemoError(404, 'Not found');
    if (!llm) throw new DemoError(503, 'The agent is not connected to a model right now.');

    const question = sandbox.reserveQuestion(body.question);
    const page = new AbortController();
    res.on('close', () => page.abort());
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    const send = (event: StreamEvent) => {
      if (!res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
      await sandbox.ask(question, { send, signal: page.signal });
    } catch (err) {
      if (!page.signal.aborted) send({ type: 'error', message: explain(err, log) });
    }
    send({ type: 'state', ...(await sandbox.state()) });
    res.end();
  }

  return createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      json(res, err instanceof DemoError ? err.status : 500, { message: explain(err, log) });
    });
  });
}

/** Visitors see only messages written for them; anything else goes to the log. */
function explain(err: unknown, log: (message: string) => void): string {
  if (err instanceof DemoError) return err.message;
  log(`${(err as { status?: number }).status ?? ''} ${(err as Error).message}`.trim());
  return 'The model did not answer. Try again in a moment.';
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new DemoError(413, 'That is too long.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (typeof body === 'object' && body !== null) return body;
  } catch {
    // Falls through to the same answer as any other unusable body.
  }
  throw new DemoError(400, 'Expected a JSON object.');
}

function visitorOf(req: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '';
  const address = forwarded || req.socket.remoteAddress || 'unknown';
  // One household usually owns a whole IPv6 /64, so its first four groups count as one visitor.
  return address.includes(':') && !address.startsWith('::') ? address.split(':').slice(0, 4).join(':') : address;
}
