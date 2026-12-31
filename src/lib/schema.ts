/* Drift.Path — shared AI contract (pure, safe for both browser and server).
 *
 * Contains prompts, strict JSON schemas, response validators, URL allowlisting
 * and sanitized error helpers. No environment access and no transport code
 * lives here, so the server route and the browser client validate against the
 * exact same rules.
 */

import type {
  LessonContent,
  LessonExample,
  LessonInput,
  LessonLink,
  LessonTeach,
  QuizQuestion,
  SkillDomain,
  TopicQuizInput,
  TreeInput,
  TutorAnswer,
  TutorInput,
} from '../types';
import {
  MAX_QUESTIONS_PER_LESSON,
  ROADMAP_MAX_NODES_PER_BRANCH,
  ROADMAP_MIN_NODES_PER_BRANCH,
  roadmapPlan,
} from './curriculum';

export type AIErrorCode =
  | 'missing-key'
  | 'offline'
  | 'rate-limited'
  | 'auth'
  | 'bad-request'
  | 'invalid-response'
  | 'server-error';

export const AI_ERROR_CODES: readonly AIErrorCode[] = [
  'missing-key',
  'offline',
  'rate-limited',
  'auth',
  'bad-request',
  'invalid-response',
  'server-error',
];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-2.5-flash-lite';

export class AIRequestError extends Error {
  code: AIErrorCode;
  /** HTTP status when the failure came from a response; undefined for network/config errors. */
  status?: number;
  /** Sanitized service reason, safe to surface in the UI. */
  reason: string;

  constructor(code: AIErrorCode, reason: string, status?: number) {
    super(reason);
    this.name = 'AIRequestError';
    this.code = code;
    this.reason = reason;
    if (status !== undefined) this.status = status;
  }

  toDetails(): { code: AIErrorCode; reason: string; status?: number } {
    return {
      code: this.code,
      reason: this.reason,
      ...(this.status !== undefined ? { status: this.status } : {}),
    };
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'AbortError')
  );
}

export function abortError(): DOMException {
  return new DOMException('The request was cancelled.', 'AbortError');
}

/** Replace ASCII control characters with spaces without a control-char regex. */
function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code < 32 || code === 127 ? ' ' : value.charAt(i);
  }
  return out;
}

