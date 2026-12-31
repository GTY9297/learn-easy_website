import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import {
  AIResponseCache,
  MAX_AI_RETRIES,
  buildProviderRequestBodies,
  createAIMiddleware,
  handleAIRequest,
  readServerAIConfig,
  retryDelayMs,
  type AIMiddlewareDeps,
  type ServerEnv,
} from '../ai';
import {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_FALLBACK_MODEL,
  DEFAULT_GEMINI_MODEL,
  QUESTIONS_JSON_SCHEMA,
  TREE_JSON_SCHEMA,
  expectedQuestionCount,
} from '../../src/lib/schema';
import { distributeLevels, roadmapPlan } from '../../src/lib/curriculum';
import { fallbackTreeFor, validateLearningTree } from '../../src/lib/tree';
import { fallbackQuestions } from '../../src/lib/demo';
import type { LessonInput, TopicQuizInput, TreeInput, TutorInput } from '../../src/types';

const baseInput: TreeInput = {
  skill: 'Python',
  level: 'Know the basics',
  goal: 'Finish a project',
  deadline: '6 months',
  constraints: ['Project-first'],
  learnerName: 'Pranav',
  minutesPerSession: 20,
  activeDaysPerWeek: 5,
  scope: 'full',
};

/** Urgent, sparse, concise, advanced input — exercises a different dynamic budget. */
const urgentInput: TreeInput = {
  skill: 'Rust',
  level: 'Advanced',
  goal: 'Level up at work',
  deadline: '1 month',
  constraints: [],
  learnerName: 'Ada',
  minutesPerSession: 5,
  activeDaysPerWeek: 2,
  scope: 'full',
};

const baseQuizInput: TopicQuizInput = {
  ...baseInput,
  branchId: 'core-moves',
  branchTitle: 'Core Python moves',
  nodeId: 'trace-a-worked-example',
  nodeTitle: 'Trace a worked example',
};

const urgentQuizInput: TopicQuizInput = {
  ...urgentInput,
  branchId: 'edge-lab',
  branchTitle: 'Edge case lab',
  nodeId: 'borrow-checker-traps',
  nodeTitle: 'Borrow checker traps',
};

const lessonInput: LessonInput = {
  ...baseQuizInput,
  domain: 'cognitive',
};

const tutorInput: TutorInput = {
  question: 'Why does predicting the output first help?',
  skill: 'Python',
  level: 'Know the basics',
  nodeId: 'trace-a-worked-example',
  nodeTitle: 'Trace a worked example',
  step: 'teach',
  domain: 'cognitive',
};

const SECRET_GEMINI = 'AIzaSuperSecretGeminiKey123456';

/** Plan-scaled live tree fixture: exact branch count and level count for the input. */
function rawLiveTree(input: TreeInput = baseInput) {
  const plan = roadmapPlan(input);
  const counts = distributeLevels(plan.targetLevels, plan.branchCount);
  const baseIds = [
    'api-basics',
    'data-shaping',
    'render-ui',
    'polish-share',
    'ship-demo',
    'teach-back',
    'stretch-lab',
    'real-world-build',
  ];
  const baseTitles = [
    'API basics',
    'Shape the data',
    'Render a small UI',
    'Polish and share',
    'Ship the demo',
    'Teach it back',
    'Stretch lab',
    'Real-world build',
  ];
  // Plans with a large 1:1 quest floor need more than 8 branches; repeat the
  // blueprint with unique ids so the fixture stays valid for any input.
  const branchIds = Array.from({ length: plan.branchCount }, (_, index) =>
    index < baseIds.length ? baseIds[index]! : `${baseIds[index % baseIds.length]!}-stage-${Math.floor(index / baseIds.length) + 1}`,
  );
  const branchTitles = Array.from({ length: plan.branchCount }, (_, index) =>
    index < baseTitles.length ? baseTitles[index]! : `${baseTitles[index % baseTitles.length]!} · Stage ${Math.floor(index / baseTitles.length) + 1}`,
  );
  return {
    goal: 'Ship a small weather dashboard in Python',
    learnerName: 'Model Wrote This',
    startingLevel: 'Expert',
    constraints: ['Wrong constraint'],
    branches: counts.map((count, branchIndex) => ({
      id: branchIds[branchIndex]!,
      title: branchTitles[branchIndex]!,
      nodes: Array.from({ length: count }, (_, nodeIndex) => ({
        id: `b${branchIndex + 1}-level-${nodeIndex + 1}`,
        title: `Branch ${branchIndex + 1} level ${nodeIndex + 1}`,
      })),
    })),
    prereqs: ['Basic Python syntax'],
  };
}

const QUESTION_DRAFTS = [
  {
    id: 'trace-first',
    prompt: 'What is the first step when tracing a worked example?',
    options: ['Predict the output', 'Memorize the code', 'Skip to the end', 'Change the language'],
    answerIndex: 0,
    explanation: 'Predicting before running keeps the trace active; memorizing only builds familiarity.',
    hint: 'Decide what you expect before you run anything.',
  },
  {
    id: 'trace-second',
    prompt: 'Why compare each predicted step with the real output?',
    options: [
      'It makes the example longer',
      'It exposes the exact gap in your mental model',
      'It replaces practice',
      'It avoids reading errors',
    ],
    answerIndex: 1,
    explanation: 'The mismatch between prediction and reality pinpoints the misconception; everything else hides it.',
    hint: 'A mismatch is exactly where the learning is.',
  },
  {
    id: 'trace-third',
    prompt: 'What should you do after a prediction turns out wrong?',
    options: [
      'Ignore the mismatch and keep moving',
      'Find the exact line where your mental model diverged',
      'Memorize the whole example',
      'Restart the example from the top',
    ],
    answerIndex: 1,
    explanation: 'Locating the first divergent step turns the surprise into a precise, fixable gap.',
    hint: 'Name the exact step where your model slipped.',
  },
  {
    id: 'trace-fourth',
    prompt: 'Which habit keeps a traced example from fading by next week?',
    options: [
      'Reread it once tonight and stop',
      'Retrace it from memory after a short gap',
      'Copy the final answer twice',
      'Skip it until the deadline',
    ],
    answerIndex: 1,
    explanation: 'Spaced retrieval moves the procedure into durable memory; rereading only feels productive.',
    hint: 'Think about spacing and retrieval rather than rereading.',
  },
  {
    id: 'trace-fifth',
    prompt: 'You have five focused minutes for a trace drill. What is the best plan?',
    options: [
      'Watch two long videos',
      'Trace one tiny snippet and check each step',
      'Read the whole chapter once',
      'Copy definitions until the timer ends',
    ],
    answerIndex: 1,
    explanation: 'A small active trace with step checks uses a short budget better than passive input.',
    hint: 'Protect the budget: pick the option with an active rep and a check.',
  },
  {
    id: 'trace-sixth',
    prompt: 'How should you record a mistake you fixed during a trace?',
    options: [
      'Ignore it because it is fixed',
      'Log the exact line and why it went wrong',
      'Delete the example',
      'Rewrite the whole program',
    ],
    answerIndex: 1,
    explanation: 'Logging the exact divergence lets a Rusty Check target that precise gap later.',
    hint: 'Capture the specific step that tripped you up.',
  },
];

