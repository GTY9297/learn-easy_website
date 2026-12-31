/* Drift.Path — server-side AI route.
 *
 * Runs inside the Vite dev/preview middleware (and can be mounted on any Node
 * HTTP server). Responsibilities:
 *   - read the single GEMINI_API_KEY + GEMINI_MODEL from the server environment
 *   - call Gemini, retry HTTP 429/503 with exponential backoff + jitter
 *     (max 3 retries ≈ 1s / 2s / 4s), then fall back to gemini-2.5-flash-lite
 *   - cache successful live responses and dedupe identical in-flight prompts
 *   - request strict JSON Schema output, with a safe fallback ladder for
 *     OpenAI-compatible gateways that reject response_format/temperature
 *   - strictly validate every response (tree, questions, lesson, tutor) with
 *     URL allowlisting
 *   - serve the deterministic Demo Fallback payload when the client asks for
 *     `{ fallback: true }` — never silently
 *
 * Secrets never appear in responses, logs, or client bundles.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AIRequestError,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODEL,
  abortError,
  asSkillDomain,
  expectedQuestionCount,
  isAbortError,
  isRecord,
  lessonJsonSchema,
  lessonPrompt,
  parseJsonObject,
  questionsJsonSchema,
  questionsPrompt,
  resolveChatCompletionsUrl,
  sanitizeReason,
  treeJsonSchema,
  treePrompt,
  tutorJsonSchema,
  tutorPrompt,
  validateLessonContent,
  validateQuestionSet,
  validateTutorAnswer,
  type AIErrorCode,
  type ChatMessage,
} from '../src/lib/schema';
import { normalizeActiveDaysPerWeek, normalizeMinutesPerSession, normalizeScope } from '../src/lib/curriculum';
import { fallbackTreeFor, normalizeTreeInput, validateLearningTree } from '../src/lib/tree';
import { fallbackQuestions, demoLessonContent, demoTutorAnswer } from '../src/lib/demo';
import { TUTOR_STEPS, type LessonInput, type SkillDomain, type TopicQuizInput, type TreeInput, type TutorInput } from '../src/types';

export type AIProviderName = 'gemini' | 'demo';
export type AIRequestKind = 'tree' | 'questions' | 'lesson' | 'tutor';
export type ServerEnv = Record<string, string | undefined>;

export interface ProviderConfig {
  name: 'gemini';
  apiKey: string;
  model: string;
  fallbackModel?: string;
  baseUrl: string;
}

export interface ServerAIConfig {
  providers: ProviderConfig[];
}

export interface ProviderAttempt {
  provider: 'gemini';
  model?: string;
  code: AIErrorCode;
  reason: string;
  status: number;
  /** Number of retries performed for this model before giving up. */
  retries?: number;
}

export type ServerAIBody =
  | { ok: true; provider: AIProviderName; tree: NonNullable<ReturnType<typeof validateLearningTree>> }
  | { ok: true; provider: AIProviderName; questions: NonNullable<ReturnType<typeof validateQuestionSet>> }
  | { ok: true; provider: AIProviderName; lesson: NonNullable<ReturnType<typeof validateLessonContent>> }
  | { ok: true; provider: AIProviderName; answer: NonNullable<ReturnType<typeof validateTutorAnswer>> }
  | { ok: false; error: { code: AIErrorCode; reason: string; status: number }; attempts?: ProviderAttempt[]; retries?: number };

export interface ServerAIResult {
  status: number;
  body: ServerAIBody;
}

/** Retry policy: up to 3 retries (4 attempts) on HTTP 429 / 503. */
export const MAX_AI_RETRIES = 3;
export const RETRY_BASE_DELAY_MS = 1000;
export const RETRY_JITTER_MS = 250;

