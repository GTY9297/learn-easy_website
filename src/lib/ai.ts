/* Drift.Path — client AI transport.
 *
 * The browser never sees a provider key and never talks to a provider
 * directly. It calls the same-origin server routes (`/api/ai/tree`,
 * `/api/ai/questions`, `/api/ai/lesson`, `/api/ai/tutor`), validates every
 * response again against the strict shared schema, and caches only successful
 * live results in localStorage.
 *
 * There is NO implicit template fallback here. When the route fails the caller
 * receives `{ ok: false, error }` and must show the failure with Retry + a
 * clearly labelled "Demo Fallback" action. Choosing Demo Fallback sends
 * `{ fallback: true }` so the server serves the deterministic demo payload
 * (and falls back to the same pure builder locally if the network is down).
 */

import type {
  GenerationError,
  GenerationSource,
  LearningTreeResult,
  LessonContent,
  LessonInput,
  LessonResult,
  TopicQuestionsResult,
  TopicQuizInput,
  TreeInput,
  TutorInput,
  TutorResult,
} from '../types';
import {
  AI_ERROR_CODES,
  AIRequestError,
  abortError,
  isAbortError,
  isRecord,
  sanitizeReason,
  validateLessonContent,
  validateQuestionSet,
  validateTutorAnswer,
  type AIErrorCode,
} from './schema';
import {
  fallbackTreeFor,
  hashString,
  normalizeTreeInput,
  readCachedTree,
  validateLearningTree,
  writeCachedTree,
} from './tree';
import { demoLessonContent, demoTutorAnswer, fallbackQuestions } from './demo';
import { expectedQuestionCount } from './schema';

export {
  AIRequestError,
  abortError,
  isAbortError,
  parseJsonObject,
  resolveChatCompletionsUrl,
  sanitizeReason,
  treePrompt,
  type AIErrorCode,
  type ChatMessage,
} from './schema';

export const TREE_ROUTE = '/api/ai/tree';
export const QUESTIONS_ROUTE = '/api/ai/questions';
export const LESSON_ROUTE = '/api/ai/lesson';
export const TUTOR_ROUTE = '/api/ai/tutor';

export interface ApiRequestOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Override the same-origin route (used by tests). */
  endpoint?: string;
}

export interface GenerateLearningTreeOptions extends ApiRequestOptions {
  /** Skip the localStorage cache (used by Retry / Regenerate). */
  forceRefresh?: boolean;
  /** Explicit Demo Fallback (never implicit). */
  fallback?: boolean;
}

function errorCodeForStatus(status: number): AIErrorCode {
  if (status === 429) return 'rate-limited';
  if (status === 401 || status === 403) return 'auth';
  if (status === 400 || status === 404 || status === 409 || status === 422 || status === 413) {
    return 'bad-request';
  }
  return 'server-error';
}

function isKnownErrorCode(value: string): value is AIErrorCode {
  return (AI_ERROR_CODES as readonly string[]).includes(value);
}

function httpErrorFromResponse(body: unknown, response: Response): AIRequestError {
  const fallbackStatus = response.status >= 400 && response.status <= 599 ? response.status : 502;
  if (isRecord(body) && isRecord(body.error)) {
    const rawCode = typeof body.error.code === 'string' ? body.error.code : '';
    const code = isKnownErrorCode(rawCode) ? rawCode : errorCodeForStatus(fallbackStatus);
    const rawReason =
      typeof body.error.reason === 'string' && body.error.reason.trim().length > 0
        ? body.error.reason
        : response.statusText || 'The live AI route rejected the request.';
    const rawStatus = body.error.status;
    const status =
      typeof rawStatus === 'number' && Number.isFinite(rawStatus) && rawStatus >= 100 && rawStatus <= 599
        ? rawStatus
        : fallbackStatus;
    return new AIRequestError(code, sanitizeReason(rawReason), status);
  }
  const reason = sanitizeReason(response.statusText || 'The live AI route rejected the request.');
  return new AIRequestError(errorCodeForStatus(fallbackStatus), reason, fallbackStatus);
}