/** Strip secret-like tokens and cap length before surfacing a service reason. */
export function sanitizeReason(raw: string): string {
  const cleaned = stripControlChars(
    raw
      .replace(/\b(?:AIza|sk-|pk-|rk-)[A-Za-z0-9_-]{6,}\b/g, '[redacted]')
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'),
  )
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'The live service rejected the request.';
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

/**
 * Resolve the configured OpenAI-compatible base URL to its chat-completions
 * endpoint without ever doubling `/v1`.
 */
export function resolveChatCompletionsUrl(baseUrl: string): string {
  let trimmed = baseUrl.trim().replace(/\/+$/, '');
  trimmed = trimmed.replace(/(?:\/v1){2,}(?=\/chat\/completions$|$)/i, '/v1');
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function parseJsonObject(raw: string): unknown {
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  const candidate = start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped;
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    throw new AIRequestError('invalid-response', 'The response was not valid JSON.');
  }
}

/* ---------- Hard URL allowlist (zero hallucinated links) ---------- */

/**
 * Only these well-known educational domains may ever be rendered as links.
 * Any other URL from a model is dropped before it reaches the browser, so a
 * hallucinated or malicious URL can never be clicked.
 */
export const ALLOWED_LINK_DOMAINS: readonly string[] = [
  'wikipedia.org',
  'khanacademy.org',
  'developer.mozilla.org',
  'python.org',
  'freecodecamp.org',
  'mit.edu',
  'ocw.mit.edu',
  'chess.com',
  'lichess.org',
  'exrx.net',
  'nsca.com',
  'acefitness.org',
  'justinguitar.com',
  'fender.com',
  'musictheory.net',
  'yousician.com',
  'openmusictheory.com',
];

export const MAX_LINKS_PER_RESPONSE = 3;

export function isAllowedLinkUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const value = raw.trim();
  if (!value || value.length > 300) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_LINK_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** Clean model-supplied links: keep only allowlisted https URLs, cap the list. */
export function sanitizeLinks(raw: unknown): LessonLink[] {
  if (!Array.isArray(raw)) return [];
  const links: LessonLink[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (!isAllowedLinkUrl(item.url)) continue;
    const title = cleanText(item.title, 80) || 'Reference';
    const url = (item.url as string).trim();
    if (links.some((link) => link.url === url)) continue;
    links.push({ title, url });
    if (links.length >= MAX_LINKS_PER_RESPONSE) break;
  }
  return links;
}

/** Hostname of an allowlisted link, used by the UI chip. */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/* ---------- Prompts (strictly scoped + scaled to the learner's budget) ---------- */

function depthInstruction(depth: 'concise' | 'standard' | 'deep', minutes: number): string {
  if (depth === 'concise') {
    return `Session commitment is ${minutes} minutes per session (concise). Design quick, single-sitting lessons with short, punchy titles that each deliver ONE idea or quick check. No long multi-part assignments.`;
  }
  if (depth === 'deep') {
    return `Session commitment is ${minutes} minutes per session (deep). Design deeper, richer lessons: start key branches with a deep-dive explanation, and include explicit practice tasks and stretch challenges in the node titles so each level fills about ${minutes} minutes.`;
  }
  return `Session commitment is ${minutes} minutes per session (standard). Design steady lessons with a concise explanation plus one applied practice step per level.`;
}

function planSummary(input: TreeInput): string {
  const plan = roadmapPlan(input);
  const days = plan.activeDaysPerWeek;
  return `${plan.minutesPerSession} min/session, ${days} active day${days === 1 ? '' : 's'}/week, deadline ${input.deadline} (~${Math.round(plan.months)} months), ${plan.scope === 'core' ? 'core-essentials scope' : 'full scope'}, budget ${plan.questionsPerLesson} checks per lesson`;
}

export function treePrompt(input: TreeInput): ChatMessage[] {
  const plan = roadmapPlan(input);
  const system = `You are a curriculum architect for JustLearn, a personalized skill-mastery platform.
Return ONLY a JSON object that matches the required JSON Schema exactly. No markdown, no commentary.
Schema:
{
  "goal": "string",
  "learnerName": "string",
  "startingLevel": "string",
  "constraints": ["string"],
  "branches": [
    { "id": "slug", "title": "string", "nodes": [{ "id": "slug", "title": "string" }] }
  ],
  "prereqs": ["string"]
}
The roadmap is rendered as a vertically scrolling illustrated map of LEVELS grouped into biomes, with a new biome every 10 levels:
- Levels 1–10: cozy home, garden & schoolyard
- Levels 11–20: workshop & town courtyard
- Levels 21–30: lookout & mountain sanctuary
- Levels 31–40+: citadel & sky canopy, then dynamic new biomes
Rules:
- Scale the roadmap to the timeline and time budget: ${plan.minutesPerSession} minutes per session, ${plan.activeDaysPerWeek} active days per week, deadline ${input.deadline} (~${Math.round(plan.months)} months).
- Produce exactly ${plan.branchCount} branches. Total nodes across all branches must be ${plan.minLevels} to ${plan.maxLevels} (target ${plan.targetLevels} levels), with ${ROADMAP_MIN_NODES_PER_BRANCH} to ${ROADMAP_MAX_NODES_PER_BRANCH} nodes per branch. The validator rejects any total outside ${plan.minLevels}–${plan.maxLevels}.
- 1:1 daily-quest floor: this plan has ${plan.questFloor} distinct daily quests for ${plan.totalActiveDays} active study days (one quest per active day, capped at ${plan.capstoneEvery * 28}). Keep every node a distinct, doable quest sized for a ${plan.minutesPerSession}-minute session (33% teach + worked example, 67% graded practice with a proof-of-work artifact).
- Every ${plan.capstoneEvery}th level is a periodic mini-capstone checkpoint (${plan.capstoneCount} checkpoints total). Give those levels titles that combine earlier skills into one applied checkpoint task instead of a flat trivia item.
- ${depthInstruction(plan.depth, plan.minutesPerSession)}
- Scope: ${plan.scope === 'core' ? 'trimmed core essentials only — skip nice-to-have topics.' : 'cover the full curriculum for the goal.'}
- Order branches and nodes as a learning journey from level 1 upward; beginners start at foundations, advanced learners skip to edge cases and projects. Later branches belong to later biomes, so titles should naturally progress from home/garden to workshop, mountain, citadel and sky.
- Tailor EVERY branch and node title to the learner's name, skill (${input.skill}), starting level (${input.level}), goal (${input.goal}), constraints and deadline. No generic template that could fit any skill or learner.
- "goal" restates the learner's specific focus/outcome in one short phrase (max 140 chars) and mentions the deadline and time budget when useful.
- "learnerName" and "startingLevel" echo the learner inputs.
- "constraints" echoes the learner's constraints (0-2 items).
- "prereqs" is 1-4 short prerequisite phrases assumed before starting, including the time budget.
- Ids must be unique lowercase slugs (letters, numbers, hyphens only, 2-48 chars) across the whole roadmap.
- Branch titles are max 60 chars; node titles are max 70 chars and readable on a shared screen. Keep this a bounded roadmap (at most ${ROADMAP_MAX_NODES_PER_BRANCH} nodes per branch and at most ${plan.capstoneEvery * 28} levels) — never generate a whole year of day-by-day lessons.`;
  const user = `Design a learning roadmap for this learner profile:
- Name: ${input.learnerName}
- Skill: ${input.skill}
- Level: ${input.level}
- Deadline: ${input.deadline} (~${Math.round(plan.months)} months)
- Time budget: ${planSummary(input)}
- Lesson depth: ${plan.depthLabel}
- Focus: ${input.goal}
- Constraints: ${input.constraints.length > 0 ? input.constraints.join('; ') : 'none'}
- Roadmap scale: ${plan.targetLevels} target levels (accept ${plan.minLevels}–${plan.maxLevels}), a 1:1 floor of ${plan.questFloor} daily quests for ${plan.totalActiveDays} active days, across ${plan.branchCount} branches, reaching into about ${plan.biomeCount} biome${plan.biomeCount === 1 ? '' : 's'}; every ${plan.capstoneEvery}th level is a mini-capstone checkpoint. Expected Ceiling: ${plan.budgetHours} budgeted hours.`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** Strict, budget-aware JSON Schema sent to structured-output providers. */
export function treeJsonSchema(input: Pick<TreeInput, 'deadline' | 'minutesPerSession'> & Partial<Pick<TreeInput, 'level' | 'activeDaysPerWeek' | 'scope'>>) {
  const plan = roadmapPlan(input);
  const branchCount = plan.branchCount;
  const nodesMin = Math.min(
    ROADMAP_MAX_NODES_PER_BRANCH,
    Math.max(ROADMAP_MIN_NODES_PER_BRANCH, Math.ceil(plan.minLevels / branchCount)),
  );
  const nodesMax = Math.min(
    ROADMAP_MAX_NODES_PER_BRANCH,
    Math.max(nodesMin, Math.ceil(plan.maxLevels / branchCount)),
  );
  return {
    type: 'object',
    additionalProperties: false,
    required: ['goal', 'learnerName', 'startingLevel', 'constraints', 'branches', 'prereqs'],
    properties: {
      goal: { type: 'string', minLength: 4, maxLength: 140 },
      learnerName: { type: 'string', minLength: 1, maxLength: 24 },
      startingLevel: { type: 'string', minLength: 1, maxLength: 40 },
      constraints: { type: 'array', maxItems: 2, items: { type: 'string', minLength: 1, maxLength: 40 } },
      branches: {
        type: 'array',
        minItems: branchCount,
        maxItems: branchCount,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'title', 'nodes'],
          properties: {
            id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,48}$' },
            title: { type: 'string', minLength: 2, maxLength: 60 },
            nodes: {
              type: 'array',
              minItems: nodesMin,
              maxItems: nodesMax,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'title'],
                properties: {
                  id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,48}$' },
                  title: { type: 'string', minLength: 2, maxLength: 70 },
                },
              },
            },
          },
        },
      },
      prereqs: { type: 'array', maxItems: 5, items: { type: 'string', minLength: 1, maxLength: 80 } },
    },
  } as const;
}

