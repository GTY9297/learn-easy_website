/* Shared deterministic fixtures for the pure-logic unit tests. */

import type { AppState, Profile, QuizQuestion, TreeInput } from '../../types';
import { detectSkillDomain, defaultWeeklySplit } from '../domain';
import { createInitialProgress } from '../progress';
import { createScheduleState } from '../schedule';
import { createInitialDomainState } from '../storage';
import { fallbackTreeFor } from '../tree';

/** Monday 5 January 2026, 09:00 local time. */
export const NOW = new Date(2026, 0, 5, 9, 0, 0);
export const TODAY = '2026-01-05';

export const SAMPLE_QUESTION: QuizQuestion = {
  id: 'q-trace-first',
  prompt: 'What is the first step when tracing a worked example?',
  options: ['Predict the output', 'Memorize the code', 'Skip to the end', 'Change the language'],
  answerIndex: 0,
  explanation: 'Predicting before running keeps the trace active; memorizing only builds familiarity.',
  hint: 'Decide what you expect before you run anything.',
};

export function makeQuestion(overrides: Partial<QuizQuestion> = {}): QuizQuestion {
  return { ...SAMPLE_QUESTION, options: [...SAMPLE_QUESTION.options], ...overrides };
}

export function makeInput(overrides: Partial<TreeInput> = {}): TreeInput {
  return {
    skill: 'Python',
    level: 'Know the basics',
    goal: 'Finish a project',
    deadline: '6 months',
    constraints: ['Project-first'],
    learnerName: 'Pranav',
    minutesPerSession: 20,
    activeDaysPerWeek: 5,
    scope: 'full',
    ...overrides,
  };
}

export function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    skill: 'Python',
    level: 'Know the basics',
    goal: 'Finish a project',
    deadline: { choice: '6 months', targetDate: '2026-07-05' },
    minutesPerSession: 20,
    timeOfDay: 'evening',
    activeDays: [0, 1, 2, 3, 4],
    activeDaysPerWeek: 5,
    scope: 'full',
    ...overrides,
  };
}

/** Build a valid v3 AppState, tailoring the schedule + fallback tree to the profile. */
export function makeState(overrides: Partial<AppState> = {}): AppState {
  const profile = overrides.profile ?? makeProfile();
  const domain = detectSkillDomain(profile.skill);
  const schedule =
    overrides.schedule ??
    createScheduleState({
      startDate: TODAY,
      deadlineDate: profile.deadline.targetDate,
      minutesPerSession: profile.minutesPerSession,
      activeDays: profile.activeDays,
      weeklySplit: defaultWeeklySplit(domain, profile.activeDays),
      timeOfDay: profile.timeOfDay,
      domain,
    });
  const tree =
    overrides.tree !== undefined
      ? overrides.tree
      : fallbackTreeFor(
          makeInput({
            skill: profile.skill,
            level: profile.level,
            goal: profile.goal,
            minutesPerSession: profile.minutesPerSession,
            activeDaysPerWeek: profile.activeDaysPerWeek,
            scope: profile.scope,
          }),
        );
  return {
    version: 3,
    profile,
    learnerName: 'Pranav',
    constraints: ['Project-first'],
    tree,
    treeMeta: { source: 'fallback', cached: false },
    progress: createInitialProgress(),
    schedule,
    mastery: {},
    errorLog: [],
    sessionLogs: [],
    domains: createInitialDomainState(),
    ...overrides,
  };
}

/** An in-memory Storage implementation for tests that exercise localStorage helpers. */
export function createMemoryStorage(): Storage & { dump: () => Record<string, string> } {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
    dump() {
      return Object.fromEntries(data.entries());
    },
  };
}