/** Delay before retry number `attempt` (0-based): 1s, 2s, 4s plus up to 250ms jitter. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt);
  const jitter = Math.floor(Math.max(0, Math.min(1, random())) * RETRY_JITTER_MS);
  return base + jitter;
}

function isRetryableStatus(status: number | undefined): boolean {
  return status === 429 || status === 503;
}

/**
 * Read provider configuration from the server environment.
 *
 * `GEMINI_API_KEY` is the only credential. `GEMINI_MODEL` overrides the
 * cheap default model (gemini-3.5-flash-lite); the fallback model
 * (gemini-2.5-flash-lite) is used only when the primary stays 429/503.
 * Legacy `VITE_*` and secondary provider variables are ignored.
 */
export function readServerAIConfig(env: ServerEnv): ServerAIConfig {
  const providers: ProviderConfig[] = [];
  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    const model = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
    const fallbackModel = DEFAULT_GEMINI_FALLBACK_MODEL;
    providers.push({
      name: 'gemini',
      apiKey: geminiKey,
      model,
      ...(fallbackModel && fallbackModel !== model ? { fallbackModel } : {}),
      baseUrl: env.GEMINI_BASE_URL?.trim() || DEFAULT_GEMINI_BASE_URL,
    });
  }
  return { providers };
}

function providerLabel(_provider: 'gemini'): string {
  return 'Gemini';
}

/* ---------- Request input validation ---------- */

function readBoundedString(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) return null;
  return trimmed;
}

function validateTreeInput(raw: unknown): TreeInput | null {
  if (!isRecord(raw)) return null;
  const skill = readBoundedString(raw.skill, 2, 60);
  const level = readBoundedString(raw.level, 1, 40);
  const goal = readBoundedString(raw.goal, 1, 60);
  const deadline = readBoundedString(raw.deadline, 1, 90);
  const learnerNameRaw = typeof raw.learnerName === 'string' ? raw.learnerName.trim() : null;
  if (!skill || !level || !goal || !deadline || learnerNameRaw === null || learnerNameRaw.length > 24) {
    return null;
  }
  if (!Array.isArray(raw.constraints) || raw.constraints.length > 2) return null;
  const constraints: string[] = [];
  for (const item of raw.constraints) {
    const value = readBoundedString(item, 1, 40);
    if (!value) return null;
    constraints.push(value);
  }
  // Session budget: 5–120 minutes. Required from current clients; legacy
  // `dailyMinutes` is accepted as a server-side alias only.
  const minutesRaw = raw.minutesPerSession ?? raw.dailyMinutes;
  if (minutesRaw !== undefined) {
    if (typeof minutesRaw !== 'number' || !Number.isFinite(minutesRaw)) return null;
    if (Math.round(minutesRaw) < 5 || Math.round(minutesRaw) > 120) return null;
  }
  const minutesPerSession = normalizeMinutesPerSession(minutesRaw);
  if (raw.activeDaysPerWeek !== undefined) {
    if (typeof raw.activeDaysPerWeek !== 'number' || !Number.isFinite(raw.activeDaysPerWeek)) return null;
    if (Math.round(raw.activeDaysPerWeek) < 1 || Math.round(raw.activeDaysPerWeek) > 7) return null;
  }
  if (raw.scope !== undefined && raw.scope !== 'full' && raw.scope !== 'core') return null;
  return normalizeTreeInput({
    skill,
    level,
    goal,
    deadline,
    constraints,
    learnerName: learnerNameRaw,
    minutesPerSession,
    activeDaysPerWeek: normalizeActiveDaysPerWeek(raw.activeDaysPerWeek),
    scope: normalizeScope(raw.scope),
  });
}

function validateQuizInput(raw: unknown): TopicQuizInput | null {
  const base = validateTreeInput(raw);
  if (!base || !isRecord(raw)) return null;
  const branchId = readBoundedString(raw.branchId, 1, 60);
  const branchTitle = readBoundedString(raw.branchTitle, 1, 80);
  const nodeId = readBoundedString(raw.nodeId, 1, 60);
  const nodeTitle = readBoundedString(raw.nodeTitle, 1, 90);
  if (!branchId || !branchTitle || !nodeId || !nodeTitle) return null;
  return { ...base, branchId, branchTitle, nodeId, nodeTitle };
}

