import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppState, LessonInput, TopicQuizInput, TutorInput } from '../../types';
import {
  demoLessonContent,
  demoTreeNote,
  demoTutorAnswer,
  fallbackQuestions,
} from '../demo';
import { validateLessonContent, validateQuestionSet, validateTutorAnswer } from '../schema';
import {
  STORAGE_KEY,
  activeDayLabels,
  buildProgressExport,
  clearAppState,
  createInitialDomainState,
  isCheckInStatus,
  loadAppState,
  safeFilename,
  saveAppState,
  validateAppState,
} from '../storage';
import {
  TREE_CACHE_KEY,
  buildFallbackTrees,
  clearTreeCache,
  countTreeNodes,
  fallbackTreeFor,
  fallbackVariantIndex,
  hashString,
  listTreeNodes,
  normalizeTreeInput,
  readCachedTree,
  readTreeCache,
  sanitizeStoredTree,
  slugify,
  treeCacheKey,
  validateLearningTree,
  writeCachedTree,
} from '../tree';
import { TODAY, createMemoryStorage, makeInput, makeQuestion, makeState } from './fixtures';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/* ====================================================================== */
/* AppState v3 persistence + strict validation                            */
/* ====================================================================== */

describe('storage v3 constants & helpers', () => {
  it('pins the v3 storage key and initial domain baselines', () => {
    expect(STORAGE_KEY).toBe('drift.path.state.v3');
    expect(createInitialDomainState()).toEqual({
      gym: { loadStart: 20, loadTarget: 40, deloads: 0 },
      guitar: { bpmStart: 60, bpmTarget: 100, cleanPasses: 0 },
    });
    expect(createInitialDomainState()).not.toBe(createInitialDomainState());
  });

  it('maps weekday numbers to labels, checks check-ins and sanitizes filenames', () => {
    expect(activeDayLabels([0, 2, 4, 9, -1])).toEqual(['Mon', 'Wed', 'Fri']);
    expect(activeDayLabels([])).toEqual([]);
    expect(isCheckInStatus('Completed')).toBe(true);
    expect(isCheckInStatus('Partial')).toBe(true);
    expect(isCheckInStatus('Too Hard')).toBe(true);
    expect(isCheckInStatus('Skipped')).toBe(true);
    expect(isCheckInStatus('Done')).toBe(false);
    expect(isCheckInStatus(null)).toBe(false);
    expect(safeFilename('Python — Deep Work!')).toBe('python-deep-work');
    expect(safeFilename('!!!')).toBe('learn-easy');
    expect(safeFilename('')).toBe('learn-easy');
    expect(safeFilename('a'.repeat(60))).toHaveLength(40);
  });
});