function rawQuestions(count: number) {
  // Deep-copy: tests mutate individual drafts (e.g. delete hint) and must not leak.
  return {
    questions: QUESTION_DRAFTS.slice(0, count).map((draft) => ({ ...draft, options: [...draft.options] })),
  };
}

function rawLesson() {
  return {
    nodeId: 'model-supplied-node',
    domain: 'gym',
    teach: {
      title: 'Trace a worked example',
      body: 'Predict each line before running the code, then compare the real output with your prediction and name the first gap.',
      keyPoints: ['Predict before running', 'Compare every step', 'Name the first gap'],
      links: [
        { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/en-US/' },
        { title: 'Hallucinated Blog', url: 'https://evil.example.com/python' },
        { title: 'Insecure Wikipedia', url: 'http://wikipedia.org/wiki/Python' },
        { title: 'Credential Trick', url: 'https://user:pass@wikipedia.org/wiki/Python' },
        { title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Python' },
      ],
    },
    example: {
      title: 'Tracing a tiny loop',
      scenario: 'Predict the printed value of a small loop before running it.',
      steps: ['Read the loop bounds', 'Predict each iteration', 'Run and compare'],
      whyItWorks: 'Each mismatch isolates one broken mental-model step instead of a vague feeling of confusion.',
      commonMistake: 'Reading the whole output and nodding without comparing it to a prediction.',
    },
    summary: ['Predict first, then run.', 'Name the first divergent line.', 'Log the fixed mistake.'],
  };
}

function rawTutor() {
  return {
    answer: 'Predicting first gives your brain a concrete expectation to test against the real output, which exposes gaps.',
    steps: ['Pause before running', 'Write one prediction', 'Compare line by line'],
    followUp: 'What would you predict for the first loop iteration?',
    links: [
      { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/en-US/' },
      { title: 'Bad Link', url: 'https://not-allowed.example.org/lesson' },
    ],
  };
}

function chatResponse(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function requestOf(fetchImpl: ReturnType<typeof vi.fn>, index: number): RecordedRequest {
  const call = fetchImpl.mock.calls[index] as unknown as [string, RequestInit];
  return {
    url: call[0],
    headers: call[1].headers as Record<string, string>,
    body: JSON.parse(String(call[1].body)) as Record<string, unknown>,
  };
}

const noSleep = () => Promise.resolve();

/* ====================================================================== */
/* Configuration                                                          */
/* ====================================================================== */

describe('readServerAIConfig', () => {
  it('returns no providers for empty, whitespace-only or unknown env names', () => {
    expect(readServerAIConfig({}).providers).toEqual([]);
    expect(
      readServerAIConfig({
        VITE_AI_API_KEY: 'legacy',
        VITE_GEMINI_API_KEY: 'legacy',
        TOPBILLING_API_KEY: 'tb',
        GEMINI_API_KEY: '   ',
      }).providers,
    ).toEqual([]);
  });

  it('defaults to the cheap gemini-3.5-flash-lite model with the gemini-2.5-flash-lite fallback', () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(DEFAULT_GEMINI_FALLBACK_MODEL).toBe('gemini-2.5-flash-lite');
    expect(readServerAIConfig({ GEMINI_API_KEY: '  g-key  ' }).providers).toEqual([
      {
        name: 'gemini',
        apiKey: 'g-key',
        model: DEFAULT_GEMINI_MODEL,
        fallbackModel: DEFAULT_GEMINI_FALLBACK_MODEL,
        baseUrl: DEFAULT_GEMINI_BASE_URL,
      },
    ]);
    expect(
      readServerAIConfig({
        GEMINI_API_KEY: 'g-key',
        GEMINI_MODEL: '  g-model ',
        GEMINI_BASE_URL: ' https://g.test/v1 ',
      }).providers,
    ).toEqual([
      {
        name: 'gemini',
        apiKey: 'g-key',
        model: 'g-model',
        fallbackModel: DEFAULT_GEMINI_FALLBACK_MODEL,
        baseUrl: 'https://g.test/v1',
      },
    ]);
  });

  it('omits the fallback model when it duplicates the primary model', () => {
    const providers = readServerAIConfig({
      GEMINI_API_KEY: 'g-key',
      GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL,
    }).providers;
    expect(providers[0]?.model).toBe(DEFAULT_GEMINI_FALLBACK_MODEL);
    expect(providers[0]?.fallbackModel).toBeUndefined();
    expect('fallbackModel' in (providers[0] ?? {})).toBe(false);
    expect(DEFAULT_GEMINI_FALLBACK_MODEL).not.toBe(DEFAULT_GEMINI_MODEL);
  });

  it('ignores legacy VITE_GEMINI_* names completely', () => {
    expect(
      readServerAIConfig({
        VITE_GEMINI_API_KEY: ' legacy-key ',
        VITE_GEMINI_MODEL: ' legacy-model ',
        VITE_GEMINI_BASE_URL: ' https://legacy.test/v1 ',
      }).providers,
    ).toEqual([]);
    const primaryWins = readServerAIConfig({
      GEMINI_API_KEY: 'primary-key',
      VITE_GEMINI_API_KEY: 'legacy-key',
      VITE_GEMINI_MODEL: 'legacy-model',
      VITE_GEMINI_BASE_URL: 'https://legacy.test/v1',
    }).providers;
    expect(primaryWins).toHaveLength(1);
    expect(primaryWins[0]?.apiKey).toBe('primary-key');
    expect(primaryWins[0]?.model).toBe(DEFAULT_GEMINI_MODEL);
    expect(primaryWins[0]?.baseUrl).toBe(DEFAULT_GEMINI_BASE_URL);
  });

  it('ignores TOPBILLING_* secondary provider variables', () => {
    expect(readServerAIConfig({ TOPBILLING_API_KEY: 'tb-key', TOPBILLING_MODEL: 'tb-model' }).providers).toEqual([]);
    expect(
      readServerAIConfig({
        GEMINI_API_KEY: 'g-key',
        TOPBILLING_API_KEY: 'tb-key',
        TOPBILLING_MODEL: 'tb-model',
        TOPBILLING_FALLBACK_MODEL: 'tb-fallback',
        TOPBILLING_BASE_URL: 'https://tb.test/v1',
      }).providers.map((provider) => [provider.name, provider.model, provider.fallbackModel, provider.baseUrl]),
    ).toEqual([['gemini', DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_FALLBACK_MODEL, DEFAULT_GEMINI_BASE_URL]]);
  });
});

describe('retryDelayMs', () => {
  it('backs off ~1s / 2s / 4s with up to 250ms jitter', () => {
    expect(MAX_AI_RETRIES).toBe(3);
    expect([0, 1, 2].map((attempt) => retryDelayMs(attempt, () => 0))).toEqual([1000, 2000, 4000]);
    expect([0, 1, 2].map((attempt) => retryDelayMs(attempt, () => 0.9999))).toEqual([1249, 2249, 4249]);
    expect(retryDelayMs(0, () => 1)).toBe(1250);
    expect(retryDelayMs(0, () => -1)).toBe(1000);
    expect(retryDelayMs(0, () => 0.5)).toBe(1125);
  });
});

describe('provider request ladder', () => {
  it('builds strict json_schema → json_object → plain messages bodies without reasoning flags', () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    const bodies = buildProviderRequestBodies(
      'm',
      messages,
      'driftpath_tree',
      TREE_JSON_SCHEMA as unknown as Record<string, unknown>,
    );
    expect(bodies).toHaveLength(3);
    expect(bodies[0]?.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'driftpath_tree', strict: true, schema: TREE_JSON_SCHEMA },
    });
    expect(bodies[1]?.response_format).toEqual({ type: 'json_object' });
    expect('response_format' in (bodies[2] ?? {})).toBe(false);
    expect(Object.keys(bodies[2] ?? {}).sort()).toEqual(['messages', 'model']);
    for (const body of bodies) {
      for (const banned of ['reasoning', 'reasoning_effort', 'thinking', 'effort', 'max_tokens']) {
        expect(banned in body).toBe(false);
      }
    }
  });
});

