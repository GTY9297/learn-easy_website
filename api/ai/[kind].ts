import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AIResponseCache,
  handleAIRequest,
  type AIRequestKind,
  type ServerEnv,
} from '../../server/ai';

const KINDS: ReadonlySet<string> = new Set(['tree', 'questions', 'lesson', 'tutor']);

const cache = new AIResponseCache();

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const parsed = (req as IncomingMessage & { body?: unknown }).body;
  if (parsed && typeof parsed === 'object') return parsed;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > 32 * 1024) throw new Error('too_large');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return null;
  return JSON.parse(text);
}

function getKind(req: IncomingMessage): AIRequestKind | null {
  const fromQuery = (req as IncomingMessage & { query?: { kind?: string } }).query?.kind;
  if (typeof fromQuery === 'string' && KINDS.has(fromQuery)) return fromQuery as AIRequestKind;
  const pathname = (req.url ?? '').split('?')[0] ?? '';
  const match = pathname.match(/\/api\/ai\/([^/?#]+)/);
  if (match && KINDS.has(match[1])) return match[1] as AIRequestKind;
  return null;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const kind = getKind(req);
  if (!kind) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: { code: 'bad-request', reason: 'Unknown AI route.', status: 404 } }));
    return;
  }

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Allow', 'POST');
    res.end(JSON.stringify({ ok: false, error: { code: 'bad-request', reason: 'Method not allowed. Use POST.', status: 405 } }));
    return;
  }

  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: { code: 'bad-request', reason: 'Request body must be valid JSON.', status: 400 } }));
    return;
  }

  const env: ServerEnv = process.env as ServerEnv;
  let result: Awaited<ReturnType<typeof handleAIRequest>>;
  try {
    result = await handleAIRequest(kind, body, { env, cache });
  } catch {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ ok: false, error: { code: 'server-error', reason: 'Live path service is temporarily unavailable.', status: 503 } }));
    return;
  }

  res.statusCode = result.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(result.body));
}