describe('validateAppState (v3)', () => {
  it('round-trips a complete valid state unchanged', () => {
    const state = makeState();
    const validated = validateAppState(clone(state));
    expect(validated).toEqual(state);
    expect(validated?.version).toBe(3);
  });

  it('accepts a state without a tree or treeMeta', () => {
    const state = clone(makeState());
    delete (state as Partial<AppState>).tree;
    delete (state as Partial<AppState>).treeMeta;
    const validated = validateAppState(state);
    expect(validated).not.toBeNull();
    expect(validated?.tree).toBeNull();
    expect(validated?.treeMeta).toBeNull();
  });

  it('rejects old versions, non-objects and missing top-level sections', () => {
    const state = makeState();
    expect(validateAppState(null)).toBeNull();
    expect(validateAppState([])).toBeNull();
    expect(validateAppState('state')).toBeNull();
    expect(validateAppState({ ...clone(state), version: 2 })).toBeNull();
    expect(validateAppState({ ...clone(state), version: '3' })).toBeNull();
    for (const key of ['profile', 'progress', 'schedule', 'mastery', 'errorLog', 'sessionLogs', 'domains'] as const) {
      const broken = clone(state) as Record<string, unknown>;
      delete broken[key];
      expect(validateAppState(broken)).toBeNull();
    }
  });

  it('rejects profile drift: minutes, days, scope, level, goal, deadline, skill', () => {
    const mutateProfile = (patch: Record<string, unknown>) => {
      const state = clone(makeState());
      Object.assign(state.profile as unknown as Record<string, unknown>, patch);
      return validateAppState(state);
    };
    expect(mutateProfile({ minutesPerSession: 4 })).toBeNull();
    expect(mutateProfile({ minutesPerSession: 121 })).toBeNull();
    expect(mutateProfile({ minutesPerSession: 20.5 })).toBeNull();
    expect(mutateProfile({ activeDaysPerWeek: 4 })).toBeNull(); // activeDays has 5 entries
    expect(mutateProfile({ activeDays: [] })).toBeNull();
    expect(mutateProfile({ activeDays: [0, 0, 1, 2, 3] })).toBeNull(); // duplicates rejected
    expect(mutateProfile({ activeDays: [0, 1, 2, 3, 7] })).toBeNull();
    expect(mutateProfile({ scope: 'partial' })).toBeNull();
    expect(mutateProfile({ level: 'Guru' })).toBeNull();
    expect(mutateProfile({ goal: 'Get rich' })).toBeNull();
    expect(mutateProfile({ timeOfDay: 'midnight' })).toBeNull();
    expect(mutateProfile({ skill: 'x' })).toBeNull();
    expect(mutateProfile({ deadline: { choice: '6 months' } })).toBeNull();
    expect(mutateProfile({ deadline: { choice: '2 weeks', targetDate: '2026-07-05' } })).toBeNull();
  });

  it('rejects tampered schedule entries, mastery, error log, session logs and domains', () => {
    const base = makeState();
    const withSchedule = (patch: (schedule: AppState['schedule']) => void) => {
      const state = clone(base);
      patch(state.schedule);
      return validateAppState(state);
    };
    expect(withSchedule((schedule) => (schedule.sessions[0]!.minutes = 700))).toBeNull();
    expect(withSchedule((schedule) => (schedule.sessions[0]!.minutes = 4))).toBeNull();
    expect(withSchedule((schedule) => (schedule.sessions[0]!.status = 'done' as never))).toBeNull();
    expect(withSchedule((schedule) => (schedule.sessions[0]!.intensity = 'hard' as never))).toBeNull();
    expect(withSchedule((schedule) => (schedule.sessions[0]!.date = '2026-02-30'))).toBeNull();
    expect(withSchedule((schedule) => (schedule.sessions[0]!.startTime = '7pm'))).toBeNull();
    expect(withSchedule((schedule) => ((schedule.weeklySplit as Record<string, string>)['7'] = 'Bad'))).toBeNull();
    expect(withSchedule((schedule) => (schedule.deloadCount = -1))).toBeNull();
    expect(withSchedule((schedule) => (schedule.lastRescheduledOn = 'yesterday'))).toBeNull();

    const withMastery = (patch: (mastery: AppState['mastery']) => void) => {
      const state = clone(base);
      patch(state.mastery);
      return validateAppState(state);
    };
    expect(
      withMastery((mastery) => {
        mastery['node-a'] = { nodeId: 'node-a', score: 80, bestScore: 120, attempts: 1, lastDate: TODAY };
      }),
    ).toBeNull();
    expect(
      withMastery((mastery) => {
        mastery['node-a'] = { nodeId: 'node-a', score: -1, bestScore: 0, attempts: 1, lastDate: TODAY };
      }),
    ).toBeNull();

    const badError = clone(base);
    badError.errorLog.push({
      id: 'node-a::q-1',
      nodeId: 'node-a',
      lessonTitle: 'Title',
      concept: 'Concept',
      question: makeQuestion(),
      box: 6,
      dueDate: '2026-01-06',
      createdAt: TODAY,
      resolved: false,
      lapses: 0,
    });
    expect(validateAppState(badError)).toBeNull();

    const badErrorQuestion = clone(base);
    badErrorQuestion.errorLog.push({
      id: 'node-a::q-1',
      nodeId: 'node-a',
      lessonTitle: 'Title',
      concept: 'Concept',
      question: { ...makeQuestion(), options: ['one', 'two'] } as never,
      box: 1,
      dueDate: '2026-01-06',
      createdAt: TODAY,
      resolved: false,
      lapses: 0,
    });
    expect(validateAppState(badErrorQuestion)).toBeNull();

    const badLog = clone(base);
    badLog.sessionLogs.push({
      id: 'log-1',
      date: TODAY,
      nodeId: 'node-a',
      nodeTitle: 'Title',
      domain: 'cooking' as never,
      mode: 'lesson',
      masteryBefore: 0,
      masteryAfter: 60,
      minutes: 20,
      xp: 26,
      mastered: true,
      rustyChecks: 0,
      mistakesFixed: [],
    });
    expect(validateAppState(badLog)).toBeNull();

    const badDomains = clone(base);
    delete (badDomains.domains as Partial<AppState['domains']>).guitar;
    expect(validateAppState(badDomains)).toBeNull();

    const badNames = [
      { learnerName: 'x'.repeat(25) },
      { constraints: ['a', 'b', 'c'] },
      { constraints: ['x'.repeat(41)] },
    ];
    for (const patch of badNames) {
      expect(validateAppState({ ...clone(base), ...patch })).toBeNull();
    }
  });

  it('persists through localStorage, clears tampered data on load and never throws without storage', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    try {
      expect(loadAppState()).toBeNull();
      expect(saveAppState(makeState())).toBe(true);
      const loaded = loadAppState();
      expect(loaded).toEqual(makeState());

      // Old v2 keys are ignored by v3 loads.
      storage.setItem('drift.path.state.v2', JSON.stringify({ profile: {}, plan: {}, progress: {} }));
      expect(loadAppState()).toEqual(makeState());

      storage.setItem(STORAGE_KEY, '{broken json');
      expect(loadAppState()).toBeNull();
      expect(storage.getItem(STORAGE_KEY)).toBeNull();

      storage.setItem(STORAGE_KEY, JSON.stringify({ ...clone(makeState()), version: 2 }));
      expect(loadAppState()).toBeNull();
      expect(storage.getItem(STORAGE_KEY)).toBeNull();

      saveAppState(makeState());
      clearAppState();
      expect(storage.getItem(STORAGE_KEY)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }

    // No window at all (pure Node / server render).
    expect(loadAppState()).toBeNull();
    expect(saveAppState(makeState())).toBe(false);
    expect(() => clearAppState()).not.toThrow();
  });

  it('throws-safety: a storage that throws on set returns false instead of crashing', () => {
    const throwing = createMemoryStorage();
    throwing.setItem = () => {
      throw new Error('quota');
    };
    vi.stubGlobal('window', { localStorage: throwing });
    try {
      expect(saveAppState(makeState())).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('buildProgressExport', () => {
  it('summarizes progress without any credential fields', () => {
    const state = makeState();
    const withProgress: AppState = {
      ...state,
      progress: {
        ...state.progress,
        xp: 55,
        streak: 3,
        masteredSubdivisionIds: ['node-a'],
        activityLog: { '2026-01-05': 20 },
      },
      errorLog: [
        {
          id: 'node-a::q-1',
          nodeId: 'node-a',
          lessonTitle: 'Title',
          concept: 'Concept',
          question: makeQuestion(),
          box: 1,
          dueDate: '2026-01-06',
          createdAt: TODAY,
          resolved: false,
          lapses: 0,
        },
      ],
      schedule: {
        ...state.schedule,
        sessions: state.schedule.sessions.map((session, index) =>
          index < 2 ? { ...session, status: index === 0 ? ('completed' as const) : ('partial' as const) } : session,
        ),
      },
    };
    const exported = buildProgressExport(withProgress, TODAY);
    expect(exported).toMatchObject({
      app: 'Learn Easy',
      version: 3,
      profile: withProgress.profile,
      learnerName: 'Pranav',
      totalLevels: countTreeNodes(state.tree!),
      masteredLevels: 1,
      xp: 55,
      streak: 3,
      minutesByDay: { '2026-01-05': 20 },
      sessionsCompleted: 2,
      openRustyChecks: 1,
      asOf: TODAY,
    });
    expect(exported.schedule).toBeUndefined();
    expect(exported.apiKey).toBeUndefined();
    expect(Number.isNaN(Date.parse(exported.exportedAt as string))).toBe(false);
  });
});

/* ====================================================================== */
/* Learning tree: validation, fallback builders, cache                    */
/* ====================================================================== */

describe('tree helpers', () => {
  it('slugifies titles into safe ids and hashes stably', () => {
    expect(slugify('Core Python Moves')).toBe('core-python-moves');
    expect(slugify('  A  ')).toBe('topic-a');
    expect(slugify('!!!')).toBe('topic-x');
    expect(slugify('x'.repeat(80))).toHaveLength(40);
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(hashString('abc')).not.toBe(hashString('abd'));
    expect(hashString('abc')).toBeGreaterThanOrEqual(0);
  });

  it('normalizes inputs, clamps numbers and builds a profile-sensitive cache key', () => {
    const normalized = normalizeTreeInput({
      ...makeInput(),
      skill: '  Python   Pro  ',
      constraints: ['  Project   first ', 'project first', 'Exam cram', 'Dropped'],
      minutesPerSession: 999,
      activeDaysPerWeek: 0,
      scope: 'bogus' as never,
      learnerName: '   ',
    });
    expect(normalized.skill).toBe('Python Pro');
    expect(normalized.constraints).toEqual(['Project first', 'Exam cram']);
    expect(normalized.minutesPerSession).toBe(120);
    expect(normalized.activeDaysPerWeek).toBe(1);
    expect(normalized.scope).toBe('full');
    expect(normalized.learnerName).toBe('Learner');

    const key = treeCacheKey(makeInput());
    expect(key).toBe('pranav|python|know the basics|finish a project|6 months|20m|5d|full|project-first');
    expect(
      treeCacheKey(makeInput({ constraints: ['exam cram', 'project-first'], learnerName: 'PRANAV' })),
    ).toBe('pranav|python|know the basics|finish a project|6 months|20m|5d|full|exam cram+project-first');
    expect(treeCacheKey(makeInput({ minutesPerSession: 30 }))).not.toBe(key);
    expect(treeCacheKey(makeInput({ activeDaysPerWeek: 4 }))).not.toBe(key);
    expect(treeCacheKey(makeInput({ scope: 'core' }))).not.toBe(key);
  });
});

describe('fallback roadmaps', () => {
  it('builds three deterministic, distinct, plan-valid roadmaps for an input', () => {
    const input = makeInput();
    const trees = buildFallbackTrees(input);
    expect(trees).toHaveLength(3);
    // The three variants reorder/replace branches, so their title sequences are all distinct.
    const titles = trees.map((tree) => tree.branches.map((branch) => branch.title).join('|'));
    expect(new Set(titles).size).toBe(3);
    expect(new Set(trees.map((tree) => tree.branches[0]!.id)).size).toBe(3);
    for (const tree of trees) {
      expect(tree.learnerName).toBe('Pranav');
      expect(tree.startingLevel).toBe('Know the basics');
      expect(tree.minutesPerSession).toBe(20);
      expect(tree.constraints).toEqual(['Project-first']);
      expect(tree.branches.length).toBeGreaterThanOrEqual(3);
      expect(tree.branches.length).toBeLessThanOrEqual(18);
      // 6 months × 5 days/week = 130 active days → 1:1 daily-quest floor of 130 quests.
      expect(countTreeNodes(tree)).toBe(130);
      expect(validateLearningTree(tree, input)).toEqual(tree);
      const ids = listTreeNodes(tree).map((item) => item.node.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const branch of tree.branches) {
        expect(branch.nodes.length).toBeGreaterThanOrEqual(2);
        expect(branch.nodes.length).toBeLessThanOrEqual(8);
      }
    }
    // Deterministic across calls.
    expect(buildFallbackTrees(input)).toEqual(trees);
    expect(fallbackTreeFor(input)).toEqual(trees[fallbackVariantIndex(input)]);
    expect(fallbackTreeFor(input)).toEqual(fallbackTreeFor(input));
  });

  it('scales fallback roadmaps to tight and long plans', () => {
    const sprintInput = makeInput({ deadline: '1 month', minutesPerSession: 5, activeDaysPerWeek: 2, level: 'Advanced' });
    const sprint = fallbackTreeFor(sprintInput);
    // 1 month × 2 days/week ≈ 9 active days → 9 distinct quests.
    expect(countTreeNodes(sprint)).toBe(9);
    expect(sprint.branches).toHaveLength(3);
    expect(sprint.startingLevel).toBe('Advanced');
    expect(validateLearningTree(sprint, sprintInput)).toEqual(sprint);

    const yearInput = makeInput({ deadline: '1 year', minutesPerSession: 30, activeDaysPerWeek: 7, level: 'Advanced' });
    const year = fallbackTreeFor(yearInput);
    expect(countTreeNodes(year)).toBe(140);
    expect(year.branches).toHaveLength(18);
    expect(validateLearningTree(year, yearInput)).toEqual(year);
    // Periodic mini-capstone checkpoints every 5th level.
    const titles = listTreeNodes(year).map((item) => item.node.title);
    expect(titles.filter((title) => /^Mini-capstone:/.test(title)).length).toBe(Math.floor(140 / 5));

    const core = fallbackTreeFor(makeInput({ level: 'New to it', scope: 'core' }));
    expect(core.branches.length).toBeGreaterThanOrEqual(3);
  });

  it('selects the fallback variant from constraints and otherwise from a stable hash', () => {
    expect(fallbackVariantIndex(makeInput({ constraints: ['Exam cram'] }))).toBe(2);
    expect(fallbackVariantIndex(makeInput({ constraints: ['Project-first'] }))).toBe(1);
    expect(fallbackVariantIndex(makeInput({ constraints: ['Skip basics'] }))).toBe(0);
    const neutral = makeInput({ constraints: [] });
    expect(fallbackVariantIndex(neutral)).toBe(hashString(treeCacheKey(neutral)) % 3);
  });
});

describe('validateLearningTree', () => {
  const input = makeInput();
  const valid = () => clone(fallbackTreeFor(input));

  it('accepts a valid tree and overrides identity fields from learner inputs', () => {
    const tree = valid();
    tree.learnerName = 'Hacker';
    tree.startingLevel = 'Advanced';
    tree.minutesPerSession = 99;
    tree.constraints = ['Exam cram'];
    tree.goal = '   ';
    const validated = validateLearningTree(tree, input);
    expect(validated).not.toBeNull();
    expect(validated!.learnerName).toBe('Pranav');
    expect(validated!.startingLevel).toBe('Know the basics');
    expect(validated!.minutesPerSession).toBe(20);
    expect(validated!.constraints).toEqual(['Project-first']);
    expect(validated!.goal).toBe('Finish a project');
  });

  it('rejects malformed shapes, bad ids and duplicate ids', () => {
    expect(validateLearningTree(null, input)).toBeNull();
    expect(validateLearningTree([], input)).toBeNull();
    expect(validateLearningTree({ branches: [] }, input)).toBeNull();

    const dupNode = valid();
    dupNode.branches[1]!.nodes[0]!.id = dupNode.branches[0]!.nodes[0]!.id;
    expect(validateLearningTree(dupNode, input)).toBeNull();

    const dupBranch = valid();
    dupBranch.branches[1]!.id = dupBranch.branches[0]!.id;
    expect(validateLearningTree(dupBranch, input)).toBeNull();

    const badSlug = valid();
    badSlug.branches[0]!.nodes[0]!.id = 'Bad Slug!';
    expect(validateLearningTree(badSlug, input)).toBeNull();

    const emptyTitle = valid();
    emptyTitle.branches[0]!.nodes[0]!.title = '   ';
    expect(validateLearningTree(emptyTitle, input)).toBeNull();

    const tooFewBranches = valid();
    tooFewBranches.branches = tooFewBranches.branches.slice(0, 2);
    expect(validateLearningTree(tooFewBranches, input)).toBeNull();

    const tooManyConstraints = valid();
    tooManyConstraints.constraints = ['a', 'b', 'c'];
    expect(validateLearningTree(tooManyConstraints, input)).toBeNull();

    const oneNodeBranch = valid();
    oneNodeBranch.branches[0]!.nodes = oneNodeBranch.branches[0]!.nodes.slice(0, 1);
    expect(validateLearningTree(oneNodeBranch, input)).toBeNull();

    expect(validateLearningTree(valid(), { ...input, deadline: '1 month', minutesPerSession: 5, activeDaysPerWeek: 2 })).toBeNull();
  });
});

describe('sanitizeStoredTree', () => {
  it('accepts previously valid trees between 6 and 64 nodes without re-checking the plan', () => {
    const tree = clone(fallbackTreeFor(makeInput()));
    const stored = sanitizeStoredTree(tree);
    expect(stored).not.toBeNull();
    expect(stored!.branches).toEqual(tree.branches);
    expect(stored!.minutesPerSession).toBe(20);
    // The same 40-node tree is fine even though a 1-month plan only allows 6–8 levels.
    expect(sanitizeStoredTree(tree)).not.toBeNull();

    // Smallest structurally valid tree: 3 branches × 2 nodes = 6 nodes.
    const smallest = clone(tree);
    smallest.branches = smallest.branches.slice(0, 3).map((branch) => ({ ...branch, nodes: branch.nodes.slice(0, 2) }));
    expect(countTreeNodes(smallest)).toBe(6);
    expect(sanitizeStoredTree(smallest)).not.toBeNull();

    // Two branches are rejected even when every other field is intact.
    const twoBranches = clone(smallest);
    twoBranches.branches = twoBranches.branches.slice(0, 2);
    expect(sanitizeStoredTree(twoBranches)).toBeNull();
  });
});

describe('tree cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips cached trees keyed by the full profile and clears them', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    expect(readTreeCache()).toEqual({});
    expect(readCachedTree(makeInput())).toBeNull();
    expect(() => clearTreeCache()).not.toThrow();

    const tree = fallbackTreeFor(makeInput());
    expect(writeCachedTree(makeInput(), tree)).toBe(true);
    expect(storage.getItem(TREE_CACHE_KEY)).toContain(tree.branches[0]!.id);

    const cached = readCachedTree(makeInput());
    expect(cached).not.toBeNull();
    expect(cached!.key).toBe(treeCacheKey(makeInput()));
    expect(cached!.tree.branches).toEqual(tree.branches);
    expect(cached!.tree.learnerName).toBe('Pranav');

    // Identity is taken from the current inputs on read, never from the cached blob.
    const tampered = { ...tree, learnerName: 'Someone Else', startingLevel: 'Advanced', minutesPerSession: 99, constraints: ['Exam cram'] };
    storage.setItem(
      TREE_CACHE_KEY,
      JSON.stringify({ [treeCacheKey(makeInput())]: { tree: tampered, savedAt: '2026-01-05T00:00:00.000Z' } }),
    );
    const restored = readCachedTree(makeInput());
    expect(restored?.tree.learnerName).toBe('Pranav');
    expect(restored?.tree.startingLevel).toBe('Know the basics');
    expect(restored?.tree.minutesPerSession).toBe(20);
    expect(restored?.tree.constraints).toEqual(['Project-first']);
    expect(restored?.savedAt).toBe('2026-01-05T00:00:00.000Z');

    // Different profile → cache miss.
    expect(readCachedTree(makeInput({ minutesPerSession: 35 }))).toBeNull();
    expect(readCachedTree(makeInput({ learnerName: 'Ada', constraints: ['Project-first'] }))).toBeNull();

    clearTreeCache();
    expect(readTreeCache()).toEqual({});
    expect(readCachedTree(makeInput())).toBeNull();
  });

  it('drops malformed cache entries and tolerates unavailable storage', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    storage.setItem(TREE_CACHE_KEY, '{not json');
    expect(readTreeCache()).toEqual({});
    storage.setItem(TREE_CACHE_KEY, JSON.stringify({ good: { tree: fallbackTreeFor(makeInput()), savedAt: 'now' }, bad: { tree: { branches: [] } } }));
    const cache = readTreeCache();
    expect(Object.keys(cache)).toEqual(['good']);

    storage.setItem(TREE_CACHE_KEY, JSON.stringify(['not', 'a', 'map']));
    expect(readTreeCache()).toEqual({});

    vi.unstubAllGlobals();
    expect(readTreeCache()).toEqual({});
    expect(writeCachedTree(makeInput(), fallbackTreeFor(makeInput()))).toBe(false);
    expect(() => clearTreeCache()).not.toThrow();
  });

  it('caps the cache at 12 entries, dropping the oldest first', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    const tree = fallbackTreeFor(makeInput());
    for (let index = 0; index < 14; index += 1) {
      writeCachedTree(makeInput({ minutesPerSession: 5 + index }), tree);
    }
    const keys = Object.keys(readTreeCache());
    expect(keys).toHaveLength(12);
    expect(keys).not.toContain(treeCacheKey(makeInput({ minutesPerSession: 5 })));
    expect(keys).not.toContain(treeCacheKey(makeInput({ minutesPerSession: 6 })));
    expect(keys).toContain(treeCacheKey(makeInput({ minutesPerSession: 18 })));
  });
});