/**
 * POST JSON to a same-origin AI route. Network failures become `offline`,
 * non-2xx responses surface the server's sanitized `{ code, reason, status }`,
 * and cancellation always rejects with `AbortError`.
 */
export async function requestAI(
  endpoint: string,
  payload: unknown,
  options: ApiRequestOptions = {},
): Promise<Record<string, unknown>> {
  if (options.signal?.aborted) throw abortError();
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw abortError();
    throw new AIRequestError('offline', 'Network request failed.');
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    if (options.signal?.aborted) throw abortError();
  }

  if (!response.ok) {
    throw httpErrorFromResponse(body, response);
  }
  if (!isRecord(body) || body.ok !== true) {
    throw httpErrorFromResponse(body, response);
  }
  return body;
}

function sourceFromBody(body: Record<string, unknown>): GenerationSource {
  return body.provider === 'demo' ? 'fallback' : 'ai';
}

function asGenerationError(error: unknown, fallbackReason: string): GenerationError {
  if (error instanceof AIRequestError) return error.toDetails();
  return { code: 'server-error', reason: fallbackReason, status: 500 };
}

/* ---------- Learning tree ---------- */

export async function generateLearningTree(
  input: TreeInput,
  options: GenerateLearningTreeOptions = {},
): Promise<LearningTreeResult> {
  const normalized = normalizeTreeInput(input);
  const demo = options.fallback === true;

  if (!options.forceRefresh && !demo) {
    const cached = readCachedTree(normalized);
    if (cached) {
      return { ok: true, tree: cached.tree, cached: true, source: 'ai' };
    }
  }

  if (demo) {
    try {
      const body = await requestAI(options.endpoint ?? TREE_ROUTE, { input: normalized, fallback: true }, options);
      const tree = validateLearningTree(body.tree, normalized);
      if (tree) return { ok: true, tree, cached: false, source: 'fallback' };
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw abortError();
    }
    // Network down: build the exact same deterministic demo tree locally.
    const local = fallbackTreeFor(normalized);
    const validated = validateLearningTree(local, normalized) ?? local;
    return { ok: true, tree: validated, cached: false, source: 'fallback' };
  }

  try {
    const body = await requestAI(options.endpoint ?? TREE_ROUTE, { input: normalized }, options);
    const tree = validateLearningTree(body.tree, normalized);
    if (!tree) {
      return {
        ok: false,
        error: {
          code: 'invalid-response',
          reason: 'The live response did not match the Learning Tree schema.',
          status: 502,
        },
      };
    }
    writeCachedTree(normalized, tree);
    return { ok: true, tree, cached: false, source: sourceFromBody(body) };
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw abortError();
    return { ok: false, error: asGenerationError(error, 'Unexpected client error while generating the tree.') };
  }
}

/* ---------- Mastery questions ---------- */

export const QUESTION_CACHE_KEY = 'drift.path.quiz.cache.v3';
const MAX_QUESTION_CACHE_ENTRIES = 48;

function isSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{1,48}$/.test(value);
}

function cleanLabel(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function normalizeQuizInput(input: TopicQuizInput): TopicQuizInput {
  const base = normalizeTreeInput(input);
  return {
    ...base,
    branchId: isSlug(input.branchId) ? input.branchId : cleanLabel(input.branchId, 60) || 'branch',
    branchTitle: cleanLabel(input.branchTitle, 80) || 'Core branch',
    nodeId: isSlug(input.nodeId) ? input.nodeId : cleanLabel(input.nodeId, 60) || 'topic',
    nodeTitle: cleanLabel(input.nodeTitle, 90) || 'Core topic',
  };
}

export function quizCacheKey(input: TopicQuizInput): string {
  const normalized = normalizeQuizInput(input);
  const base = `${normalized.learnerName.toLowerCase()}|${normalized.skill.toLowerCase()}|${normalized.level.toLowerCase()}|${normalized.goal.toLowerCase()}|${normalized.deadline.toLowerCase()}|${normalized.minutesPerSession}m|${normalized.activeDaysPerWeek}d|${normalized.scope}`;
  return `${base}|${normalized.branchId}|${normalized.nodeId}`;
}

interface QuestionCacheEntry {
  questions: ReturnType<typeof fallbackQuestions>;
  savedAt: string;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readQuestionCache(): Record<string, QuestionCacheEntry> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(QUESTION_CACHE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const result: Record<string, QuestionCacheEntry> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!isRecord(value)) continue;
      const questions = validateQuestionSet({ questions: value.questions });
      if (!questions) continue;
      result[key] = { questions, savedAt: typeof value.savedAt === 'string' ? value.savedAt : '' };
    }
    return result;
  } catch {
    return {};
  }
}