/* ====================================================================== */
/* Tree generation                                                        */
/* ====================================================================== */

describe('server tree generation', () => {
  it('calls Gemini with strict JSON Schema and personalizes identity from the learner input', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env: { GEMINI_API_KEY: SECRET_GEMINI }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    if (!result.body.ok || !('tree' in result.body)) throw new Error('expected a tree');
    expect(result.body.provider).toBe('gemini');
    expect(result.body.tree.learnerName).toBe('Pranav');
    expect(result.body.tree.startingLevel).toBe('Know the basics');
    expect(result.body.tree.constraints).toEqual(['Project-first']);
    expect(result.body.tree.minutesPerSession).toBe(20);
    expect(result.body.tree.goal).toBe('Ship a small weather dashboard in Python');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const request = requestOf(fetchImpl, 0);
    expect(request.url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(request.headers.Authorization).toBe(`Bearer ${SECRET_GEMINI}`);
    expect(request.body.model).toBe(DEFAULT_GEMINI_MODEL);
    expect(request.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'driftpath_tree', strict: true },
    });
    const sent = JSON.stringify(request.body.messages);
    expect(sent).toContain('Pranav');
    expect(sent).toContain('Project-first');
    expect(sent).toContain('20 minutes per session');
    expect(sent).toContain('5 active days per week');
    expect(sent).not.toContain(SECRET_GEMINI);
    expect(JSON.stringify(result.body)).not.toContain(SECRET_GEMINI);
  });

  it('walks the format ladder when a gateway rejects json_schema and json_object', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(400, 'response_format json_schema is not supported'))
      .mockResolvedValueOnce(errorResponse(400, 'response_format is not supported for this model'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));

    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch, random: () => 0 },
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(requestOf(fetchImpl, 0).body.response_format).toMatchObject({ type: 'json_schema' });
    expect(requestOf(fetchImpl, 1).body.response_format).toEqual({ type: 'json_object' });
    expect('response_format' in requestOf(fetchImpl, 2).body).toBe(false);
  });

  it('does not retry unrelated 400s and surfaces bad-request with the attempt record', async () => {
    const fetchImpl = vi.fn(async () => errorResponse(400, 'Unknown field: model'));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      ok: false,
      error: { code: 'bad-request', reason: 'Unknown field: model', status: 400 },
      attempts: [
        {
          provider: 'gemini',
          model: DEFAULT_GEMINI_FALLBACK_MODEL,
          code: 'bad-request',
          reason: 'Unknown field: model',
          status: 400,
          retries: 0,
        },
      ],
      retries: 0,
    });
  });

  it('treats an unrelated 400 as non-retryable on the model and still tries the fallback model', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(400, 'Unknown field: model'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));
    const sleep = vi.fn(noSleep);
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep,
      },
    );
    expect(result.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(requestOf(fetchImpl, 1).body.model).toBe(DEFAULT_GEMINI_FALLBACK_MODEL);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('returns 502 invalid-response when the only provider returns a malformed tree', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify({ goal: 'x' })));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.status).toBe(502);
    expect(result.body).toEqual({
      ok: false,
      error: {
        code: 'invalid-response',
        reason: `Gemini (${DEFAULT_GEMINI_MODEL}): The live response did not match the Learning Tree schema. (HTTP 502) · Gemini (${DEFAULT_GEMINI_FALLBACK_MODEL}): The live response did not match the Learning Tree schema. (HTTP 502)`,
        status: 502,
      },
      attempts: [
        {
          provider: 'gemini',
          model: DEFAULT_GEMINI_MODEL,
          code: 'invalid-response',
          reason: 'The live response did not match the Learning Tree schema.',
          status: 502,
          retries: 0,
        },
        {
          provider: 'gemini',
          model: DEFAULT_GEMINI_FALLBACK_MODEL,
          code: 'invalid-response',
          reason: 'The live response did not match the Learning Tree schema.',
          status: 502,
          retries: 0,
        },
      ],
      retries: 0,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('rejects a tree whose level count is outside the scaled roadmap range on both models', async () => {
    const tooSmall = rawLiveTree();
    tooSmall.branches = tooSmall.branches.slice(0, 3).map((branch) => ({ ...branch, nodes: branch.nodes.slice(0, 2) }));
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(tooSmall)));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.status).toBe(502);
    if (result.body.ok) throw new Error('expected failure');
    expect(result.body.error.code).toBe('invalid-response');
  });
});

/* ====================================================================== */
/* Retry / backoff / fallback ladder                                      */
/* ====================================================================== */