function validateLessonInput(raw: unknown): LessonInput | null {
  const base = validateQuizInput(raw);
  if (!base || !isRecord(raw)) return null;
  const domain = asSkillDomain(raw.domain);
  if (!domain) return null;
  return { ...base, domain };
}

function validateTutorInput(raw: unknown): TutorInput | null {
  if (!isRecord(raw)) return null;
  const question = readBoundedString(raw.question, 3, 600);
  const skill = readBoundedString(raw.skill, 2, 60);
  const level = readBoundedString(raw.level, 1, 40);
  const nodeId = readBoundedString(raw.nodeId, 1, 60);
  const nodeTitle = readBoundedString(raw.nodeTitle, 1, 90);
  const domain = asSkillDomain(raw.domain);
  const step = typeof raw.step === 'string' && (TUTOR_STEPS as readonly string[]).includes(raw.step) ? raw.step : null;
  if (!question || !skill || !level || !nodeId || !nodeTitle || !domain || !step) return null;
  if (raw.latestMistake !== undefined && typeof raw.latestMistake !== 'string') return null;
  const latestMistake =
    typeof raw.latestMistake === 'string' ? raw.latestMistake.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
  return {
    question,
    skill,
    level,
    nodeId,
    nodeTitle,
    domain,
    step: step as TutorInput['step'],
    ...(latestMistake ? { latestMistake } : {}),
  };
}

/* ---------- Provider transport ---------- */

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code < 32 || code === 127 ? ' ' : value.charAt(i);
  }
  return out;
}

function httpErrorFor(status: number, reason: string): AIRequestError {
  if (status === 429) return new AIRequestError('rate-limited', reason, status);
  if (
    status === 401 ||
    status === 403 ||
    (status === 400 && /api key|unauthorized|invalid.*(?:key|credential)|credential/i.test(reason))
  ) {
    return new AIRequestError('auth', reason, status);
  }
  if (status === 400 || status === 404 || status === 409 || status === 422) {
    return new AIRequestError('bad-request', reason, status);
  }
  return new AIRequestError('server-error', reason, status);
}

function extractErrorReason(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const error = payload.error;
  if (isRecord(error)) {
    if (typeof error.message === 'string' && error.message.trim()) return error.message;
    if (typeof error.code === 'string' && error.code.trim()) return error.code;
    if (typeof error.code === 'number') return String(error.code);
  }
  if (typeof payload.message === 'string' && payload.message.trim()) return payload.message;
  if (typeof payload.detail === 'string' && payload.detail.trim()) return payload.detail;
  return null;
}

async function readResponseReason(response: Response): Promise<string> {
  try {
    if (typeof response.text === 'function') {
      const text = await response.text();
      if (text && text.trim()) {
        try {
          const parsed: unknown = JSON.parse(text);
          const extracted = extractErrorReason(parsed);
          if (extracted) return sanitizeReason(extracted);
        } catch {
          // Plain-text error body.
        }
        return sanitizeReason(text);
      }
    } else if (typeof response.json === 'function') {
      const parsed: unknown = await response.json();
      const extracted = extractErrorReason(parsed);
      if (extracted) return sanitizeReason(extracted);
    }
  } catch {
    // Fall through to the generic status text.
  }
  return sanitizeReason(response.statusText || 'The live service rejected the request.');
}

function extractMessageContent(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0];
  if (!isRecord(first)) return null;
  const message = first.message;
  if (!isRecord(message)) return null;
  const content = message.content;
  return typeof content === 'string' && content.trim().length > 0 ? content : null;
}