/** Expected checks/drill blocks per lesson for an input (dynamic, never hardcoded). */
export function expectedQuestionCount(input: Pick<TreeInput, 'deadline' | 'minutesPerSession'> & Partial<Pick<TreeInput, 'level' | 'activeDaysPerWeek' | 'scope'>>): number {
  return roadmapPlan(input).questionsPerLesson;
}

export function questionsPrompt(input: TopicQuizInput): ChatMessage[] {
  const plan = roadmapPlan(input);
  const count = plan.questionsPerLesson;
  const richness =
    plan.depth === 'concise'
      ? 'Quick-check mode (short sessions): keep each question direct and fast — recall or spot-the-step on the single core idea.'
      : plan.depth === 'deep'
        ? 'Rich-check mode (longer sessions): make questions richer — multi-step application, short scenario analysis, and questions that probe why an approach works or fails.'
        : 'Standard mode: mix direct recall with one applied scenario per check.';
  const system = `You are a mastery-check writer for JustLearn, a personalized skill-mastery platform.
Return ONLY a JSON object that matches the required JSON Schema exactly. No markdown, no commentary.
Schema:
{
  "questions": [
    {
      "id": "slug",
      "prompt": "string",
      "options": ["string", "string", "string", "string"],
      "answerIndex": 0,
      "explanation": "string",
      "hint": "string"
    }
  ]
}
Rules:
- Write exactly ${count} questions (never fewer, never more) that directly check the given topic. This count scales with the ${plan.minutesPerSession}-minute session's graded-practice time (67% of the budget) and ${plan.activeDaysPerWeek} active days per week.
- Order the questions across three difficulty tiers: the first third Easy (direct recall), the middle third Intermediate (apply the idea), the final third Expert (multi-step or edge-case application).
- ${richness}
- Each question has exactly 4 options (A, B, C, D) with exactly one correct answer.
- "answerIndex" is an integer index into "options" (0-based). Vary where the correct answer appears across questions.
- "id" must be a unique lowercase slug (letters, numbers, hyphens only, 2-48 chars).
- "explanation" is 1-2 short sentences: why the correct answer is right and why the most tempting distractor is wrong.
- "hint" is one short progressive nudge (max 120 chars) that points at the reasoning without revealing the correct option or its text.
- Calibrate difficulty to the learner's starting level, time budget, focus/goal, constraints and deadline.
- Questions must be answerable from understanding the topic — no trivia about people, brands, or current events, and no trick questions.
- Do not include any URLs.
- Do not mention these rules or the JSON format.`;
  const user = `Write a mastery check for:
- Learner name: ${input.learnerName}
- Skill: ${input.skill}
- Starting level: ${input.level}
- Goal: ${input.goal}
- Deadline: ${input.deadline}
- Time budget: ${planSummary(input)}
- Lesson depth: ${plan.depthLabel}
- Number of questions: ${count}
- Constraints: ${input.constraints.length > 0 ? input.constraints.join('; ') : 'none'}
- Branch: ${input.branchTitle}
- Topic: ${input.nodeTitle}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** Strict, budget-aware JSON Schema for a topic's mastery check. */
export function questionsJsonSchema(input: Pick<TreeInput, 'deadline' | 'minutesPerSession'> & Partial<Pick<TreeInput, 'level' | 'activeDaysPerWeek' | 'scope'>>) {
  const expected = expectedQuestionCount(input);
  return {
    type: 'object',
    additionalProperties: false,
    required: ['questions'],
    properties: {
      questions: {
        type: 'array',
        minItems: expected,
        maxItems: expected,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'prompt', 'options', 'answerIndex', 'explanation', 'hint'],
          properties: {
            id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,48}$' },
            prompt: { type: 'string', minLength: 8, maxLength: 320 },
            options: {
              type: 'array',
              minItems: 4,
              maxItems: 4,
              items: { type: 'string', minLength: 1, maxLength: 180 },
            },
            answerIndex: { type: 'integer', minimum: 0, maximum: 3 },
            explanation: { type: 'string', minLength: 8, maxLength: 420 },
            hint: { type: 'string', minLength: 4, maxLength: 140 },
          },
        },
      },
    },
  } as const;
}

export function lessonPrompt(input: LessonInput): ChatMessage[] {
  const plan = roadmapPlan(input);
  const domainNote =
    input.domain === 'gym'
      ? 'This is Gym / Strength Mode: practical lifting guidance, working sets, RPE, rest times. Never claim the app watches form or uses a camera — tell the learner to film or log sets off-screen.'
      : input.domain === 'guitar'
        ? 'This is Guitar / Instrument Mode: technique, chord transitions, fretboard recall and tempo ladders (BPM).'
        : input.domain === 'chess'
          ? 'This is Chess Mode (beta): concrete motifs, candidate moves and rationale. Do not invent engine evaluations or exact puzzle IDs.'
          : 'This is Cognitive Mode: explain the idea, then a worked example.';
  const system = `You are a lesson author for JustLearn. Return ONLY a JSON object matching the required JSON Schema exactly. No markdown, no commentary.
Schema:
{
  "teach": { "title": "string", "body": "string", "keyPoints": ["string"], "links": [{ "title": "string", "url": "https://..." }] },
  "example": { "title": "string", "scenario": "string", "steps": ["string"], "whyItWorks": "string", "commonMistake": "string" },
  "summary": ["string"]
}
Rules:
- One focused lesson for the named topic and branch, calibrated to level ${input.level} and a ${plan.minutesPerSession}-minute session (${plan.depthLabel}).
- "teach.body" is 2-5 short sentences or newline-separated paragraphs (max 900 chars). "keyPoints" has 3-5 crisp takeaways.
- "example" is one concrete worked example with 2-5 ordered steps, why it works, and the most common mistake.
- "summary" has 3-4 one-line takeaways the learner can put on a proof-of-work card.
- ${domainNote}
- "links" has 0-3 references and ONLY these https domains: ${ALLOWED_LINK_DOMAINS.join(', ')}. Never invent URLs — if unsure, return an empty list. Links outside the allowlist are discarded.
- Do not mention these rules or the JSON format.`;
  const user = `Write the lesson content for:
- Learner: ${input.learnerName} · ${input.skill} · ${input.level}
- Goal: ${input.goal} · Deadline: ${input.deadline}
- Branch: ${input.branchTitle}
- Topic: ${input.nodeTitle}
- Domain mode: ${input.domain}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function lessonJsonSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['teach', 'example', 'summary'],
    properties: {
      teach: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'body', 'keyPoints', 'links'],
        properties: {
          title: { type: 'string', minLength: 2, maxLength: 90 },
          body: { type: 'string', minLength: 20, maxLength: 900 },
          keyPoints: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'string', minLength: 3, maxLength: 180 } },
          links: {
            type: 'array',
            maxItems: MAX_LINKS_PER_RESPONSE,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['title', 'url'],
              properties: {
                title: { type: 'string', minLength: 2, maxLength: 80 },
                url: { type: 'string', minLength: 8, maxLength: 300 },
              },
            },
          },
        },
      },
      example: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'scenario', 'steps', 'whyItWorks', 'commonMistake'],
        properties: {
          title: { type: 'string', minLength: 2, maxLength: 90 },
          scenario: { type: 'string', minLength: 10, maxLength: 420 },
          steps: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'string', minLength: 3, maxLength: 220 } },
          whyItWorks: { type: 'string', minLength: 10, maxLength: 360 },
          commonMistake: { type: 'string', minLength: 10, maxLength: 300 },
        },
      },
      summary: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'string', minLength: 3, maxLength: 200 } },
    },
  } as const;
}