describe('503/429 retry ladder', () => {
  it('retries 429/503 up to 3 times with ~1s/2s/4s backoff and returns the success', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(429, 'Busy'))
      .mockResolvedValueOnce(errorResponse(503, 'Unavailable'))
      .mockResolvedValueOnce(errorResponse(429, 'Still busy'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));
    const sleep = vi.fn(noSleep);

    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep,
        random: () => 0,
      },
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 4000]);
    for (let index = 0; index < 4; index += 1) {
      expect(requestOf(fetchImpl, index).body.model).toBe(DEFAULT_GEMINI_MODEL);
    }
  });

  it('applies jitter from the injected random source', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(503, 'Unavailable'))
      .mockResolvedValueOnce(errorResponse(503, 'Unavailable'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));
    const sleep = vi.fn(noSleep);
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep,
        random: () => 0.5,
      },
    );
    expect(result.body.ok).toBe(true);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1125, 2125]);
  });

  it('moves to the fallback model after exhausting retries on the primary model', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(503, 'Overloaded'))
      .mockResolvedValueOnce(errorResponse(503, 'Overloaded'))
      .mockResolvedValueOnce(errorResponse(429, 'Busy'))
      .mockResolvedValueOnce(errorResponse(503, 'Overloaded'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));
    const sleep = vi.fn(noSleep);

    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep,
        random: () => 0,
      },
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    if (result.body.ok && 'tree' in result.body) expect(result.body.provider).toBe('gemini');
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect([0, 1, 2, 3, 4].map((index) => requestOf(fetchImpl, index).body.model)).toEqual([
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_FALLBACK_MODEL,
    ]);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 4000]);
  });

  it('does not retry non-retryable errors and moves straight to the fallback model', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(400, 'Unknown field: model'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));
    const sleep = vi.fn(noSleep);
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep,
      },
    );
    expect(result.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(requestOf(fetchImpl, 1).body.model).toBe(DEFAULT_GEMINI_FALLBACK_MODEL);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('falls back to gemini-2.5-flash-lite after both Gemini models exhaust their retries, with no secondary provider', async () => {
    const env: ServerEnv = {
      GEMINI_API_KEY: 'g-key',
      TOPBILLING_API_KEY: 'tb-key',
      TOPBILLING_MODEL: 'tb-model',
    };
    // maxRetries:1 → 2 tries per model: primary ×2 (503), fallback ×2 (429), then the 5th call would never happen.
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(503, 'Overloaded'))
      .mockResolvedValueOnce(errorResponse(503, 'Overloaded'))
      .mockResolvedValueOnce(errorResponse(429, 'Busy'))
      .mockResolvedValueOnce(errorResponse(429, 'Busy'))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawLiveTree())));
    const sleep = vi.fn(noSleep);

    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env, fetchImpl: fetchImpl as unknown as typeof fetch, sleep, random: () => 0, maxRetries: 1 },
    );

    expect(result.status).toBe(429);
    expect(result.body.ok).toBe(false);
    if (result.body.ok) throw new Error('expected failure');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect([0, 1, 2, 3].map((index) => requestOf(fetchImpl, index).body.model)).toEqual([
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_MODEL,
      DEFAULT_GEMINI_FALLBACK_MODEL,
      DEFAULT_GEMINI_FALLBACK_MODEL,
    ]);
    for (let index = 0; index < 4; index += 1) {
      expect(requestOf(fetchImpl, index).url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      expect(requestOf(fetchImpl, index).headers.Authorization).toBe('Bearer g-key');
    }
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 1000]);
  });

  it('ignores TOPBILLING_API_KEY and never uses a second key when Gemini succeeds', async () => {
    const env: ServerEnv = { GEMINI_API_KEY: 'g-key', TOPBILLING_API_KEY: 'tb-key' };
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.body.ok).toBe(true);
    if (result.body.ok && 'tree' in result.body) expect(result.body.provider).toBe('gemini');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(requestOf(fetchImpl, 0).headers.Authorization).toBe('Bearer g-key');
  });

  it('reports the last failing status, joined reasons, per-model attempts and retries, with the key redacted', async () => {
    const env: ServerEnv = { GEMINI_API_KEY: SECRET_GEMINI };
    // 4 calls: primary 429×2 (retry once) → fallback 503×2 (retry once).
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(429, `Busy with key ${SECRET_GEMINI}`))
      .mockResolvedValueOnce(errorResponse(429, `Busy with key ${SECRET_GEMINI}`))
      .mockResolvedValueOnce(errorResponse(503, `Down with bearer ${SECRET_GEMINI}`))
      .mockResolvedValueOnce(errorResponse(503, `Down with bearer ${SECRET_GEMINI}`));
    const sleep = vi.fn(noSleep);

    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env, fetchImpl: fetchImpl as unknown as typeof fetch, sleep, random: () => 0, maxRetries: 1 },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 1000]);
    expect(result.status).toBe(503);
    expect(result.body.ok).toBe(false);
    if (result.body.ok) throw new Error('expected failure');
    expect(result.body.error.status).toBe(503);
    expect(result.body.error.code).toBe('server-error');
    expect(result.body.retries).toBe(2);
    expect(result.body.error.reason).toContain(`Gemini (${DEFAULT_GEMINI_MODEL}):`);
    expect(result.body.error.reason).toContain(`Gemini (${DEFAULT_GEMINI_FALLBACK_MODEL}):`);
    expect(result.body.error.reason).toContain('HTTP 429');
    expect(result.body.error.reason).toContain('HTTP 503');
    expect(result.body.error.reason.length).toBeLessThanOrEqual(290);
    expect(result.body.error.reason).not.toMatch(/[\r\n\t]/);

    expect(
      result.body.attempts?.map((attempt) => [attempt.provider, attempt.model, attempt.code, attempt.status, attempt.retries]),
    ).toEqual([
      ['gemini', DEFAULT_GEMINI_MODEL, 'rate-limited', 429, 1],
      ['gemini', DEFAULT_GEMINI_FALLBACK_MODEL, 'server-error', 503, 1],
    ]);

    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(SECRET_GEMINI);
    expect(serialized).toContain('[redacted]');
  });

  it('returns the single-attempt reason verbatim when only one model is configured', async () => {
    const fetchImpl = vi.fn(async () => errorResponse(400, 'Unknown field: model'));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );
    expect(result.status).toBe(400);
    if (result.body.ok) throw new Error('expected failure');
    expect(result.body.error.reason).toBe('Unknown field: model');
    expect(result.body.attempts).toHaveLength(1);
  });

  it('reports the final failing status when a 429 primary is followed by a non-retryable fallback model error', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(429, 'Busy'))
      .mockResolvedValueOnce(errorResponse(400, 'Unknown field: parameter'));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: noSleep,
        maxRetries: 0,
      },
    );
    expect(result.status).toBe(400);
    if (result.body.ok) throw new Error('expected failure');
    expect(result.body.error.code).toBe('bad-request');
    expect(result.body.error.reason).toContain(`Gemini (${DEFAULT_GEMINI_MODEL}): Busy (HTTP 429)`);
    expect(result.body.error.reason).toContain(`Gemini (${DEFAULT_GEMINI_FALLBACK_MODEL}): Unknown field: parameter (HTTP 400)`);
  });
});

/* ====================================================================== */
/* Demo fallback, missing key, bad input, network, abort                  */
/* ====================================================================== */