/** Body variants: strict JSON Schema → JSON object mode → plain messages. */
export function buildProviderRequestBodies(
  model: string,
  messages: ChatMessage[],
  schemaName: string,
  schema: Record<string, unknown>,
): Array<Record<string, unknown>> {
  return [
    {
      model,
      messages,
      temperature: 0.6,
      response_format: {
        type: 'json_schema',
        json_schema: { name: schemaName, strict: true, schema },
      },
    },
    {
      model,
      messages,
      temperature: 0.6,
      response_format: { type: 'json_object' },
    },
    { model, messages },
  ];
}

const RETRYABLE_FORMAT_ERROR =
  /response_format|json_schema|json_object|json mode|structured output|temperature|unsupported.*(?:parameter|field|format|schema)|(?:parameter|field|property) .*not supported/i;

/** One model call, walking the request-body ladder for gateways that reject strict formats. */
async function requestCompletion(
  provider: ProviderConfig,
  model: string,
  messages: ChatMessage[],
  schemaName: string,
  schema: Record<string, unknown>,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
): Promise<string> {
  if (signal?.aborted) throw abortError();
  const bodies = buildProviderRequestBodies(model, messages, schemaName, schema);
  const url = resolveChatCompletionsUrl(provider.baseUrl);

  let lastError: AIRequestError | null = null;
  for (let index = 0; index < bodies.length; index += 1) {
    const isLast = index === bodies.length - 1;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(bodies[index]),
        signal,
      });
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw abortError();
      throw new AIRequestError('offline', 'Network request failed.');
    }

    if (!response.ok) {
      const reason = await readResponseReason(response);
      const httpError = httpErrorFor(response.status, reason);
      const canRetry =
        !isLast &&
        (response.status === 400 || response.status === 422) &&
        RETRYABLE_FORMAT_ERROR.test(reason);
      if (canRetry) {
        lastError = httpError;
        continue;
      }
      throw httpError;
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (signal?.aborted) throw abortError();
      throw new AIRequestError('invalid-response', 'The response body was not valid JSON.', 502);
    }
    const content = extractMessageContent(payload);
    if (!content) {
      throw new AIRequestError('invalid-response', 'The response did not include a message.', 502);
    }
    return content;
  }

  throw lastError ?? new AIRequestError('server-error', 'The live service rejected the request.', 502);
}

function normalizedStatus(error: AIRequestError): number {
  if (error.status !== undefined && error.status >= 400 && error.status <= 599) return error.status;
  if (error.code === 'offline') return 503;
  if (error.code === 'invalid-response') return 502;
  if (error.code === 'missing-key') return 503;
  return 500;
}

function redactProviderKey(text: string, apiKey: string): string {
  if (apiKey.length < 8) return text;
  return text.split(apiKey).join('[redacted]');
}

/* ---------- In-memory response cache + in-flight dedupe ---------- */