export function readCachedQuestions(input: TopicQuizInput): { questions: ReturnType<typeof fallbackQuestions>; savedAt: string; key: string } | null {
  const key = quizCacheKey(input);
  const entry = readQuestionCache()[key];
  if (!entry) return null;
  return { key, savedAt: entry.savedAt, questions: entry.questions };
}

export function writeCachedQuestions(input: TopicQuizInput, questions: ReturnType<typeof fallbackQuestions>): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const cache = readQuestionCache();
    const key = quizCacheKey(input);
    cache[key] = { questions, savedAt: new Date().toISOString() };
    const keys = Object.keys(cache);
    if (keys.length > MAX_QUESTION_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (cache[a]?.savedAt ?? '').localeCompare(cache[b]?.savedAt ?? ''))
        .slice(0, keys.length - MAX_QUESTION_CACHE_ENTRIES)
        .forEach((staleKey) => delete cache[staleKey]);
    }
    storage.setItem(QUESTION_CACHE_KEY, JSON.stringify(cache));
    return true;
  } catch {
    return false;
  }
}

export function clearQuestionCache(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(QUESTION_CACHE_KEY);
  } catch {
    // best-effort
  }
}

export interface GenerateQuestionsOptions extends ApiRequestOptions {
  forceRefresh?: boolean;
  /** Explicit Demo Fallback (never implicit). */
  fallback?: boolean;
}

export async function generateTopicQuestions(
  input: TopicQuizInput,
  options: GenerateQuestionsOptions = {},
): Promise<TopicQuestionsResult> {
  const normalized = normalizeQuizInput(input);
  const expected = expectedQuestionCount(normalized);
  const demo = options.fallback === true;

  if (!options.forceRefresh && !demo) {
    const cached = readCachedQuestions(normalized);
    if (cached) {
      return { ok: true, questions: cached.questions, cached: true, source: 'ai' };
    }
  }

  if (demo) {
    try {
      const body = await requestAI(options.endpoint ?? QUESTIONS_ROUTE, { input: normalized, fallback: true }, options);
      const questions = validateQuestionSet({ questions: body.questions }, expected);
      if (questions) return { ok: true, questions, cached: false, source: 'demo' };
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw abortError();
    }
    return { ok: true, questions: fallbackQuestions(normalized), cached: false, source: 'demo' };
  }

  try {
    const body = await requestAI(options.endpoint ?? QUESTIONS_ROUTE, { input: normalized }, options);
    const questions = validateQuestionSet({ questions: body.questions }, expected);
    if (!questions) {
      return {
        ok: false,
        error: {
          code: 'invalid-response',
          reason: 'The live response did not match the mastery-question schema.',
          status: 502,
        },
      };
    }
    writeCachedQuestions(normalized, questions);
    return { ok: true, questions, cached: false, source: 'ai' };
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw abortError();
    return { ok: false, error: asGenerationError(error, 'Unexpected client error while writing the mastery check.') };
  }
}

/* ---------- Lesson content ---------- */

export const LESSON_CACHE_KEY = 'drift.path.lesson.cache.v1';
const MAX_LESSON_CACHE_ENTRIES = 24;

export function lessonCacheKey(input: LessonInput): string {
  return `${quizCacheKey(input)}|${input.domain}`;
}