describe('handleAIRequest edge paths', () => {
  it('serves the deterministic Demo Fallback per route when fallback:true, without any provider key or fetch', async () => {
    const fetchImpl = vi.fn(async () => chatResponse('{}'));

    const treeRes = await handleAIRequest('tree', { input: baseInput, fallback: true }, { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(treeRes.status).toBe(200);
    expect(treeRes.body.ok).toBe(true);
    if (!treeRes.body.ok || !('tree' in treeRes.body)) throw new Error('expected demo tree');
    expect(treeRes.body.provider).toBe('demo');
    expect(treeRes.body.tree).toEqual(validateLearningTree(fallbackTreeFor(baseInput), baseInput));
    expect(validateLearningTree(treeRes.body.tree, baseInput)).not.toBeNull();

    const questionsRes = await handleAIRequest('questions', { input: baseQuizInput, fallback: true }, { env: {} });
    if (!questionsRes.body.ok || !('questions' in questionsRes.body)) throw new Error('expected demo questions');
    expect(questionsRes.body.provider).toBe('demo');
    expect(questionsRes.body.questions).toHaveLength(expectedQuestionCount(baseQuizInput));
    expect(questionsRes.body.questions).toEqual(fallbackQuestions(baseQuizInput));

    const urgentRes = await handleAIRequest('questions', { input: urgentQuizInput, fallback: true }, { env: {} });
    if (!urgentRes.body.ok || !('questions' in urgentRes.body)) throw new Error('expected demo questions');
    expect(urgentRes.body.questions).toHaveLength(expectedQuestionCount(urgentQuizInput));

    const lessonRes = await handleAIRequest('lesson', { input: { ...lessonInput, domain: 'guitar' }, fallback: true }, { env: {} });
    if (!lessonRes.body.ok || !('lesson' in lessonRes.body)) throw new Error('expected demo lesson');
    expect(lessonRes.body.provider).toBe('demo');
    expect(lessonRes.body.lesson.domain).toBe('guitar');
    expect(lessonRes.body.lesson.nodeId).toBe(lessonInput.nodeId);
    expect(lessonRes.body.lesson.teach.body).not.toMatch(/camera|webcam|form tracking/i);

    const tutorRes = await handleAIRequest('tutor', { input: { ...tutorInput, domain: 'gym' }, fallback: true }, { env: {} });
    if (!tutorRes.body.ok || !('answer' in tutorRes.body)) throw new Error('expected demo answer');
    expect(tutorRes.body.provider).toBe('demo');
    expect(tutorRes.body.answer.answer.length).toBeGreaterThan(20);
    for (const link of [...tutorRes.body.answer.links, ...lessonRes.body.lesson.teach.links]) {
      expect(link.url.startsWith('https://')).toBe(true);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects bad input with 400 even when fallback:true is requested', async () => {
    const fetchImpl = vi.fn(async () => chatResponse('{}'));
    const bad = await handleAIRequest('tree', { input: { skill: 'A' }, fallback: true }, { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({
      ok: false,
      error: { code: 'bad-request', reason: 'Request input did not match the expected schema.', status: 400 },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps missing configuration to 503 missing-key with the demo hint and no provider names', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    const missing = await handleAIRequest(
      'tree',
      { input: baseInput },
      { env: { VITE_AI_API_KEY: 'legacy', VITE_GEMINI_MODEL: 'legacy-model' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(missing.status).toBe(503);
    expect(missing.body).toEqual({
      ok: false,
      error: {
        code: 'missing-key',
        reason: 'Live AI is not configured on the server. Retry later or use Demo Fallback.',
        status: 503,
      },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects VITE_GEMINI_API_KEY with 503 missing-key and no provider call', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { VITE_GEMINI_API_KEY: SECRET_GEMINI, VITE_GEMINI_MODEL: 'legacy-model', TOPBILLING_API_KEY: 'tb-key' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );
    expect(result.status).toBe(503);
    if (result.body.ok) throw new Error('expected failure');
    expect(result.body.error.code).toBe('missing-key');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects malformed inputs for every route without calling a provider', async () => {
    const fetchImpl = vi.fn(async () => chatResponse('{}'));
    const options = { env: { GEMINI_API_KEY: SECRET_GEMINI }, fetchImpl: fetchImpl as unknown as typeof fetch };
    const cases: Array<[Parameters<typeof handleAIRequest>[0], unknown]> = [
      ['tree', { input: { skill: 'A' } }],
      ['tree', { input: { ...baseInput, minutesPerSession: 4 } }],
      ['tree', { input: { ...baseInput, minutesPerSession: 121 } }],
      ['tree', { input: { ...baseInput, minutesPerSession: '20' } }],
      ['tree', { input: { ...baseInput, activeDaysPerWeek: 0 } }],
      ['tree', { input: { ...baseInput, activeDaysPerWeek: 8 } }],
      ['tree', { input: { ...baseInput, scope: 'half' } }],
      ['tree', { input: { ...baseInput, constraints: ['a', 'b', 'c'] } }],
      ['tree', { input: { ...baseInput, learnerName: 'x'.repeat(25) } }],
      ['questions', { input: baseInput }],
      ['questions', { input: { ...baseQuizInput, nodeTitle: '' } }],
      ['lesson', { input: { ...baseQuizInput, domain: 'painting' } }],
      ['lesson', { input: baseQuizInput }],
      ['tutor', { input: { ...tutorInput, question: 'hi' } }],
      ['tutor', { input: { ...tutorInput, step: 'quiz' } }],
      ['tutor', { input: { ...tutorInput, domain: 'cooking' } }],
      ['tutor', { input: { ...tutorInput, nodeId: '' } }],
      ['tree', null],
      ['tree', {}],
    ];
    for (const [kind, payload] of cases) {
      const result = await handleAIRequest(kind, payload, options);
      expect(result.status, `${kind} ${JSON.stringify(payload)}`).toBe(400);
      expect(result.body.ok).toBe(false);
      if (!result.body.ok) {
        expect(result.body.error.code).toBe('bad-request');
        expect(result.body.error.reason).toBe('Request input did not match the expected schema.');
      }
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('accepts the legacy dailyMinutes alias and normalizes omitted budget fields', async () => {
    // A 3-branch slice (≈20 levels) is far below the 60-minute plan floor (≥ 110).
    const tooSmall = rawLiveTree();
    tooSmall.branches = tooSmall.branches.slice(0, 3);
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(tooSmall)));
    const legacyPayload = {
      skill: 'Python',
      level: 'Know the basics',
      goal: 'Finish a project',
      deadline: '6 months',
      constraints: [],
      learnerName: 'Pranav',
      dailyMinutes: 60,
    };
    const result = await handleAIRequest(
      'tree',
      { input: legacyPayload },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    // The sliced fixture is too small for the 60-minute plan's quest floor, so
    // validation rejects it — which proves the legacy alias was read as 60 minutes.
    expect(result.status).toBe(502);
    const sent = JSON.stringify(requestOf(fetchImpl, 0).body.messages);
    expect(sent).toContain('60 minutes per session');
    expect(sent).toContain('5 active days per week');
    expect(sent).toContain('full scope');

    const badAlias = await handleAIRequest(
      'tree',
      { input: { ...legacyPayload, dailyMinutes: 4 } },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(badAlias.status).toBe(400);
  });

  it('maps network failures to 503 offline without retrying', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(503);
    expect(result.body).toEqual({
      ok: false,
      error: { code: 'offline', reason: 'Network request failed.', status: 503 },
      attempts: [
        {
          provider: 'gemini',
          model: DEFAULT_GEMINI_FALLBACK_MODEL,
          code: 'offline',
          reason: 'Network request failed.',
          status: 503,
          retries: 0,
        },
      ],
      retries: 0,
    });
  });

  it('maps non-JSON and empty-message bodies to 502 invalid-response', async () => {
    const emptyChoices = vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    const noMessage = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: emptyChoices as unknown as typeof fetch,
      },
    );
    expect(noMessage.status).toBe(502);
    if (noMessage.body.ok) throw new Error('expected failure');
    expect(noMessage.body.error.reason).toBe('The response did not include a message.');

    const html = vi.fn(async () => new Response('<html>gateway</html>', { status: 200 }));
    const notJson = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: html as unknown as typeof fetch,
      },
    );
    expect(notJson.status).toBe(502);
    if (notJson.body.ok) throw new Error('expected failure');
    expect(notJson.body.error.reason).toBe('The response body was not valid JSON.');

    const garbage = vi.fn(async () => chatResponse('not json at all'));
    const badContent = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: garbage as unknown as typeof fetch,
      },
    );
    expect(badContent.status).toBe(502);
    if (badContent.body.ok) throw new Error('expected failure');
    expect(badContent.body.error.reason).toBe('The response was not valid JSON.');
  });

  it('rejects bad requests whose error text merely mentions a key after it has been redacted', async () => {
    const fetchImpl = vi.fn(async () => errorResponse(401, `Invalid API key ${SECRET_GEMINI}`));
    const result = await handleAIRequest(
      'tree',
      { input: baseInput },
      {
        env: { GEMINI_API_KEY: SECRET_GEMINI, GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    );
    expect(result.status).toBe(401);
    if (result.body.ok) throw new Error('expected failure');
    expect(result.body.error.code).toBe('auth');
    expect(result.body.error.reason).toBe('Invalid API key [redacted]');
  });
});

describe('abort handling', () => {
  it('rejects with AbortError without calling a provider when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    await expect(
      handleAIRequest(
        'tree',
        { input: baseInput },
        { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('stops retrying when the signal aborts during the backoff sleep', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => errorResponse(503, 'Overloaded'));
    const sleep = vi.fn(async () => {
      controller.abort();
    });
    await expect(
      handleAIRequest(
        'tree',
        { input: baseInput },
        {
          env: { GEMINI_API_KEY: 'g-key' },
          fetchImpl: fetchImpl as unknown as typeof fetch,
          signal: controller.signal,
          sleep,
          random: () => 0,
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('propagates an AbortError thrown by fetch instead of converting it to offline', async () => {
    const fetchImpl = vi.fn(async () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      throw error;
    });
    await expect(
      handleAIRequest(
        'tree',
        { input: baseInput },
        { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

/* ====================================================================== */
/* Questions                                                              */
/* ====================================================================== */

describe('server mastery-question generation', () => {
  it('uses the strict questions schema and returns the exact dynamic count with hint fields', async () => {
    const count = expectedQuestionCount(baseQuizInput);
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawQuestions(count))));
    const result = await handleAIRequest(
      'questions',
      { input: baseQuizInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    if (!result.body.ok || !('questions' in result.body)) throw new Error('expected questions');
    expect(result.body.provider).toBe('gemini');
    expect(result.body.questions).toHaveLength(count);
    expect(result.body.questions[0]?.hint).toBe('Decide what you expect before you run anything.');
    expect(result.body.questions.every((question) => question.hint.length >= 4)).toBe(true);
    expect(result.body.questions.every((question) => !('pippinCue' in question))).toBe(true);

    const request = requestOf(fetchImpl, 0);
    expect(request.body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'driftpath_questions', strict: true, schema: QUESTIONS_JSON_SCHEMA },
    });
    const sent = JSON.stringify(request.body.messages);
    expect(sent).toContain('Trace a worked example');
    expect(sent).toContain('Core Python moves');
    expect(sent).toContain(`Write exactly ${count} questions`);
    expect(sent).not.toContain('pippinCue');
    expect(sent).not.toMatch(/Pippin/i);
  });

  it('computes the budget from urgency, active days and depth instead of hardcoding 5', async () => {
    const baseCount = expectedQuestionCount(baseQuizInput);
    const urgentCount = expectedQuestionCount(urgentQuizInput);
    // Every session has three tiers, so the floor is 3 checks; longer sessions scale up.
    expect(baseCount).toBe(3);
    expect(urgentCount).toBe(3);
    expect(expectedQuestionCount({ ...baseQuizInput, minutesPerSession: 30 })).toBeGreaterThan(baseCount);
    expect(expectedQuestionCount({ ...baseQuizInput, minutesPerSession: 60 })).toBe(10);

    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawQuestions(urgentCount))));
    const result = await handleAIRequest(
      'questions',
      { input: urgentQuizInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.status).toBe(200);
    if (!result.body.ok || !('questions' in result.body)) throw new Error('expected questions');
    expect(result.body.questions).toHaveLength(urgentCount);

    const schema = requestOf(fetchImpl, 0).body.response_format as {
      json_schema: { schema: { properties: { questions: { minItems: number; maxItems: number } } } };
    };
    expect(schema.json_schema.schema.properties.questions.minItems).toBe(urgentCount);
    expect(schema.json_schema.schema.properties.questions.maxItems).toBe(urgentCount);
    const sent = JSON.stringify(requestOf(fetchImpl, 0).body.messages);
    expect(sent).toContain(`Write exactly ${urgentCount} questions`);
    expect(sent).toContain('2 active days per week');
    expect(sent).toContain('5 min/session');
    expect(sent).toContain('Quick-check mode');
  });

  it('rejects a set with the wrong count or a missing hint and falls through to the next model', async () => {
    const count = expectedQuestionCount(baseQuizInput);
    const wrongCount = rawQuestions(count === 5 ? 4 : count + 1);
    const noHint = rawQuestions(count);
    delete (noHint.questions[0] as { hint?: string }).hint;
    const legacyCue = rawQuestions(count);
    delete (legacyCue.questions[0] as { hint?: string }).hint;
    (legacyCue.questions[0] as Record<string, unknown>).pippinCue = 'Old field only';

    const cases = [wrongCount, noHint, legacyCue];
    for (const payload of cases) {
      const onlyGemini = vi.fn(async () => chatResponse(JSON.stringify(payload)));
      const failed = await handleAIRequest(
        'questions',
        { input: baseQuizInput },
        {
          env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
          fetchImpl: onlyGemini as unknown as typeof fetch,
        },
      );
      expect(failed.status).toBe(502);
      expect(failed.body.ok).toBe(false);
      if (!failed.body.ok) {
        expect(failed.body.error.code).toBe('invalid-response');
        expect(failed.body.error.reason).toContain('mastery-question schema');
      }
    }

    const rescuedFetch = vi
      .fn()
      .mockResolvedValueOnce(chatResponse(JSON.stringify(noHint)))
      .mockResolvedValueOnce(chatResponse(JSON.stringify(rawQuestions(count))));
    const rescued = await handleAIRequest(
      'questions',
      { input: baseQuizInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: rescuedFetch as unknown as typeof fetch },
    );
    expect(rescued.status).toBe(200);
    expect(rescued.body.ok).toBe(true);
    expect(requestOf(rescuedFetch, 1).body.model).toBe(DEFAULT_GEMINI_FALLBACK_MODEL);
  });

  it('rejects duplicate options, duplicate prompts and out-of-range answer indexes', async () => {
    const count = expectedQuestionCount(baseQuizInput);
    const variants = [0, 1, 2].map((variant) => {
      const payload = rawQuestions(count);
      if (variant === 0) payload.questions[0]!.options = ['Same', 'same', 'Other', 'Fourth'];
      if (variant === 1) payload.questions[1]!.prompt = payload.questions[0]!.prompt;
      if (variant === 2) (payload.questions[0] as { answerIndex: number }).answerIndex = 4;
      return payload;
    });
    for (const payload of variants) {
      const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(payload)));
      const result = await handleAIRequest(
        'questions',
        { input: baseQuizInput },
        {
          env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
          fetchImpl: fetchImpl as unknown as typeof fetch,
        },
      );
      expect(result.status).toBe(502);
    }
  });
});

/* ====================================================================== */
/* Lesson + tutor validation and link allowlisting                        */
/* ====================================================================== */

describe('server lesson generation', () => {
  it('returns a validated lesson with only allowlisted https links and the input identity', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLesson())));
    const result = await handleAIRequest(
      'lesson',
      { input: lessonInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    if (!result.body.ok || !('lesson' in result.body)) throw new Error('expected lesson');
    expect(result.body.provider).toBe('gemini');
    expect(result.body.lesson.nodeId).toBe(lessonInput.nodeId);
    expect(result.body.lesson.domain).toBe('cognitive');
    expect(result.body.lesson.teach.links).toEqual([
      { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/en-US/' },
      { title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Python' },
    ]);

    const request = requestOf(fetchImpl, 0);
    expect(request.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'driftpath_lesson', strict: true },
    });
    const sent = JSON.stringify(request.body.messages);
    expect(sent).toContain('Cognitive Mode');
    expect(sent).toContain('developer.mozilla.org');
    expect(sent).toContain('Never invent URLs');
  });

  it('adds domain-specific guidance for gym, guitar and chess without claiming camera tracking', async () => {
    const cases: Array<[LessonInput['domain'], RegExp]> = [
      ['gym', /never claim the app watches form or uses a camera/i],
      ['guitar', /tempo ladders \(BPM\)/i],
      ['chess', /Chess Mode \(beta\)/i],
    ];
    for (const [domain, pattern] of cases) {
      const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLesson())));
      const result = await handleAIRequest(
        'lesson',
        { input: { ...lessonInput, domain } },
        {
          env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
          fetchImpl: fetchImpl as unknown as typeof fetch,
        },
      );
      expect(result.status).toBe(200);
      if (result.body.ok && 'lesson' in result.body) expect(result.body.lesson.domain).toBe(domain);
      expect(JSON.stringify(requestOf(fetchImpl, 0).body.messages)).toMatch(pattern);
    }
  });

  it('rejects malformed lessons with 502 invalid-response', async () => {
    const variants: Array<Record<string, unknown>> = [];
    const noSummary = rawLesson() as unknown as Record<string, unknown>;
    delete noSummary.summary;
    variants.push(noSummary);
    const shortBody = rawLesson();
    shortBody.teach.body = 'Too short.';
    variants.push(shortBody as unknown as Record<string, unknown>);
    const oneKeyPoint = rawLesson();
    oneKeyPoint.teach.keyPoints = ['Only one'];
    variants.push(oneKeyPoint as unknown as Record<string, unknown>);

    for (const payload of variants) {
      const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(payload)));
      const result = await handleAIRequest(
        'lesson',
        { input: lessonInput },
        {
          env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
          fetchImpl: fetchImpl as unknown as typeof fetch,
        },
      );
      expect(result.status).toBe(502);
      if (result.body.ok) throw new Error('expected failure');
      expect(result.body.error.reason).toBe('The live response did not match the lesson schema.');
    }
  });
});

describe('server tutor generation', () => {
  it('returns a validated tutor answer with disallowed links stripped', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawTutor())));
    const result = await handleAIRequest(
      'tutor',
      { input: tutorInput },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    if (!result.body.ok || !('answer' in result.body)) throw new Error('expected answer');
    expect(result.body.provider).toBe('gemini');
    expect(result.body.answer.followUp).toBe('What would you predict for the first loop iteration?');
    expect(result.body.answer.links).toEqual([{ title: 'MDN Web Docs', url: 'https://developer.mozilla.org/en-US/' }]);
    const request = requestOf(fetchImpl, 0);
    expect(request.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'driftpath_tutor', strict: true },
    });
    const sent = JSON.stringify(request.body.messages);
    expect(sent).toContain('Never reveal quiz answers');
    expect(sent).toContain('Never claim camera, video or form tracking');
  });

  it('scopes the tutor prompt to the latest mistake and accepts an optional latestMistake', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawTutor())));
    const result = await handleAIRequest(
      'tutor',
      { input: { ...tutorInput, latestMistake: 'I predicted the loop would stop after one pass.' } },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.status).toBe(200);
    const sent = JSON.stringify(requestOf(fetchImpl, 0).body.messages);
    expect(sent).toContain('Latest mistake to revisit: I predicted the loop would stop after one pass.');
    expect(sent).toContain('correct that exact error first');

    const bad = await handleAIRequest(
      'tutor',
      { input: { ...tutorInput, latestMistake: 42 } },
      { env: { GEMINI_API_KEY: 'g-key' }, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(bad.status).toBe(400);
  });

  it('rejects malformed tutor answers with 502 invalid-response', async () => {
    const noFollowUp = rawTutor() as unknown as Record<string, unknown>;
    delete noFollowUp.followUp;
    const shortAnswer = { ...rawTutor(), answer: 'Too short' };
    for (const payload of [noFollowUp, shortAnswer]) {
      const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(payload)));
      const result = await handleAIRequest(
        'tutor',
        { input: tutorInput },
        {
          env: { GEMINI_API_KEY: 'g-key', GEMINI_MODEL: DEFAULT_GEMINI_FALLBACK_MODEL },
          fetchImpl: fetchImpl as unknown as typeof fetch,
        },
      );
      expect(result.status).toBe(502);
      if (result.body.ok) throw new Error('expected failure');
      expect(result.body.error.reason).toBe('The live response did not match the tutor schema.');
    }
  });
});