export interface AIResponseCacheOptions {
  /** Cache lifetime for successful live responses (default 30 minutes). */
  ttlMs?: number;
  /** Maximum cached responses kept in memory (default 64). */
  maxEntries?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

interface CacheEntry {
  body: ServerAIBody;
  expiresAt: number;
}

/**
 * Lightweight in-memory cache for identical prompts. Successful live bodies
 * are reused until TTL expiry, and concurrent identical requests share one
 * upstream call (dedupe), so repeated testing does not burn extra tokens.
 */
export class AIResponseCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<ServerAIResult>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: AIResponseCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? 30 * 60 * 1000;
    this.maxEntries = Math.max(1, options.maxEntries ?? 64);
    this.now = options.now ?? Date.now;
  }

  get(key: string): ServerAIBody | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    // Refresh insertion order for simple LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.body;
  }

  set(key: string, body: ServerAIBody): void {
    if (!body.ok) return;
    this.entries.delete(key);
    this.entries.set(key, { body, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Return a cached success, join an identical in-flight request, or run `factory`. */
  async run(key: string, factory: () => Promise<ServerAIResult>): Promise<ServerAIResult> {
    const cached = this.get(key);
    if (cached) return { status: 200, body: cached };
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const promise = factory().then(
      (result) => {
        if (result.body.ok) this.set(key, result.body);
        this.inflight.delete(key);
        return result;
      },
      (error: unknown) => {
        this.inflight.delete(key);
        throw error;
      },
    );
    this.inflight.set(key, promise);
    return promise;
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
  }
}

function stableCacheKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableCacheKey).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableCacheKey(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function attemptFromError(provider: ProviderConfig, model: string, error: unknown, retries: number): ProviderAttempt {
  if (error instanceof AIRequestError) {
    return {
      provider: provider.name,
      model,
      code: error.code,
      reason: sanitizeReason(redactProviderKey(error.reason, provider.apiKey)),
      status: normalizedStatus(error),
      retries,
    };
  }
  return {
    provider: provider.name,
    model,
    code: 'server-error',
    reason: 'Unexpected error while contacting the live AI service.',
    status: 500,
    retries,
  };
}

function failureResult(attempts: ProviderAttempt[], retries: number): ServerAIResult {
  const last = attempts[attempts.length - 1];
  const status = last?.status ?? 503;
  const code: AIErrorCode = last?.code ?? 'server-error';
  let reason: string;
  if (attempts.length === 1) {
    reason = attempts[0]!.reason;
  } else {
    reason = stripControlChars(
      attempts
        .map((attempt) => `${providerLabel(attempt.provider)}${attempt.model ? ` (${attempt.model})` : ''}: ${attempt.reason} (HTTP ${attempt.status})`)
        .join(' · '),
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 290);
  }
  return {
    status,
    body: {
      ok: false,
      error: { code, reason, status },
      attempts,
      retries,
    },
  };
}

export interface HandleAIOptions {
  env?: ServerEnv;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Injectable for tests: wait between retries. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests: jitter source in [0, 1). */
  random?: () => number;
  /** Max retries per model on 429/503 (default 3 → ~1s, 2s, 4s). */
  maxRetries?: number;
  /** Shared response cache + dedupe (created per middleware by default). */
  cache?: AIResponseCache | null;
}

function demoBody(kind: AIRequestKind, input: TreeInput | TopicQuizInput | LessonInput | TutorInput): ServerAIBody {
  if (kind === 'tree') {
    const treeInput = input as TreeInput;
    const tree = validateLearningTree(fallbackTreeFor(treeInput), treeInput) ?? fallbackTreeFor(treeInput);
    return { ok: true, provider: 'demo', tree };
  }
  if (kind === 'questions') {
    return { ok: true, provider: 'demo', questions: fallbackQuestions(input as TopicQuizInput) };
  }
  if (kind === 'lesson') {
    return { ok: true, provider: 'demo', lesson: demoLessonContent(input as LessonInput) };
  }
  return { ok: true, provider: 'demo', answer: demoTutorAnswer(input as TutorInput) };
}

/**
 * Handle one AI generation request. `payload` is the parsed JSON body
 * `{ input, fallback?: boolean }`.
 *   - `fallback: true` → deterministic Demo Fallback payload (provider: 'demo')
 *   - otherwise Gemini (with retries + fallback model), then Top Billing
 */
export async function handleAIRequest(
  kind: AIRequestKind,
  payload: unknown,
  options: HandleAIOptions = {},
): Promise<ServerAIResult> {
  const env = options.env ?? process.env;
  const rawInput = isRecord(payload) ? payload.input : undefined;
  const fallbackRequested = isRecord(payload) && payload.fallback === true;

  let input: TreeInput | TopicQuizInput | LessonInput | TutorInput | null = null;
  if (kind === 'tree') input = validateTreeInput(rawInput);
  else if (kind === 'questions') input = validateQuizInput(rawInput);
  else if (kind === 'lesson') input = validateLessonInput(rawInput);
  else input = validateTutorInput(rawInput);

  if (!input) {
    return {
      status: 400,
      body: {
        ok: false,
        error: {
          code: 'bad-request',
          reason: 'Request input did not match the expected schema.',
          status: 400,
        },
      },
    };
  }

  if (fallbackRequested) {
    return { status: 200, body: demoBody(kind, input) };
  }

  const config = readServerAIConfig(env);
  if (config.providers.length === 0) {
    return {
      status: 503,
      body: {
        ok: false,
        error: {
          code: 'missing-key',
          reason: 'Live AI is not configured on the server. Retry later or use Demo Fallback.',
          status: 503,
        },
      },
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const maxRetries = options.maxRetries ?? MAX_AI_RETRIES;

  const generate = async (): Promise<ServerAIResult> => {
    const attempts: ProviderAttempt[] = [];
    let totalRetries = 0;

    for (const provider of config.providers) {
      const models = [provider.model, provider.fallbackModel].filter(
        (model, index, list): model is string => typeof model === 'string' && model.length > 0 && list.indexOf(model) === index,
      );

      for (const model of models) {
        let retriesForModel = 0;
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            const content = await generateWithModel(kind, provider, model, input, options.signal, fetchImpl);
            return { status: 200, body: { ok: true, provider: provider.name, ...content } as ServerAIBody };
          } catch (error) {
            if (isAbortError(error) || options.signal?.aborted) throw abortError();
            const retryable = error instanceof AIRequestError && isRetryableStatus(error.status);
            if (retryable && attempt < maxRetries) {
              retriesForModel += 1;
              totalRetries += 1;
              await sleep(retryDelayMs(attempt, random));
              if (options.signal?.aborted) throw abortError();
              continue;
            }
            attempts.push(attemptFromError(provider, model, error, retriesForModel));
            break;
          }
        }
      }
    }

    return failureResult(attempts, totalRetries);
  };

  const cache = options.cache ?? null;
  if (!cache) return generate();
  return cache.run(`${kind}:${stableCacheKey(input)}`, generate);
}

/** Call + validate one (provider, model) pair; throws AIRequestError on any mismatch. */
async function generateWithModel(
  kind: AIRequestKind,
  provider: ProviderConfig,
  model: string,
  input: TreeInput | TopicQuizInput | LessonInput | TutorInput,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  if (kind === 'tree') {
    const treeInput = input as TreeInput;
    const content = await requestCompletion(
      provider,
      model,
      treePrompt(treeInput),
      'driftpath_tree',
      treeJsonSchema(treeInput) as unknown as Record<string, unknown>,
      signal,
      fetchImpl,
    );
    const tree = validateLearningTree(parseJsonObject(content), treeInput);
    if (!tree) {
      throw new AIRequestError('invalid-response', 'The live response did not match the Learning Tree schema.', 502);
    }
    return { tree };
  }

  if (kind === 'questions') {
    const quizInput = input as TopicQuizInput;
    const content = await requestCompletion(
      provider,
      model,
      questionsPrompt(quizInput),
      'driftpath_questions',
      questionsJsonSchema(quizInput) as unknown as Record<string, unknown>,
      signal,
      fetchImpl,
    );
    const questions = validateQuestionSet(parseJsonObject(content), expectedQuestionCount(quizInput));
    if (!questions) {
      throw new AIRequestError('invalid-response', 'The live response did not match the mastery-question schema.', 502);
    }
    return { questions };
  }

  if (kind === 'lesson') {
    const lessonInput = input as LessonInput;
    const content = await requestCompletion(
      provider,
      model,
      lessonPrompt(lessonInput),
      'driftpath_lesson',
      lessonJsonSchema() as unknown as Record<string, unknown>,
      signal,
      fetchImpl,
    );
    const lesson = validateLessonContent(parseJsonObject(content));
    if (!lesson) {
      throw new AIRequestError('invalid-response', 'The live response did not match the lesson schema.', 502);
    }
    return { lesson: { ...lesson, nodeId: lessonInput.nodeId, domain: lessonInput.domain as SkillDomain } };
  }

  const tutorInput = input as TutorInput;
  const content = await requestCompletion(
    provider,
    model,
    tutorPrompt(tutorInput),
    'driftpath_tutor',
    tutorJsonSchema() as unknown as Record<string, unknown>,
    signal,
    fetchImpl,
  );
  const answer = validateTutorAnswer(parseJsonObject(content));
  if (!answer) {
    throw new AIRequestError('invalid-response', 'The live response did not match the tutor schema.', 502);
  }
  return { answer };
}

/* ---------- Node HTTP middleware ---------- */

const MAX_BODY_BYTES = 32 * 1024;

interface ParsedBody {
  ok: true;
  value: unknown;
}
interface BodyError {
  ok: false;
  status: number;
  reason: string;
}

async function readJsonBody(req: IncomingMessage): Promise<ParsedBody | BodyError> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        return { ok: false, status: 413, reason: 'Request body is too large.' };
      }
      chunks.push(buffer);
    }
  } catch {
    return { ok: false, status: 400, reason: 'Request body could not be read.' };
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return { ok: false, status: 400, reason: 'Request body is required.' };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, reason: 'Request body must be valid JSON.' };
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export interface AIMiddlewareDeps {
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'info' | 'warn'>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxRetries?: number;
}