export function readCachedLesson(input: LessonInput): { lesson: LessonContent; key: string } | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(LESSON_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const entry = parsed[lessonCacheKey(input)];
    if (!isRecord(entry)) return null;
    const lesson = validateLessonContent(entry.lesson);
    if (!lesson) return null;
    return { lesson: { ...lesson, nodeId: input.nodeId, domain: input.domain }, key: lessonCacheKey(input) };
  } catch {
    return null;
  }
}

export function writeCachedLesson(input: LessonInput, lesson: LessonContent): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(LESSON_CACHE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const cache: Record<string, { lesson: LessonContent; savedAt: string }> = isRecord(parsed)
      ? (parsed as Record<string, { lesson: LessonContent; savedAt: string }>)
      : {};
    cache[lessonCacheKey(input)] = { lesson, savedAt: new Date().toISOString() };
    const keys = Object.keys(cache);
    if (keys.length > MAX_LESSON_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (cache[a]?.savedAt ?? '').localeCompare(cache[b]?.savedAt ?? ''))
        .slice(0, keys.length - MAX_LESSON_CACHE_ENTRIES)
        .forEach((staleKey) => delete cache[staleKey]);
    }
    storage.setItem(LESSON_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // best-effort
  }
}

export interface GenerateLessonOptions extends ApiRequestOptions {
  forceRefresh?: boolean;
  fallback?: boolean;
}

export async function generateLessonContent(
  input: LessonInput,
  options: GenerateLessonOptions = {},
): Promise<LessonResult> {
  const demo = options.fallback === true;
  if (!options.forceRefresh && !demo) {
    const cached = readCachedLesson(input);
    if (cached) return { ok: true, lesson: cached.lesson, cached: true, source: 'ai' };
  }
  if (demo) {
    try {
      const body = await requestAI(options.endpoint ?? LESSON_ROUTE, { input, fallback: true }, options);
      const lesson = validateLessonContent(body.lesson);
      if (lesson) {
        const filled = { ...lesson, nodeId: input.nodeId, domain: input.domain };
        return { ok: true, lesson: filled, cached: false, source: 'demo' };
      }
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw abortError();
    }
    return { ok: true, lesson: demoLessonContent(input), cached: false, source: 'demo' };
  }
  try {
    const body = await requestAI(options.endpoint ?? LESSON_ROUTE, { input }, options);
    const lesson = validateLessonContent(body.lesson);
    if (!lesson) {
      return {
        ok: false,
        error: { code: 'invalid-response', reason: 'The live response did not match the lesson schema.', status: 502 },
      };
    }
    const filled = { ...lesson, nodeId: input.nodeId, domain: input.domain };
    writeCachedLesson(input, filled);
    return { ok: true, lesson: filled, cached: false, source: 'ai' };
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw abortError();
    return { ok: false, error: asGenerationError(error, 'Unexpected client error while writing the lesson.') };
  }
}

/* ---------- AI Tutor ---------- */

export interface AskTutorOptions extends ApiRequestOptions {
  fallback?: boolean;
}

export async function askTutor(input: TutorInput, options: AskTutorOptions = {}): Promise<TutorResult> {
  const demo = options.fallback === true;
  if (demo) {
    try {
      const body = await requestAI(options.endpoint ?? TUTOR_ROUTE, { input, fallback: true }, options);
      const answer = validateTutorAnswer(body.answer);
      if (answer) return { ok: true, answer, source: 'demo' };
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw abortError();
    }
    return { ok: true, answer: demoTutorAnswer(input), source: 'demo' };
  }
  try {
    const body = await requestAI(options.endpoint ?? TUTOR_ROUTE, { input }, options);
    const answer = validateTutorAnswer(body.answer);
    if (!answer) {
      return {
        ok: false,
        error: { code: 'invalid-response', reason: 'The live response did not match the tutor schema.', status: 502 },
      };
    }
    return { ok: true, answer, source: 'ai' };
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw abortError();
    return { ok: false, error: asGenerationError(error, 'Unexpected client error while asking the tutor.') };
  }
}

/** Small deterministic id helper for local-only ids (tutor messages, logs). */
export function localId(prefix: string): string {
  return `${prefix}-${hashString(`${Date.now()}|${Math.random()}`).toString(36)}`;
}