/* ====================================================================== */
/* Node middleware                                                        */
/* ====================================================================== */

interface MockResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  headersSent: boolean;
  writableEnded: boolean;
  writeHead: (status: number, headers: Record<string, string>) => void;
  end: (chunk?: string) => void;
  json: () => unknown;
}

function mockReq(method: string, url: string, body?: string | Buffer): IncomingMessage {
  const chunks = body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body)];
  return {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  } as unknown as IncomingMessage;
}

function mockRes(): MockResponse {
  const res: MockResponse = {
    statusCode: 0,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers) {
      res.statusCode = status;
      res.headers = headers;
      res.headersSent = true;
    },
    end(chunk) {
      if (chunk) res.body += chunk;
      res.writableEnded = true;
    },
    json() {
      return JSON.parse(res.body) as unknown;
    },
  };
  return res;
}

async function waitForEnd(res: MockResponse, timeoutMs = 1500): Promise<void> {
  const started = Date.now();
  while (!res.writableEnded && Date.now() - started < timeoutMs) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  if (!res.writableEnded) throw new Error('middleware did not finish the response');
}

function invoke(
  middleware: ReturnType<typeof createAIMiddleware>,
  req: IncomingMessage,
  res: MockResponse,
): { nextCalled: boolean } {
  const state = { nextCalled: false };
  middleware(req, res as unknown as Parameters<typeof middleware>[1], () => {
    state.nextCalled = true;
  });
  return state;
}