export type AIMiddleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

const ROUTE_KIND: Record<string, AIRequestKind> = {
  '/api/ai/tree': 'tree',
  '/api/ai/questions': 'questions',
  '/api/ai/lesson': 'lesson',
  '/api/ai/tutor': 'tutor',
};

/**
 * Connect/Vite middleware for the same-origin AI routes.
 * Environment is read per request so rotating a key does not require a code change.
 */
export function createAIMiddleware(
  getEnv: () => ServerEnv,
  deps: AIMiddlewareDeps = {},
): AIMiddleware {
  const logger = deps.logger ?? console;
  const cache = new AIResponseCache();
  return (req, res, next) => {
    const pathname = (req.url ?? '').split('?')[0]?.replace(/\/+$/, '') ?? '';
    const kind = ROUTE_KIND[pathname];
    if (!kind) {
      next();
      return;
    }

    void (async () => {
      const started = Date.now();
      try {
        if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
          sendJson(
            res,
            405,
            {
              ok: false,
              error: { code: 'bad-request', reason: 'Method not allowed. Use POST.', status: 405 },
            },
            { Allow: 'POST' },
          );
          return;
        }

        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, {
            ok: false,
            error: { code: 'bad-request', reason: parsed.reason, status: parsed.status },
          });
          return;
        }

        const result = await handleAIRequest(kind, parsed.value, {
          env: getEnv(),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          ...(deps.sleep ? { sleep: deps.sleep } : {}),
          ...(deps.random ? { random: deps.random } : {}),
          ...(deps.maxRetries !== undefined ? { maxRetries: deps.maxRetries } : {}),
          cache,
        });
        if (result.body.ok) {
          logger.info?.(`[ai] ${kind} ok provider=${result.body.provider} in ${Date.now() - started}ms`);
        } else {
          logger.warn?.(
            `[ai] ${kind} failed status=${result.status} code=${result.body.error.code}: ${result.body.error.reason}`,
          );
        }
        sendJson(res, result.status, result.body);
      } catch (error) {
        if (isAbortError(error)) {
          if (!res.writableEnded) res.end();
          return;
        }
        logger.warn?.(`[ai] ${kind} unexpected server error`);
        sendJson(res, 500, {
          ok: false,
          error: { code: 'server-error', reason: 'Unexpected server error in the AI route.', status: 500 },
        });
      }
    })();
  };
}