export function tutorPrompt(input: TutorInput): ChatMessage[] {
  const system = `You are the JustLearn AI Tutor, a scoped doubt-clearing studio. Return ONLY a JSON object matching the required JSON Schema exactly. No markdown, no commentary.
Schema:
{
  "answer": "string",
  "steps": ["string"],
  "followUp": "string",
  "links": [{ "title": "string", "url": "https://..." }]
}
Rules:
- Answer ONLY doubts about the current lesson topic (${input.nodeTitle} in ${input.skill}). If the question is off-topic, politely redirect to the lesson topic in one sentence.
- If a latest mistake is supplied, help the learner understand and correct that exact error first.
- "answer" is 2-5 short sentences (max 700 chars). "steps" has 0-4 short next actions. "followUp" is one question that checks understanding.
- Domain mode: ${input.domain}. Phase: ${input.step}.
- Never reveal quiz answers or do the learner's graded check for them; scaffold instead.
- "links" has 0-2 references and ONLY these https domains: ${ALLOWED_LINK_DOMAINS.join(', ')}. Never invent URLs — if unsure, return an empty list.
- Never claim camera, video or form tracking for physical skills.`;
  const user = `Learner level: ${input.level}
Lesson topic: ${input.nodeTitle}${input.latestMistake ? `
Latest mistake to revisit: ${input.latestMistake}` : ''}
Learner's doubt: ${input.question}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function tutorJsonSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['answer', 'steps', 'followUp', 'links'],
    properties: {
      answer: { type: 'string', minLength: 10, maxLength: 700 },
      steps: { type: 'array', maxItems: 4, items: { type: 'string', minLength: 3, maxLength: 200 } },
      followUp: { type: 'string', minLength: 4, maxLength: 200 },
      links: {
        type: 'array',
        maxItems: 2,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'url'],
          properties: {
            title: { type: 'string', minLength: 2, maxLength: 80 },
            url: { type: 'string', minLength: 8, maxLength: 300 },
          },
        },
      },
    },
  } as const;
}

/* ---------- Static sample schemas (tooling + tests) ---------- */

const SAMPLE_PLAN_INPUT = {
  deadline: '6 months',
  minutesPerSession: 20,
  level: 'Know the basics' as const,
  activeDaysPerWeek: 5,
  scope: 'full' as const,
};

export const TREE_JSON_SCHEMA = treeJsonSchema(SAMPLE_PLAN_INPUT);
export const QUESTIONS_JSON_SCHEMA = questionsJsonSchema(SAMPLE_PLAN_INPUT);
export const LESSON_JSON_SCHEMA = lessonJsonSchema();
export const TUTOR_JSON_SCHEMA = tutorJsonSchema();

/* ---------- Strict question validation ---------- */

export const QUIZ_MIN_QUESTIONS = 1;
export const QUIZ_MAX_QUESTIONS = MAX_QUESTIONS_PER_LESSON;
export const QUIZ_MIN_OPTIONS = 4;
export const QUIZ_MAX_OPTIONS = 4;

const QUESTION_KEYS = ['id', 'prompt', 'options', 'answerIndex', 'explanation', 'hint'] as const;

/**
 * Strictly validate LLM or stored question JSON. Returns null on any mismatch.
 * Pass `expectedCount` (computed from urgency + active days + depth) to require
 * the exact scaled count; omit it when rehydrating cached entries (1–6).
 */
export function validateQuestionSet(raw: unknown, expectedCount?: number): QuizQuestion[] | null {
  if (!isRecord(raw)) return null;
  const list = raw.questions;
  if (!Array.isArray(list)) return null;
  if (expectedCount !== undefined) {
    if (!Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > QUIZ_MAX_QUESTIONS) {
      return null;
    }
    if (list.length !== expectedCount) return null;
  } else if (list.length < QUIZ_MIN_QUESTIONS || list.length > QUIZ_MAX_QUESTIONS) {
    return null;
  }

  const seenIds = new Set<string>();
  const seenPrompts = new Set<string>();
  const questions: QuizQuestion[] = [];

  for (const item of list) {
    if (!isRecord(item)) return null;
    for (const key of QUESTION_KEYS) {
      if (!(key in item)) return null;
    }
    const rawId = item.id;
    if (typeof rawId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,48}$/.test(rawId) || seenIds.has(rawId)) {
      return null;
    }
    seenIds.add(rawId);

    if (typeof item.prompt !== 'string') return null;
    const prompt = cleanText(item.prompt, 320);
    if (prompt.length < 8 || seenPrompts.has(prompt.toLowerCase())) return null;
    seenPrompts.add(prompt.toLowerCase());

    if (!Array.isArray(item.options)) return null;
    if (item.options.length !== QUIZ_MIN_OPTIONS || item.options.length !== QUIZ_MAX_OPTIONS) return null;
    if (!item.options.every((option) => typeof option === 'string')) return null;
    const options = item.options.map((option) => cleanText(option, 180));
    if (options.some((option) => option.length === 0)) return null;
    const lower = options.map((option) => option.toLowerCase());
    if (new Set(lower).size !== lower.length) return null;

    const answerIndex = item.answerIndex;
    if (
      typeof answerIndex !== 'number' ||
      !Number.isInteger(answerIndex) ||
      answerIndex < 0 ||
      answerIndex >= options.length
    ) {
      return null;
    }

    if (typeof item.explanation !== 'string') return null;
    const explanation = cleanText(item.explanation, 420);
    if (explanation.length < 8) return null;

    if (typeof item.hint !== 'string') return null;
    const hint = cleanText(item.hint, 140);
    if (hint.length < 4) return null;

    questions.push({ id: rawId, prompt, options, answerIndex, explanation, hint });
  }

  return questions;
}

/** Lenient wrapper used when rehydrating previously validated cache entries. */
export function sanitizeStoredQuestions(raw: unknown): QuizQuestion[] | null {
  return validateQuestionSet({ questions: raw });
}

/* ---------- Lesson validation ---------- */

function cleanList(raw: unknown, maxItems: number, maxLength: number, minItems = 0): string[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length < minItems || raw.length > maxItems) return null;
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const value = cleanText(item, maxLength);
    if (value.length < 2) return null;
    result.push(value);
  }
  return result;
}

export function validateLessonContent(raw: unknown): LessonContent | null {
  if (!isRecord(raw)) return null;
  const teachRaw = raw.teach;
  const exampleRaw = raw.example;
  if (!isRecord(teachRaw) || !isRecord(exampleRaw)) return null;

  const teachTitle = cleanText(teachRaw.title, 90);
  const teachBody = typeof teachRaw.body === 'string' ? teachRaw.body.replace(/\r\n/g, '\n').trim().slice(0, 900) : '';
  const keyPoints = cleanList(teachRaw.keyPoints, 6, 180, 2);
  if (teachTitle.length < 2 || teachBody.length < 20 || !keyPoints) return null;
  const teach: LessonTeach = { title: teachTitle, body: teachBody, keyPoints, links: sanitizeLinks(teachRaw.links) };

  const exampleTitle = cleanText(exampleRaw.title, 90);
  const scenario = cleanText(exampleRaw.scenario, 420);
  const steps = cleanList(exampleRaw.steps, 8, 220, 2);
  const whyItWorks = cleanText(exampleRaw.whyItWorks, 360);
  const commonMistake = cleanText(exampleRaw.commonMistake, 300);
  if (
    exampleTitle.length < 2 ||
    scenario.length < 10 ||
    !steps ||
    whyItWorks.length < 10 ||
    commonMistake.length < 10
  ) {
    return null;
  }
  const example: LessonExample = { title: exampleTitle, scenario, steps, whyItWorks, commonMistake };

  const summary = cleanList(raw.summary, 6, 200, 2);
  if (!summary) return null;

  return { nodeId: '', domain: 'cognitive', teach, example, summary };
}

/* ---------- Tutor validation ---------- */

export function validateTutorAnswer(raw: unknown): TutorAnswer | null {
  if (!isRecord(raw)) return null;
  const answer = cleanText(raw.answer, 700);
  if (answer.length < 10) return null;
  const steps = cleanList(raw.steps, 4, 200, 0);
  if (!steps) return null;
  const followUp = cleanText(raw.followUp, 200);
  if (followUp.length < 4) return null;
  return { answer, steps, followUp, links: sanitizeLinks(raw.links) };
}

/** Runtime domain guard used by the lesson/tutor validators. */
export function asSkillDomain(value: unknown): SkillDomain | null {
  return value === 'cognitive' || value === 'chess' || value === 'gym' || value === 'guitar' ? value : null;
}

export { sanitizeReason as sanitizeServiceReason };