const silentLogger: NonNullable<AIMiddlewareDeps['logger']> = { info: () => undefined, warn: () => undefined };

describe('AIResponseCache + handleAIRequest cache integration', () => {
  it('serves an identical prompt from cache without a second upstream call', async () => {
    const cache = new AIResponseCache({ ttlMs: 60_000 });
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = String(init?.body ?? '');
      return chatResponse(JSON.stringify(sent.includes('Rust') ? rawLiveTree(urgentInput) : rawLiveTree()));
    });
    const options = {
      env: { GEMINI_API_KEY: 'g-key' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      cache,
    };
    const first = await handleAIRequest('tree', { input: baseInput }, options);
    const second = await handleAIRequest('tree', { input: baseInput }, options);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // A different prompt is a different cache key.
    await handleAIRequest('tree', { input: urgentInput }, options);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent identical requests into one upstream call', async () => {
    const cache = new AIResponseCache();
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchImpl = vi.fn(async () => gate);
    const options = {
      env: { GEMINI_API_KEY: 'g-key' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      cache,
    };
    const pending = [
      handleAIRequest('tree', { input: baseInput }, options),
      handleAIRequest('tree', { input: baseInput }, options),
      handleAIRequest('tree', { input: baseInput }, options),
    ];
    await Promise.resolve();
    release(chatResponse(JSON.stringify(rawLiveTree())));
    const results = await Promise.all(pending);
    expect(results.every((result) => result.status === 200)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('expires cached responses after the TTL and does not cache failures', async () => {
    let clock = 1000;
    const cache = new AIResponseCache({ ttlMs: 500, now: () => clock });
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    const options = {
      env: { GEMINI_API_KEY: 'g-key' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      cache,
    };
    await handleAIRequest('tree', { input: baseInput }, options);
    clock += 501;
    await handleAIRequest('tree', { input: baseInput }, options);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const failingFetch = vi.fn(async () => errorResponse(400, 'Bad request'));
    const failingCache = new AIResponseCache();
    const failOptions = {
      env: { GEMINI_API_KEY: 'g-key' },
      fetchImpl: failingFetch as unknown as typeof fetch,
      cache: failingCache,
    };
    await handleAIRequest('tree', { input: baseInput }, failOptions);
    await handleAIRequest('tree', { input: baseInput }, failOptions);
    expect(failingFetch.mock.calls.length).toBeGreaterThan(1);
  });

  it('caches identical middleware requests so repeat testing does not call Gemini twice', async () => {
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawLiveTree())));
    const middleware = createAIMiddleware(() => ({ GEMINI_API_KEY: 'g-key' }), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger: silentLogger,
    });
    const payload = JSON.stringify({ input: baseInput });
    const first = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/tree', payload), first);
    await waitForEnd(first);
    const second = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/tree', payload), second);
    await waitForEnd(second);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('createAIMiddleware', () => {
  it('calls next() for unrelated paths without touching the response', () => {
    const middleware = createAIMiddleware(() => ({}), { logger: silentLogger });
    const res = mockRes();
    const state = invoke(middleware, mockReq('GET', '/api/other'), res);
    expect(state.nextCalled).toBe(true);
    expect(res.statusCode).toBe(0);
    expect(res.body).toBe('');
  });

  it('rejects non-POST methods with 405, Allow: POST and a JSON error', async () => {
    const middleware = createAIMiddleware(() => ({}), { logger: silentLogger });
    const res = mockRes();
    const state = invoke(middleware, mockReq('GET', '/api/ai/tree?x=1'), res);
    expect(state.nextCalled).toBe(false);
    await waitForEnd(res);
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe('POST');
    expect(res.headers['Content-Type']).toContain('application/json');
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.json()).toEqual({
      ok: false,
      error: { code: 'bad-request', reason: 'Method not allowed. Use POST.', status: 405 },
    });
  });

  it('rejects an empty body, invalid JSON and oversized bodies before any AI call', async () => {
    const getEnv = vi.fn(() => ({ GEMINI_API_KEY: 'g-key' }));
    const middleware = createAIMiddleware(getEnv, { logger: silentLogger });

    const empty = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/tree'), empty);
    await waitForEnd(empty);
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({
      ok: false,
      error: { code: 'bad-request', reason: 'Request body is required.', status: 400 },
    });

    const invalid = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/tree', '{not json'), invalid);
    await waitForEnd(invalid);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({
      ok: false,
      error: { code: 'bad-request', reason: 'Request body must be valid JSON.', status: 400 },
    });

    const huge = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/tree', Buffer.alloc(33 * 1024, 0x20)), huge);
    await waitForEnd(huge);
    expect(huge.statusCode).toBe(413);
    expect(huge.json()).toEqual({
      ok: false,
      error: { code: 'bad-request', reason: 'Request body is too large.', status: 413 },
    });

    expect(getEnv).not.toHaveBeenCalled();
  });

  it('serves Demo Fallback for a valid POST with fallback:true', async () => {
    const middleware = createAIMiddleware(() => ({}), { logger: silentLogger });
    const res = mockRes();
    const payload = { input: baseInput, fallback: true };
    invoke(middleware, mockReq('POST', '/api/ai/tree/', JSON.stringify(payload)), res);
    await waitForEnd(res);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; provider: string; tree?: unknown };
    expect(body.ok).toBe(true);
    expect(body.provider).toBe('demo');
    expect(body.tree).toBeTruthy();
  });

  it('returns the handled failure status when no key is configured and logs a clean reason', async () => {
    const warnings: string[] = [];
    const middleware = createAIMiddleware(() => ({}), {
      logger: { info: () => undefined, warn: (message?: unknown) => warnings.push(String(message)) },
    });
    const res = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/lesson', JSON.stringify({ input: lessonInput })), res);
    await waitForEnd(res);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      ok: false,
      error: { code: 'missing-key', status: 503 },
    });
    expect(warnings.some((line) => line.includes('missing-key'))).toBe(true);
  });

  it('passes POST bodies through to a provider and logs success without the key', async () => {
    const infos: string[] = [];
    const warnings: string[] = [];
    const fetchImpl = vi.fn(async () => chatResponse(JSON.stringify(rawQuestions(expectedQuestionCount(baseQuizInput)))));
    const middleware = createAIMiddleware(() => ({ GEMINI_API_KEY: SECRET_GEMINI }), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger: { info: (message?: unknown) => infos.push(String(message)), warn: (message?: unknown) => warnings.push(String(message)) },
    });
    const res = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/questions', JSON.stringify({ input: baseQuizInput })), res);
    await waitForEnd(res);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; provider: string; questions: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.provider).toBe('gemini');
    expect(body.questions).toHaveLength(expectedQuestionCount(baseQuizInput));
    expect(res.body).not.toContain(SECRET_GEMINI);
    expect(infos.join(' ')).toContain('questions ok provider=gemini');
    expect(infos.join(' ')).not.toContain(SECRET_GEMINI);
    expect(warnings).toEqual([]);
  });

  it('redacts the provider key in logs and responses when every provider fails', async () => {
    const warnings: string[] = [];
    const fetchImpl = vi.fn(async () => errorResponse(400, `bad key ${SECRET_GEMINI}`));
    const middleware = createAIMiddleware(
      () => ({ GEMINI_API_KEY: SECRET_GEMINI, GEMINI_FALLBACK_MODEL: DEFAULT_GEMINI_MODEL }),
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        logger: { info: () => undefined, warn: (message?: unknown) => warnings.push(String(message)) },
      },
    );
    const res = mockRes();
    invoke(middleware, mockReq('POST', '/api/ai/tree', JSON.stringify({ input: baseInput })), res);
    await waitForEnd(res);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(SECRET_GEMINI);
    expect(warnings.join('\n')).not.toContain(SECRET_GEMINI);
    expect(warnings.join('\n')).toContain('[redacted]');
  });
});