/* ====================================================================== */
/* Demo fallback content                                                  */
/* ====================================================================== */

function quizInput(overrides: Partial<TopicQuizInput> = {}): TopicQuizInput {
  return {
    ...makeInput(),
    branchId: 'core-moves',
    branchTitle: 'Core moves',
    nodeId: 'core-moves-node-1',
    nodeTitle: 'Map what Python is for',
    ...overrides,
  };
}

function lessonInput(overrides: Partial<LessonInput> = {}): LessonInput {
  return { ...quizInput(), domain: 'cognitive', ...overrides };
}

function tutorInput(overrides: Partial<TutorInput> = {}): TutorInput {
  return {
    question: 'Why does this step matter?',
    skill: 'Python',
    level: 'Know the basics',
    nodeId: 'core-moves-node-1',
    nodeTitle: 'Map what Python is for',
    step: 'teach',
    domain: 'cognitive',
    ...overrides,
  };
}

describe('demo fallback questions', () => {
  it('sizes demo checks to the dynamic budget, validates strictly and is deterministic', () => {
    const standard = quizInput();
    const questions = fallbackQuestions(standard);
    // 20 min → 13 practice minutes → 4 checks... 6 months/5 days high ratio −1 → 3 checks (one per tier).
    expect(questions).toHaveLength(3);
    expect(fallbackQuestions(standard)).toEqual(questions);
    expect(validateQuestionSet({ questions }, 3)).toEqual(questions);
    for (const question of questions) {
      expect(question.id).toMatch(/^[a-z0-9][a-z0-9-]{1,48}$/);
      expect(question.options).toHaveLength(4);
      expect(new Set(question.options.map((option) => option.toLowerCase())).size).toBe(4);
      expect(question.answerIndex).toBeGreaterThanOrEqual(0);
      expect(question.answerIndex).toBeLessThan(4);
      expect(question.hint.length).toBeGreaterThanOrEqual(4);
    }
    expect(new Set(questions.map((question) => question.prompt)).size).toBe(3);

    // Urgent, sparse, concise floor → 3 checks (minimum for Easy/Intermediate/Expert tiers).
    const urgent = quizInput({ deadline: '1 month', minutesPerSession: 5, activeDaysPerWeek: 2, level: 'Advanced' });
    const urgentQuestions = fallbackQuestions(urgent);
    expect(urgentQuestions).toHaveLength(3);
    expect(validateQuestionSet({ questions: urgentQuestions }, 3)).toEqual(urgentQuestions);
    expect(new Set(urgentQuestions.map((question) => question.prompt)).size).toBe(3);

    // Long session (60 min) → 10 checks: the entire draft pool, still unique.
    const deep = quizInput({ minutesPerSession: 60 });
    const ten = fallbackQuestions(deep);
    expect(ten).toHaveLength(10);
    expect(validateQuestionSet({ questions: ten }, 10)).toEqual(ten);
    expect(new Set(ten.map((question) => question.prompt)).size).toBe(10);
  });

  it('scopes question text to the topic, skill, goal and deadline', () => {
    const questions = fallbackQuestions(quizInput({ nodeTitle: 'Closures', skill: 'JavaScript' }));
    expect(questions.some((question) => question.prompt.includes('Closures'))).toBe(true);
    expect(questions.every((question) => question.prompt.includes('JavaScript') || question.prompt.includes('Closures'))).toBe(true);
  });
});

describe('demo lesson + tutor content', () => {
  it('validates for every domain and keeps only allowlisted links', () => {
    for (const domain of ['cognitive', 'chess', 'gym', 'guitar'] as const) {
      const lesson = demoLessonContent(lessonInput({ domain }));
      expect(lesson.domain).toBe(domain);
      expect(lesson.nodeId).toBe('core-moves-node-1');
      expect(lesson.teach.title).toContain('Map what Python is for');
      expect(lesson.summary.length).toBeGreaterThanOrEqual(2);
      const validated = validateLessonContent(lesson);
      expect(validated).not.toBeNull();
      expect(validated!.example.steps).toEqual(lesson.example.steps);
      for (const link of lesson.teach.links) {
        expect(link.url.startsWith('https://')).toBe(true);
        expect(['developer.mozilla.org', 'lichess.org', 'www.justinguitar.com']).toContain(new URL(link.url).host);
      }
      if (domain === 'gym') expect(lesson.teach.links).toEqual([]);
    }
  });

  it('tailors the guided domain examples and tutor answers', () => {
    expect(demoLessonContent(lessonInput({ domain: 'gym' })).example.steps.join(' ')).toMatch(/never watches your form/i);
    expect(demoLessonContent(lessonInput({ domain: 'guitar' })).example.steps.join(' ')).toMatch(/metronome/i);
    expect(demoLessonContent(lessonInput({ domain: 'chess' })).example.steps.join(' ')).toMatch(/checks, captures/i);

    for (const domain of ['cognitive', 'chess', 'gym', 'guitar'] as const) {
      const answer = demoTutorAnswer(tutorInput({ domain }));
      expect(answer.answer).toContain('Map what Python is for');
      const validated = validateTutorAnswer(answer);
      expect(validated).not.toBeNull();
      expect(validated!.steps).toEqual(answer.steps);
      for (const link of answer.links) expect(link.url.startsWith('https://')).toBe(true);
    }
  });

  it('writes a short tree note with the dynamic checks-per-lesson count', () => {
    expect(demoTreeNote(makeInput())).toBe('Python · 3 checks per lesson');
    expect(
      demoTreeNote(makeInput({ deadline: '1 month', minutesPerSession: 5, activeDaysPerWeek: 2, level: 'Advanced' })),
    ).toBe('Python · 3 checks per lesson');
    expect(demoTreeNote(makeInput({ minutesPerSession: 30, deadline: '1 month', activeDaysPerWeek: 5, level: 'Advanced' }))).toBe(
      'Python · 9 checks per lesson',
    );
  });
});
