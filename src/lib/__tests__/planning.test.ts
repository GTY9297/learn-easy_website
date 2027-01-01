import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SESSION_MINUTES,
  MIN_SESSION_MINUTES,
  assessFeasibility,
  cleanActiveDays,
  countSessionsBetween,
  demandForScope,
  earliestFeasibleDate,
  feasibilityLabel,
} from '../feasibility';
import {
  LEVELS_PER_BIOME,
  ROADMAP_MAX_LEVELS,
  ROADMAP_MIN_LEVELS,
  biomeForLevel,
  biomeRangeLabel,
  buildLevelStateMap,
  depthForMinutes,
  depthLabel,
  distributeLevels,
  groupLevelsByBiome,
  learnStateFor,
  levelCountWithinPlan,
  normalizeActiveDaysPerWeek,
  normalizeMinutesPerSession,
  normalizeScope,
  parseDeadlineMonths,
  questionsPerLessonFor,
  roadmapLevels,
  roadmapPlan,
} from '../curriculum';
import {
  addDaysISO,
  daysBetween,
  daysInMonth,
  formatShortDate,
  greetingForNow,
  isValidISODate,
  monthKey,
  parseISO,
  startOfWeekISO,
  todayISO,
  weekdayMondayIndex,
  weekdayShort,
} from '../date';
import {
  addMonthsISO,
  createDeadline,
  daysUntilDeadline,
  deadlineCacheKey,
  deadlineInput,
  deadlineShort,
  deadlineSummary,
  defaultDeadline,
  formatDeadlineDate,
  isDeadlineChoice,
  presetMonths,
  sanitizeDeadline,
} from '../deadline';
import {
  GYM_SPLIT_TEMPLATES,
  SPLIT_LABELS,
  defaultWeeklySplit,
  detectSkillDomain,
  gymBalanceReport,
  gymPatternForLabel,
  gymSplitForTemplate,
  implementationIntention,
  isBetaDomain,
  startTimeForTimeOfDay,
  timeOfDayOption,
  trackModeForDomain,
  trackModeForSkill,
} from '../domain';
import { cleanConstraints, treeInputFrom } from '../input';
import {
  NAV_ROUTES,
  ROUTES,
  hrefFor,
  isEditSetup,
  resolveRoute,
  routeTitle,
} from '../router';
import {
  badgeForMeta,
  badgeKind,
  badgeLabel,
  badgeTitle,
  describeGenerationError,
  retryBannerCopy,
} from '../status';
import {
  TERRAIN_OVERRIDE_KEY,
  TERRAIN_SLOTS,
  readTerrainOverrides,
  sanitizeTerrainUrl,
  terrainImageUrl,
  terrainSlotFor,
  writeTerrainOverrides,
} from '../terrain';
import { NOW, TODAY, createMemoryStorage, makeInput, makeProfile } from './fixtures';

/* ====================================================================== */
/* Pre-Flight Feasibility Gate                                            */
/* ====================================================================== */

describe('feasibility gate', () => {
  it('cleans and sorts active weekdays, dropping invalid values', () => {
    expect(cleanActiveDays([4, 0, 2, 0, 7, -1, 1.5, 6, 2])).toEqual([0, 2, 4, 6]);
    expect(cleanActiveDays([])).toEqual([]);
  });

  it('counts sessions between today and the deadline inclusively', () => {
    // 2026-01-05 is a Monday.
    expect(weekdayMondayIndex(TODAY)).toBe(0);
    expect(countSessionsBetween('2026-01-05', '2026-01-11', [0, 2, 4])).toBe(3);
    expect(countSessionsBetween('2026-01-05', '2026-01-05', [0])).toBe(1);
    expect(countSessionsBetween('2026-01-05', '2026-01-04', [0, 1, 2])).toBe(0);
    expect(countSessionsBetween('2026-01-05', '2026-01-11', [])).toBe(0);
    expect(countSessionsBetween('2026-01-05', '2026-01-11', [7, -1])).toBe(0);
  });

  it('derives scope demand by level and applies the 55% core ratio', () => {
    expect(demandForScope('New to it', 'full')).toBe(360);
    expect(demandForScope('Know the basics', 'full')).toBe(720);
    expect(demandForScope('Comfortable', 'full')).toBe(1200);
    expect(demandForScope('Advanced', 'full')).toBe(1800);
    expect(demandForScope('Know the basics', 'core')).toBe(396);
    expect(demandForScope('New to it', 'core')).toBe(198);
    expect(demandForScope('Advanced', 'core')).toBe(990);
  });

  it('accepts a plan with enough time as feasible and offers no unnecessary fixes', () => {
    const result = assessFeasibility({
      now: NOW,
      targetDate: '2026-03-05',
      minutesPerSession: 30,
      activeDays: [0, 2, 4],
      level: 'New to it',
      scope: 'core',
    });
    expect(result.status).toBe('feasible');
    expect(result.demandMinutes).toBe(198); // core scope: 55% of 360
    expect(result.availableSessions).toBeGreaterThan(12);
    expect(result.availableMinutes).toBe(result.availableSessions * 30);
    expect(result.deadlinePassed).toBe(false);
    expect(result.activeDaysPerWeek).toBe(3);
    expect(result.ratio).toBeGreaterThanOrEqual(1);
    expect(result.fixes).toEqual([]);
  });

  it('classifies a plan between 75% and 100% of demand as tight and still allows it', () => {
    const result = assessFeasibility({
      now: NOW,
      targetDate: '2026-01-12',
      minutesPerSession: 45,
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      level: 'Know the basics',
      scope: 'core',
    });
    expect(result.demandMinutes).toBe(396);
    expect(result.availableSessions).toBe(8);
    expect(result.availableMinutes).toBe(360);
    expect(result.ratio).toBe(0.91);
    expect(result.status).toBe('tight');
    expect(result.deadlinePassed).toBe(false);
    expect(result.fixes.map((fix) => fix.id)).toEqual(['extend-deadline', 'raise-minutes']);
    expect(result.fixes.find((fix) => fix.id === 'raise-minutes')?.patch).toEqual({ minutesPerSession: 50 });
  });

  it('refuses an impossible plan and offers extend / raise / trim fixes whose patches actually fix it', () => {
    const base = {
      now: NOW,
      targetDate: '2026-01-20',
      minutesPerSession: 5,
      activeDays: [0, 4],
      level: 'Advanced' as const,
      scope: 'full' as const,
    };
    const result = assessFeasibility(base);
    expect(result.status).toBe('impossible');
    expect(result.demandMinutes).toBe(1800);
    expect(result.availableSessions).toBe(5);
    expect(result.availableMinutes).toBe(25);
    expect(result.remainingDays).toBe(15);
    expect(result.deadlinePassed).toBe(false);
    expect(result.ratio).toBe(0.01);
    expect(result.fixes.map((fix) => fix.id)).toEqual(['extend-deadline', 'raise-minutes', 'trim-scope']);

    const extend = result.fixes.find((fix) => fix.id === 'extend-deadline')!;
    expect(extend.patch.targetDate).toBeTruthy();
    expect(assessFeasibility({ ...base, targetDate: extend.patch.targetDate! }).status).toBe('feasible');

    const raise = result.fixes.find((fix) => fix.id === 'raise-minutes')!;
    expect(raise.patch.minutesPerSession).toBe(120);
    expect(raise.detail).toContain('still falls short');

    const trim = result.fixes.find((fix) => fix.id === 'trim-scope')!;
    expect(trim.patch.scope).toBe('core');
    expect(assessFeasibility({ ...base, scope: 'core' }).demandMinutes).toBe(990);
  });

  it('offers a raise-minutes fix that alone makes a short plan feasible', () => {
    const base = {
      now: NOW,
      targetDate: '2026-01-11',
      minutesPerSession: 30,
      activeDays: [0, 1, 2, 3, 4],
      level: 'New to it' as const,
      scope: 'full' as const,
    };
    const before = assessFeasibility(base);
    expect(before.availableSessions).toBe(5);
    expect(before.availableMinutes).toBe(150);
    expect(before.status).toBe('impossible');
    const raise = before.fixes.find((fix) => fix.id === 'raise-minutes')!;
    expect(raise.patch.minutesPerSession).toBe(72);
    expect(raise.label).toBe('Raise to 72 min per session');
    const after = assessFeasibility({ ...base, minutesPerSession: raise.patch.minutesPerSession! });
    expect(after.availableMinutes).toBe(360);
    expect(after.status).toBe('feasible');
  });

  it('offers a trim-scope fix that alone makes a plan feasible', () => {
    const base = {
      now: NOW,
      targetDate: '2026-01-09',
      minutesPerSession: 90,
      activeDays: [0, 1, 2, 3, 4],
      level: 'Know the basics' as const,
      scope: 'full' as const,
    };
    const before = assessFeasibility(base);
    expect(before.availableMinutes).toBe(450);
    expect(before.status).toBe('impossible');
    const trim = before.fixes.find((fix) => fix.id === 'trim-scope')!;
    const after = assessFeasibility({ ...base, scope: trim.patch.scope! });
    expect(after.demandMinutes).toBe(396);
    expect(after.status).toBe('feasible');
  });

  it('treats a passed deadline as impossible, flagged deadlinePassed, with no raise-minutes fix', () => {
    const result = assessFeasibility({
      now: NOW,
      targetDate: '2026-01-04',
      minutesPerSession: 30,
      activeDays: [0, 1, 2, 3, 4],
      level: 'New to it',
      scope: 'full',
    });
    expect(result.status).toBe('impossible');
    expect(result.deadlinePassed).toBe(true);
    expect(result.availableSessions).toBe(0);
    expect(result.remainingDays).toBe(-1);
    expect(result.fixes.map((fix) => fix.id)).toEqual(['extend-deadline', 'trim-scope']);
  });

  it('treats a target date with no active weekday left as deadlinePassed', () => {
    // 2026-01-06 is a Tuesday; only Thursdays are active, so zero sessions remain.
    const result = assessFeasibility({
      now: NOW,
      targetDate: '2026-01-06',
      minutesPerSession: 30,
      activeDays: [3],
      level: 'New to it',
      scope: 'full',
    });
    expect(result.availableSessions).toBe(0);
    expect(result.deadlinePassed).toBe(true);
    expect(result.status).toBe('impossible');
  });

  it('clamps minutes per session into 5–120', () => {
    expect(MIN_SESSION_MINUTES).toBe(5);
    expect(MAX_SESSION_MINUTES).toBe(120);
    const base = {
      now: NOW,
      targetDate: '2026-01-11',
      activeDays: [0, 1, 2, 3, 4],
      level: 'New to it' as const,
      scope: 'full' as const,
    };
    expect(assessFeasibility({ ...base, minutesPerSession: 1 }).availableMinutes).toBe(25);
    expect(assessFeasibility({ ...base, minutesPerSession: 500 }).availableMinutes).toBe(600);
    expect(assessFeasibility({ ...base, minutesPerSession: 29.6 }).availableMinutes).toBe(150);
  });

  it('finds the earliest feasible date without changing the pace', () => {
    expect(earliestFeasibleDate(TODAY, '2026-01-11', [0, 1, 2, 3, 4], 100, 360)).toBe('2026-01-11');
    // Only Mondays are active: week 1 = Jan 5 (1 session) → 3 sessions need Jan 19.
    expect(earliestFeasibleDate(TODAY, '2026-01-06', [0], 10, 30)).toBe('2026-01-19');
    expect(earliestFeasibleDate(TODAY, '2026-01-11', [], 10, 30)).toBeNull();
    expect(earliestFeasibleDate(TODAY, '2026-01-11', [0], 0, 30)).toBeNull();
  });

  it('labels each feasibility status', () => {
    expect(feasibilityLabel('feasible')).toBe('Feasible');
    expect(feasibilityLabel('tight')).toContain('Tight');
    expect(feasibilityLabel('impossible')).toContain('Impossible');
  });

  it('reports spare days when the deadline has buffer and deficit days when it falls short', () => {
    // 720 min at 120 min/session = 6 sessions on Mon/Wed/Fri → earliest fit Fri 16 Jan.
    const spare = assessFeasibility({
      now: NOW,
      targetDate: '2026-01-23',
      minutesPerSession: 120,
      activeDays: [0, 2, 4],
      level: 'Know the basics',
      scope: 'full',
    });
    expect(spare.status).toBe('feasible');
    expect(spare.neededSessions).toBe(6);
    expect(spare.earliestFitDate).toBe('2026-01-16');
    expect(spare.spareDays).toBe(7);
    expect(spare.deficitDays).toBe(0);

    const short = assessFeasibility({
      now: NOW,
      targetDate: '2026-01-07',
      minutesPerSession: 60,
      activeDays: [0, 2, 4],
      level: 'Know the basics',
      scope: 'full',
    });
    // 720 min at 60 min/session = 12 sessions → earliest fit Fri 30 Jan, 23 days past the deadline.
    expect(short.neededSessions).toBe(12);
    expect(short.earliestFitDate).toBe('2026-01-30');
    expect(short.deficitDays).toBe(23);
    expect(short.spareDays).toBe(0);
  });
});

/* ====================================================================== */
/* Dynamic budget + curriculum scaling                                    */
/* ====================================================================== */

describe('dynamic per-lesson budget', () => {
  it('scales checks to graded-practice minutes (33/67) and moves with urgency, sparse weeks and depth within 3–10', () => {
    // 20 min → 33% teach (7m) + 67% practice (13m) → round(13/3) = 4 base checks.
    // urgency: <0.9 → +1, >=2.2 → −1; sparse week (≤2 days) +1; deep +1, concise −1.
    expect(questionsPerLessonFor(0.5, 5, 'standard')).toBe(5);
    expect(questionsPerLessonFor(0.5, 2, 'deep')).toBe(7);
    expect(questionsPerLessonFor(1.0, 5, 'standard')).toBe(4);
    expect(questionsPerLessonFor(1.5, 5, 'standard')).toBe(4);
    expect(questionsPerLessonFor(3.0, 5, 'standard')).toBe(3);
    expect(questionsPerLessonFor(3.0, 5, 'concise')).toBe(3);
    expect(questionsPerLessonFor(0.5, 5, 'concise')).toBe(4);
    // A 60 min session scales up: practice 40m → round(40/3) = 13 → clamped to 10.
    expect(questionsPerLessonFor(1.0, 5, 'standard', 60)).toBe(10);
    // A quarter-hour session: practice 10m → 3 checks (one per tier).
    expect(questionsPerLessonFor(1.0, 5, 'standard', 15)).toBe(3);
  });

  it('honours the exact urgency and sparse-week boundaries', () => {
    expect(questionsPerLessonFor(0.89, 5, 'standard')).toBe(5);
    expect(questionsPerLessonFor(0.9, 5, 'standard')).toBe(4);
    expect(questionsPerLessonFor(1.29, 5, 'standard')).toBe(4);
    expect(questionsPerLessonFor(1.3, 5, 'standard')).toBe(4);
    expect(questionsPerLessonFor(2.19, 5, 'standard')).toBe(4);
    expect(questionsPerLessonFor(2.2, 5, 'standard')).toBe(3);
    expect(questionsPerLessonFor(1.5, 3, 'standard')).toBe(4);
    expect(questionsPerLessonFor(1.5, 2, 'standard')).toBe(5);
    expect(questionsPerLessonFor(Number.NaN, 5, 'standard')).toBe(4);
  });

  it('always clamps to [3, 10] even for extreme inputs', () => {
    expect(questionsPerLessonFor(0.01, 1, 'deep')).toBe(7);
    expect(questionsPerLessonFor(99, 7, 'concise')).toBe(3);
    for (const ratio of [0, 0.5, 1, 2, 5, 100]) {
      for (const days of [1, 3, 7]) {
        for (const depth of ['concise', 'standard', 'deep'] as const) {
          for (const minutes of [5, 20, 120]) {
            const value = questionsPerLessonFor(ratio, days, depth, minutes);
            expect(value).toBeGreaterThanOrEqual(3);
            expect(value).toBeLessThanOrEqual(10);
            expect(Number.isInteger(value)).toBe(true);
          }
        }
      }
    }
  });
});

describe('roadmapPlan scaling', () => {
  it('honours the 1:1 daily-quest floor: 6 months, 20 min, 5 days → 130 quests for 130 active days', () => {
    const plan = roadmapPlan(makeInput());
    expect(plan.months).toBe(6);
    expect(plan.minutesPerSession).toBe(20);
    expect(plan.activeDaysPerWeek).toBe(5);
    expect(plan.scope).toBe('full');
    expect(plan.demandMinutes).toBe(720);
    expect(plan.totalActiveDays).toBe(130);
    expect(plan.questFloor).toBe(130);
    expect(plan.targetLevels).toBe(130);
    expect(plan.minLevels).toBe(110);
    expect(plan.maxLevels).toBe(140);
    expect(plan.branchCount).toBe(18);
    expect(plan.depth).toBe('standard');
    expect(plan.questionsPerLesson).toBe(3);
    expect(plan.biomeCount).toBe(14);
    expect(plan.ratio).toBeGreaterThan(2.2);
    expect(plan.budgetMinutes).toBe(130 * 20);
    expect(plan.budgetHours).toBe(43.3);
    expect(plan.capstoneEvery).toBe(5);
    expect(plan.capstoneCount).toBe(26);
  });

  it('scales 4 days/week × 6 months × 15m to a 104-quest floor (expected ceiling from budgeted hours)', () => {
    const plan = roadmapPlan(makeInput({ minutesPerSession: 15, activeDaysPerWeek: 4 }));
    expect(plan.totalActiveDays).toBe(104);
    expect(plan.questFloor).toBe(104);
    expect(plan.targetLevels).toBe(104);
    expect(plan.branchCount).toBe(15);
    expect(plan.budgetMinutes).toBe(104 * 15);
    expect(plan.budgetHours).toBe(26);
    expect(plan.questionsPerLesson).toBe(3);
    expect(levelCountWithinPlan(104, makeInput({ minutesPerSession: 15, activeDaysPerWeek: 4 }))).toBe(true);
  });

  it('scales a 1-month, 5-min, 2-day advanced sprint to a 9-quest floor with 3 checks per lesson', () => {
    const plan = roadmapPlan(
      makeInput({ deadline: '1 month', minutesPerSession: 5, activeDaysPerWeek: 2, level: 'Advanced' }),
    );
    expect(plan.months).toBe(1);
    expect(plan.totalActiveDays).toBe(9);
    expect(plan.targetLevels).toBe(9);
    expect(plan.minLevels).toBe(7);
    expect(plan.maxLevels).toBe(11);
    expect(plan.branchCount).toBe(3);
    expect(plan.depth).toBe('concise');
    expect(plan.questionsPerLesson).toBe(3);
    expect(plan.demandMinutes).toBe(1800);
  });

  it('caps a 1-year, 30-min, 7-day plan at 140 deep levels (bounded single tree request)', () => {
    const plan = roadmapPlan(
      makeInput({ deadline: '1 year', minutesPerSession: 30, activeDaysPerWeek: 7, level: 'Advanced' }),
    );
    expect(plan.months).toBe(12);
    expect(plan.totalActiveDays).toBe(365);
    expect(plan.questFloor).toBe(ROADMAP_MAX_LEVELS);
    expect(plan.targetLevels).toBe(ROADMAP_MAX_LEVELS);
    expect(plan.minLevels).toBe(119);
    expect(plan.maxLevels).toBe(140);
    expect(plan.branchCount).toBe(18);
    expect(plan.depth).toBe('deep');
    expect(plan.questionsPerLesson).toBe(7);
    expect(plan.biomeCount).toBe(14);
  });

  it('trims core-scope demand to 55% while the 1:1 quest floor still applies', () => {
    const full = roadmapPlan(makeInput({ level: 'New to it', scope: 'full' }));
    const core = roadmapPlan(makeInput({ level: 'New to it', scope: 'core' }));
    expect(full.demandMinutes).toBe(360);
    expect(core.demandMinutes).toBe(198);
    expect(full.targetLevels).toBe(130);
    expect(core.targetLevels).toBe(130);
    expect(core.questFloor).toBe(full.questFloor);
    // Without the floor dominating (short deadline), the 70% core scaling still applies.
    const shortFull = roadmapPlan(makeInput({ deadline: '1 month', activeDaysPerWeek: 1, scope: 'full' }));
    expect(shortFull.targetLevels).toBeLessThanOrEqual(ROADMAP_MAX_LEVELS);
  });

  it('normalizes out-of-range and non-numeric inputs safely', () => {
    const plan = roadmapPlan({
      deadline: 'soon',
      minutesPerSession: 999,
      activeDaysPerWeek: 0,
      scope: 'nonsense' as unknown as 'full',
    });
    expect(plan.months).toBe(1);
    expect(plan.minutesPerSession).toBe(120);
    expect(plan.activeDaysPerWeek).toBe(1);
    expect(plan.scope).toBe('full');
    expect(plan.targetLevels).toBeGreaterThanOrEqual(ROADMAP_MIN_LEVELS);
    expect(plan.targetLevels).toBeLessThanOrEqual(ROADMAP_MAX_LEVELS);
    expect(plan.branchCount).toBeGreaterThanOrEqual(3);
    expect(plan.branchCount).toBeLessThanOrEqual(18);
  });

  it('levelCountWithinPlan enforces the [minLevels, maxLevels] window', () => {
    expect(levelCountWithinPlan(130, makeInput())).toBe(true);
    expect(levelCountWithinPlan(110, makeInput())).toBe(true);
    expect(levelCountWithinPlan(140, makeInput())).toBe(true);
    expect(levelCountWithinPlan(109, makeInput())).toBe(false);
    expect(levelCountWithinPlan(141, makeInput())).toBe(false);
  });
});

describe('curriculum helpers', () => {
  it('normalizes minutes, active days and scope', () => {
    expect(normalizeMinutesPerSession(4)).toBe(5);
    expect(normalizeMinutesPerSession(121)).toBe(120);
    expect(normalizeMinutesPerSession('30')).toBe(30);
    expect(normalizeMinutesPerSession(22.6)).toBe(23);
    expect(normalizeMinutesPerSession('nope')).toBe(20);
    expect(normalizeMinutesPerSession(Number.POSITIVE_INFINITY)).toBe(20);
    expect(normalizeActiveDaysPerWeek(0)).toBe(1);
    expect(normalizeActiveDaysPerWeek(9)).toBe(7);
    expect(normalizeActiveDaysPerWeek(3.4)).toBe(3);
    expect(normalizeActiveDaysPerWeek('x')).toBe(5);
    expect(normalizeScope('core')).toBe('core');
    expect(normalizeScope('full')).toBe('full');
    expect(normalizeScope('other')).toBe('full');
  });

  it('parses deadline labels into months', () => {
    const now = new Date(2026, 0, 5);
    expect(parseDeadlineMonths('6 months', now)).toBe(6);
    expect(parseDeadlineMonths('1 month', now)).toBe(1);
    expect(parseDeadlineMonths('1 year', now)).toBe(12);
    expect(parseDeadlineMonths('2 years', now)).toBe(24);
    expect(parseDeadlineMonths('18 months', now)).toBe(18);
    expect(parseDeadlineMonths('99 months', now)).toBe(36);
    expect(parseDeadlineMonths('0.1 months', now)).toBe(0.25);
    expect(parseDeadlineMonths('Custom · 3 months · by Apr 5, 2026', now)).toBe(3);
    expect(parseDeadlineMonths('Custom date · by Mar 1, 2026 (target date 2026-03-01)', now)).toBeCloseTo(55 / 30.4375, 2);
    expect(parseDeadlineMonths('someday', now)).toBe(1);
    expect(parseDeadlineMonths('', now)).toBe(1);
  });

  it('maps minutes to lesson depth', () => {
    expect(depthForMinutes(5)).toBe('concise');
    expect(depthForMinutes(10)).toBe('concise');
    expect(depthForMinutes(11)).toBe('standard');
    expect(depthForMinutes(20)).toBe('standard');
    expect(depthForMinutes(21)).toBe('deep');
    expect(depthForMinutes(120)).toBe('deep');
    expect(depthLabel('concise')).toContain('Concise');
    expect(depthLabel('standard')).toContain('Steady');
    expect(depthLabel('deep')).toContain('Deep');
  });

  it('distributes levels across branches within the 2–8 per-branch bounds', () => {
    expect(distributeLevels(40, 6)).toEqual([7, 7, 7, 7, 6, 6]);
    // Branch counts clamp to 3–18 and totals clamp to 2–8 per branch.
    expect(distributeLevels(40, 1)).toEqual([8, 8, 8]);
    expect(distributeLevels(100, 8)).toEqual([8, 8, 8, 8, 8, 8, 8, 8]);
    expect(distributeLevels(2, 6)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(distributeLevels(40, 20)).toHaveLength(18);
    expect(distributeLevels(40, 20).reduce((a, b) => a + b, 0)).toBe(40);
    expect(distributeLevels(64, 8).reduce((a, b) => a + b, 0)).toBe(64);
    expect(distributeLevels(130, 18).reduce((a, b) => a + b, 0)).toBe(130);
    expect(Math.max(...distributeLevels(130, 18))).toBeLessThanOrEqual(8);
  });

  it('assigns a biome for every 10-level tier, including frontiers past 60', () => {
    expect(LEVELS_PER_BIOME).toBe(10);
    expect(biomeForLevel(1).id).toBe('home-garden');
    expect(biomeForLevel(10).tier).toBe(0);
    expect(biomeForLevel(11).id).toBe('workshop-town');
    expect(biomeForLevel(21).id).toBe('lookout-peak');
    expect(biomeForLevel(31).id).toBe('sky-citadel');
    expect(biomeForLevel(41).id).toBe('sky-canopy');
    expect(biomeForLevel(51).id).toBe('aurora-summit');
    expect(biomeForLevel(61).tier).toBe(6);
    expect(biomeForLevel(61).id).toBe('frontier-7');
    expect(biomeForLevel(61).name).toBe('Frontier 1');
    expect(biomeForLevel(71).name).toBe('Frontier 2');
    expect(biomeForLevel(0).tier).toBe(0);
  });

  it('formats compact biome range labels', () => {
    expect(biomeRangeLabel(biomeForLevel(1), 6)).toBe('Levels 1–6');
    expect(biomeRangeLabel(biomeForLevel(1), 10)).toBe('Levels 1–10');
    expect(biomeRangeLabel(biomeForLevel(1), 1)).toBe('Level 1');
    expect(biomeRangeLabel(biomeForLevel(11), 21)).toBe('Levels 11–20');
  });

  it('flattens levels, assigns sequential states and groups biomes', () => {
    const raw = {
      goal: 'g',
      learnerName: 'Pranav',
      startingLevel: 'New to it',
      constraints: [],
      minutesPerSession: 20,
      branches: [
        {
          id: 'branch-one',
          title: 'Branch one',
          nodes: Array.from({ length: 12 }, (_, i) => ({ id: `b1-node-${i + 1}`, title: `B1 level ${i + 1}` })),
        },
        {
          id: 'branch-two',
          title: 'Branch two',
          nodes: Array.from({ length: 4 }, (_, i) => ({ id: `b2-node-${i + 1}`, title: `B2 level ${i + 1}` })),
        },
      ],
      prereqs: [],
    };
    const tree = raw as unknown as Parameters<typeof roadmapLevels>[0];
    const levels = roadmapLevels(tree);
    expect(levels).toHaveLength(16);
    expect(levels.map((level) => level.number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(levels[9]!.biome.id).toBe('home-garden');
    expect(levels[10]!.biome.id).toBe('workshop-town');
    expect(levels[10]!.indexInBiome).toBe(0);
    expect(levels[0]!.branch.id).toBe('branch-one');
    expect(levels[15]!.branch.id).toBe('branch-two');

    const states = buildLevelStateMap(levels, ['b1-node-1', 'b1-node-2']);
    expect(states['b1-node-1']).toBe('completed');
    expect(states['b1-node-2']).toBe('completed');
    expect(states['b1-node-3']).toBe('current');
    expect(states['b1-node-4']).toBe('upcoming');
    expect(states['b2-node-4']).toBe('upcoming');
    expect(Object.keys(states)).toHaveLength(16);

    // With nothing mastered the very first level is current.
    const fresh = buildLevelStateMap(levels, []);
    expect(fresh['b1-node-1']).toBe('current');
    expect(fresh['b1-node-2']).toBe('upcoming');

    // With everything mastered no level is current.
    const done = buildLevelStateMap(levels, levels.map((level) => level.node.id));
    expect(Object.values(done).every((state) => state === 'completed')).toBe(true);

    expect(learnStateFor('completed')).toBe('mastered');
    expect(learnStateFor('current')).toBe('active');
    expect(learnStateFor('upcoming')).toBe('dormant');
    expect(learnStateFor('locked')).toBe('dormant');
    expect(learnStateFor(undefined)).toBe('dormant');

    const groups = groupLevelsByBiome(levels);
    expect(groups.map((group) => [group.biome.tier, group.levels.length])).toEqual([
      [0, 10],
      [1, 6],
    ]);
  });
});

/* ====================================================================== */
/* Dates & deadlines                                                      */
/* ====================================================================== */

describe('date helpers', () => {
  it('formats and validates ISO dates strictly', () => {
    expect(todayISO(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(parseISO('2026-01-05')).not.toBeNull();
    expect(parseISO('2026-02-30')).toBeNull();
    expect(parseISO('2026-1-5')).toBeNull();
    expect(parseISO('not-a-date')).toBeNull();
    expect(isValidISODate('2024-02-29')).toBe(true);
    expect(isValidISODate('2025-02-29')).toBe(false);
  });

  it('adds days and months across month/year/leap boundaries', () => {
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysISO('2026-01-05', -5)).toBe('2025-12-31');
    expect(addDaysISO('garbage', 1)).toBe('garbage');
    expect(addMonthsISO('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsISO('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonthsISO('2026-01-05', 6)).toBe('2026-07-05');
    expect(addMonthsISO('bad', 6)).toBe('bad');
    expect(daysBetween('2026-01-05', '2026-01-19')).toBe(14);
    expect(daysBetween('bad', '2026-01-19')).toBe(0);
    expect(daysInMonth(2024, 1)).toBe(29);
    expect(daysInMonth(2026, 1)).toBe(28);
    expect(monthKey(2026, 0)).toBe('2026-01');
  });

  it('maps weekdays to Monday-first indexes and finds week starts', () => {
    expect(weekdayMondayIndex('2026-01-05')).toBe(0); // Monday
    expect(weekdayMondayIndex('2026-01-08')).toBe(3); // Thursday
    expect(weekdayMondayIndex('2026-01-11')).toBe(6); // Sunday
    expect(startOfWeekISO('2026-01-08')).toBe('2026-01-05');
    expect(startOfWeekISO('2026-01-11')).toBe('2026-01-05');
    expect(formatShortDate('2026-01-05')).toBe('Jan 5');
    expect(formatShortDate('nope')).toBe('nope');
    expect(weekdayShort('2026-01-05')).toBe('Mon');
    expect(weekdayShort('nope')).toBe('');
  });

  it('greets by hour of day', () => {
    expect(greetingForNow(new Date(2026, 0, 5, 8))).toBe('Good morning');
    expect(greetingForNow(new Date(2026, 0, 5, 13))).toBe('Good afternoon');
    expect(greetingForNow(new Date(2026, 0, 5, 20))).toBe('Good evening');
  });
});

describe('deadline helpers', () => {
  const now = new Date(2026, 0, 5, 9, 0, 0);

  it('resolves presets and customs into a validated deadline target date', () => {
    expect(createDeadline({ choice: '1 month' }, now)).toEqual({ choice: '1 month', targetDate: '2026-02-05' });
    expect(createDeadline({ choice: '6 months' }, now)).toEqual({ choice: '6 months', targetDate: '2026-07-05' });
    expect(createDeadline({ choice: '1 year' }, now)).toEqual({ choice: '1 year', targetDate: '2027-01-05' });
    expect(createDeadline({ choice: 'custom', customMonths: 3 }, now)).toEqual({
      choice: 'custom',
      customMonths: 3,
      targetDate: '2026-04-05',
    });
    expect(createDeadline({ choice: 'custom', targetDate: '2026-03-01' }, now)).toEqual({
      choice: 'custom',
      targetDate: '2026-03-01',
    });
    // custom months wins over a target date when both are supplied
    expect(createDeadline({ choice: 'custom', customMonths: 2, targetDate: '2026-03-01' }, now).targetDate).toBe('2026-03-05');
    // invalid custom month counts fall through
    expect(createDeadline({ choice: 'custom', customMonths: 0, targetDate: '2026-03-01' }, now).targetDate).toBe('2026-03-01');
    expect(createDeadline({ choice: 'custom', customMonths: 37 }, now)).toEqual({ choice: '1 month', targetDate: '2026-02-05' });
    expect(createDeadline({ choice: 'custom' }, now)).toEqual({ choice: '1 month', targetDate: '2026-02-05' });
    expect(defaultDeadline(now)).toEqual({ choice: '1 month', targetDate: '2026-02-05' });
    expect(presetMonths('1 month')).toBe(1);
    expect(presetMonths('6 months')).toBe(6);
    expect(presetMonths('1 year')).toBe(12);
    expect(isDeadlineChoice('custom')).toBe(true);
    expect(isDeadlineChoice('2 weeks')).toBe(false);
  });

  it('sanitizes stored deadlines and rejects tampered shapes', () => {
    expect(sanitizeDeadline({ choice: '6 months', targetDate: '2026-07-05' })).toEqual({
      choice: '6 months',
      targetDate: '2026-07-05',
    });
    expect(sanitizeDeadline({ choice: 'custom', customMonths: 3, targetDate: '2026-04-05' })).toEqual({
      choice: 'custom',
      customMonths: 3,
      targetDate: '2026-04-05',
    });
    expect(sanitizeDeadline({ choice: 'custom', targetDate: '2026-03-01' })).toEqual({
      choice: 'custom',
      targetDate: '2026-03-01',
    });
    expect(sanitizeDeadline({ choice: '6 months', targetDate: '2026-07-05', customMonths: 3 })).toBeNull();
    expect(sanitizeDeadline({ choice: 'custom', customMonths: 0, targetDate: '2026-04-05' })).toBeNull();
    expect(sanitizeDeadline({ choice: 'custom', customMonths: 37, targetDate: '2026-04-05' })).toBeNull();
    expect(sanitizeDeadline({ choice: 'custom', customMonths: 2.5, targetDate: '2026-04-05' })).toBeNull();
    expect(sanitizeDeadline({ choice: '2 weeks', targetDate: '2026-07-05' })).toBeNull();
    expect(sanitizeDeadline({ choice: '6 months', targetDate: '2026-02-30' })).toBeNull();
    expect(sanitizeDeadline({ choice: '6 months' })).toBeNull();
    expect(sanitizeDeadline(null)).toBeNull();
    expect(sanitizeDeadline([])).toBeNull();
    expect(sanitizeDeadline('6 months')).toBeNull();
  });

  it('builds human labels, prompt input, cache keys and day counts', () => {
    expect(deadlineShort({ choice: '6 months', targetDate: '2026-07-05' })).toBe('6 months');
    expect(deadlineShort({ choice: 'custom', customMonths: 3, targetDate: '2026-04-05' })).toBe('Custom · 3 months');
    expect(deadlineShort({ choice: 'custom', customMonths: 1, targetDate: '2026-02-05' })).toBe('Custom · 1 month');
    expect(deadlineShort({ choice: 'custom', targetDate: '2026-03-01' })).toBe('Custom date');
    expect(formatDeadlineDate('2026-07-05')).toBe('Jul 5, 2026');
    expect(deadlineSummary({ choice: '6 months', targetDate: '2026-07-05' })).toBe('6 months · by Jul 5, 2026');
    expect(deadlineInput({ choice: '6 months', targetDate: '2026-07-05' })).toBe('6 months · by Jul 5, 2026 (target date 2026-07-05)');
    expect(deadlineCacheKey({ choice: '6 months', targetDate: '2026-07-05' })).toBe('6 months');
    expect(deadlineCacheKey({ choice: 'custom', customMonths: 3, targetDate: '2026-04-05' })).toBe('custom-months:3');
    expect(deadlineCacheKey({ choice: 'custom', targetDate: '2026-03-01' })).toBe('custom-date:2026-03-01');
    expect(daysUntilDeadline({ choice: '6 months', targetDate: '2026-01-15' }, now)).toBe(10);
    expect(daysUntilDeadline({ choice: '6 months', targetDate: '2026-01-01' }, now)).toBe(-4);
  });
});

/* ====================================================================== */
/* Domain detection, tracks & gym balance                                 */
/* ====================================================================== */

describe('skill domain detection & tracks', () => {
  it('routes chess, gym and instrument skills into their domain modes', () => {
    expect(detectSkillDomain('Chess')).toBe('chess');
    expect(detectSkillDomain('chess tactics and endgames')).toBe('chess');
    expect(detectSkillDomain('Strength training')).toBe('gym');
    expect(detectSkillDomain('Gym')).toBe('gym');
    expect(detectSkillDomain('weight lifting')).toBe('gym');
    expect(detectSkillDomain('Guitar')).toBe('guitar');
    expect(detectSkillDomain('Piano')).toBe('guitar');
    expect(detectSkillDomain('Python')).toBe('cognitive');
    expect(detectSkillDomain('Blender 3D')).toBe('cognitive');
    expect(detectSkillDomain('Baking')).toBe('cognitive');
    expect(detectSkillDomain('')).toBe('cognitive');
    expect(detectSkillDomain('   ')).toBe('cognitive');
  });

  it('marks gym as guided and everything else as interactive mastery', () => {
    expect(trackModeForDomain('gym')).toBe('guided');
    expect(trackModeForSkill('Strength training')).toBe('guided');
    expect(trackModeForDomain('cognitive')).toBe('interactive');
    expect(trackModeForDomain('chess')).toBe('interactive');
    expect(trackModeForDomain('guitar')).toBe('interactive');
    expect(trackModeForSkill('Python')).toBe('interactive');
    expect(isBetaDomain('chess')).toBe(true);
    expect(isBetaDomain('gym')).toBe(false);
  });

  it('maps time-of-day anchors to clock times', () => {
    expect(timeOfDayOption('morning').clock).toBe('07:30');
    expect(timeOfDayOption('afternoon').clock).toBe('13:00');
    expect(timeOfDayOption('evening').clock).toBe('19:00');
    expect(timeOfDayOption('anytime').clock).toBe('18:00');
    expect(timeOfDayOption('nonsense' as never).id).toBe('evening');
    expect(startTimeForTimeOfDay('morning')).toBe('07:30');
    expect(startTimeForTimeOfDay('anytime')).toBe('18:00');
  });

  it('builds the implementation intention from the anchor, skill, minutes and days', () => {
    const intention = implementationIntention(
      { skill: 'Python', timeOfDay: 'evening', minutesPerSession: 20, activeDays: [0, 2, 4] },
      ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    );
    expect(intention).toBe('After I finish dinner, I will practise Python for 20 minutes on Mon, Wed, Fri.');
    expect(
      implementationIntention(
        { skill: 'Guitar', timeOfDay: 'morning', minutesPerSession: 15, activeDays: [] },
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      ),
    ).toBe(`After I finish my morning coffee, I will practise Guitar for ${15} minutes.`);
  });

  it('spreads domain split labels deterministically across the active weekdays', () => {
    expect(Object.keys(SPLIT_LABELS)).toEqual(['cognitive', 'chess', 'gym', 'guitar']);
    expect(defaultWeeklySplit('gym', [0, 2, 4, 5])).toEqual({ 0: 'Push', 2: 'Pull', 4: 'Squat', 5: 'Hinge' });
    expect(defaultWeeklySplit('cognitive', [0, 2, 4])).toEqual({ 0: 'Learn', 2: 'Practice', 4: 'Recall' });
    expect(defaultWeeklySplit('guitar', [0, 1, 2, 3, 4, 5])).toEqual({
      0: 'Technique',
      1: 'Repertoire',
      2: 'Theory',
      3: 'Ear training',
      4: 'Improvisation',
      5: 'Technique',
    });
    expect(defaultWeeklySplit('chess', [6])).toEqual({ 6: 'Tactics' });
  });

  it('classifies gym labels into movement patterns', () => {
    expect(gymPatternForLabel('Push day')).toBe('push');
    expect(gymPatternForLabel('Pull-ups')).toBe('pull');
    expect(gymPatternForLabel('Legs')).toBe('squat');
    expect(gymPatternForLabel('Squat focus')).toBe('squat');
    expect(gymPatternForLabel('Deadlift')).toBe('hinge');
    expect(gymPatternForLabel('Hinge')).toBe('hinge');
    expect(gymPatternForLabel('Core circuit')).toBe('core');
    expect(gymPatternForLabel('Cardio')).toBeNull();
  });

  it('reports a balanced gym week and flags push/pull or missing squat/hinge imbalances', () => {
    const balanced = gymBalanceReport({ 0: 'Push', 1: 'Pull', 2: 'Squat', 3: 'Hinge', 4: 'Core' }, [0, 1, 2, 3, 4]);
    expect(balanced.status).toBe('balanced');
    expect(balanced.counts).toEqual({ push: 1, pull: 1, squat: 1, hinge: 1, core: 1 });
    expect(balanced.totalPatternDays).toBe(5);
    expect(balanced.warnings).toEqual([]);

    const pushHeavy = gymBalanceReport({ 0: 'Push', 1: 'Push', 2: 'Push', 3: 'Pull' }, [0, 1, 2, 3]);
    expect(pushHeavy.status).toBe('needs-balance');
    expect(pushHeavy.counts.push).toBe(3);
    expect(pushHeavy.counts.pull).toBe(1);
    expect(pushHeavy.warnings.some((w) => /Push volume outweighs pull/.test(w))).toBe(true);
    expect(pushHeavy.warnings.some((w) => /No Hinge day/.test(w))).toBe(true);
    expect(pushHeavy.warnings.some((w) => /No Squat day/.test(w))).toBe(true);

    const pullHeavy = gymBalanceReport({ 0: 'Pull', 1: 'Pull', 2: 'Core' }, [0, 1, 2]);
    expect(pullHeavy.warnings.some((w) => /Pull volume outweighs push/.test(w))).toBe(true);

    // With fewer than 3 sessions the hinge/squat reminders are skipped.
    const shortWeek = gymBalanceReport({ 0: 'Push', 1: 'Pull' }, [0, 1]);
    expect(shortWeek.status).toBe('balanced');
    expect(shortWeek.warnings).toEqual([]);
  });

  it('generates balanced weekly splits from the gym split templates', () => {
    expect(GYM_SPLIT_TEMPLATES.map((template) => template.id)).toEqual(['full-body', 'upper-lower', 'ppl']);
    expect(gymSplitForTemplate('full-body', [0, 2, 4])).toEqual({ 0: 'Squat', 2: 'Push', 4: 'Hinge' });
    expect(gymSplitForTemplate('upper-lower', [0, 1, 2, 3])).toEqual({ 0: 'Push', 1: 'Squat', 2: 'Pull', 3: 'Hinge' });
    expect(gymSplitForTemplate('ppl', [0, 2, 4, 6])).toEqual({ 0: 'Push', 2: 'Pull', 4: 'Squat', 6: 'Hinge' });
    // Unusual input is cleaned: duplicates removed, out-of-range days ignored.
    expect(gymSplitForTemplate('ppl', [4, 0, 4, 9, -1])).toEqual({ 0: 'Push', 4: 'Pull' });
    for (const template of GYM_SPLIT_TEMPLATES) {
      const days = [0, 2, 4];
      const report = gymBalanceReport(gymSplitForTemplate(template.id, days), days);
      expect(report.status).toBe('balanced');
    }
  });
});

/* ====================================================================== */
/* UI-facing helpers: router, status, input, terrain                      */
/* ====================================================================== */

describe('router helpers', () => {
  it('resolves the eight known routes, normalizes trailing slashes and falls back to /', () => {
    expect(ROUTES).toEqual(['/', '/setup', '/app', '/timetable', '/roadmap', '/learn', '/tutor', '/settings']);
    for (const route of ROUTES) expect(resolveRoute(route)).toBe(route);
    expect(resolveRoute('/learn/')).toBe('/learn');
    expect(resolveRoute('/app///')).toBe('/app');
    expect(resolveRoute('/calendar')).toBe('/');
    expect(resolveRoute('/shop')).toBe('/');
    expect(resolveRoute('/app/extra')).toBe('/');
    expect(resolveRoute('')).toBe('/');
  });

  it('exposes exactly five top-level navigation sections', () => {
    expect(NAV_ROUTES.map((route) => route.path)).toEqual(['/app', '/timetable', '/roadmap', '/learn', '/tutor']);
    expect(NAV_ROUTES.map((route) => route.label)).toEqual(['Home', 'Timetable', 'Roadmap', 'Learn', 'AI Tutor']);
  });

  it('detects the edit-setup utility route only for /setup?edit=1', () => {
    expect(isEditSetup('/setup', '?edit=1')).toBe(true);
    expect(isEditSetup('/setup/', '?edit=1')).toBe(true);
    expect(isEditSetup('/setup', '')).toBe(false);
    expect(isEditSetup('/setup', '?edit=0')).toBe(false);
    expect(isEditSetup('/app', '?edit=1')).toBe(false);
    expect(hrefFor('/timetable')).toBe('/timetable');
  });

  it('gives every route a distinct document title', () => {
    const titles = ROUTES.map((route) => routeTitle(route));
    expect(new Set(titles).size).toBe(ROUTES.length);
    expect(routeTitle('/app')).toBe('Today Dashboard · Learn Easy');
    expect(routeTitle('/timetable')).toContain('Timetable');
    expect(routeTitle('/roadmap')).toContain('Roadmap');
    expect(routeTitle('/learn')).toBe('Learn · Learn Easy');
    expect(routeTitle('/tutor')).toBe('AI Tutor · Learn Easy');
    expect(routeTitle('/')).toContain('Learn Easy');
  });
});

describe('status badges & retry banner copy', () => {
  it('maps generation sources to badge kinds and labels', () => {
    expect(badgeKind('ai', false)).toBe('live');
    expect(badgeKind('ai', true)).toBe('cached');
    expect(badgeKind('fallback', false)).toBe('fallback');
    expect(badgeLabel('live')).toBe('LIVE AI');
    expect(badgeLabel('cached')).toBe('CACHED AI');
    expect(badgeLabel('fallback')).toBe('DEMO FALLBACK');
    expect(badgeTitle('live').length).toBeGreaterThan(10);
    expect(badgeForMeta(null)).toBe('fallback');
    expect(badgeForMeta({ source: 'ai', cached: true })).toBe('cached');
    expect(badgeForMeta({ source: 'fallback', cached: false })).toBe('fallback');
  });

  it('describes generation errors with HTTP status when present', () => {
    expect(describeGenerationError(null)).toBe('Live service unavailable.');
    expect(describeGenerationError({ code: 'rate-limited', reason: 'Busy', status: 429 })).toBe('HTTP 429 · Busy');
    expect(describeGenerationError({ code: 'offline', reason: 'Network down.' })).toBe('Network down.');
  });

  it('writes clean, code-specific retry banner copy without raw JSON', () => {
    expect(retryBannerCopy(null).title).toContain('unavailable');
    expect(retryBannerCopy({ code: 'rate-limited', reason: 'x' }).title).toContain('rate-limited');
    expect(retryBannerCopy({ code: 'server-error', reason: 'x' }).title).toContain('temporarily unavailable');
    expect(retryBannerCopy({ code: 'other', reason: 'x', status: 503 }).title).toContain('temporarily unavailable');
    expect(retryBannerCopy({ code: 'missing-key', reason: 'x' }).title).toContain('not configured');
    expect(retryBannerCopy({ code: 'offline', reason: 'x' }).title).toContain('offline');
    expect(retryBannerCopy({ code: 'invalid-response', reason: 'x' }).title).toContain('could not be verified');
    const other = retryBannerCopy({ code: 'auth', reason: 'Key rejected.' });
    expect(other.title).toBe('Live AI request failed');
    expect(other.detail).toContain('Key rejected.');
    expect(other.detail).toContain('Demo Fallback');
  });
});

describe('input helpers', () => {
  it('cleans, de-duplicates, truncates and caps learner constraints', () => {
    expect(cleanConstraints(['  Project   first ', 'project first', 'Exam cram', 'Third'])).toEqual([
      'Project first',
      'Exam cram',
    ]);
    expect(cleanConstraints(['   ', 'a'.repeat(80)])).toEqual(['a'.repeat(40)]);
    expect(cleanConstraints([])).toEqual([]);
  });

  it('turns a saved profile into shared generator input', () => {
    const profile = makeProfile({ activeDays: [0, 2, 4], activeDaysPerWeek: 3, minutesPerSession: 45 });
    const input = treeInputFrom(profile, '  Pranav  ', ['Project-first', 'Exam cram', 'Ignored']);
    expect(input).toEqual({
      skill: 'Python',
      level: 'Know the basics',
      goal: 'Finish a project',
      deadline: deadlineInput(profile.deadline),
      constraints: ['Project-first', 'Exam cram'],
      learnerName: 'Pranav',
      minutesPerSession: 45,
      activeDaysPerWeek: 3,
      scope: 'full',
    });
    expect(treeInputFrom(profile, '   ', []).learnerName).toBe('Learner');
  });
});

describe('terrain slots & overrides', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exposes exactly five configurable slots without shipping artwork', () => {
    expect(TERRAIN_SLOTS).toHaveLength(5);
    expect(TERRAIN_SLOTS.map((slot) => slot.tier)).toEqual([0, 1, 2, 3, 4]);
    expect(TERRAIN_SLOTS.map((slot) => slot.defaultPath)).toEqual([
      '/terrain/biome-1.webp',
      '/terrain/biome-2.webp',
      '/terrain/biome-3.webp',
      '/terrain/biome-4.webp',
      '/terrain/biome-5.webp',
    ]);
    expect(terrainSlotFor(0)?.key).toBe('home-garden');
    expect(terrainSlotFor(4)?.key).toBe('sky-canopy');
    expect(terrainSlotFor(5)).toBeNull();
    expect(terrainSlotFor(-1)).toBeNull();
  });

  it('only accepts same-origin paths or https URLs', () => {
    expect(sanitizeTerrainUrl('/terrain/biome-1.png')).toBe('/terrain/biome-1.png');
    expect(sanitizeTerrainUrl('  /terrain/custom.webp  ')).toBe('/terrain/custom.webp');
    expect(sanitizeTerrainUrl('https://cdn.example.com/biome.png')).toBe('https://cdn.example.com/biome.png');
    expect(sanitizeTerrainUrl('/../etc/passwd')).toBeNull();
    expect(sanitizeTerrainUrl('relative/path.png')).toBeNull();
    expect(sanitizeTerrainUrl('http://cdn.example.com/biome.png')).toBeNull();
    expect(sanitizeTerrainUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeTerrainUrl('data:image/png;base64,AAAA')).toBeNull();
    expect(sanitizeTerrainUrl('')).toBeNull();
    expect(sanitizeTerrainUrl('   ')).toBeNull();
    expect(sanitizeTerrainUrl(`/${'a'.repeat(401)}`)).toBeNull();
  });

  it('resolves the override first, then the default slot path', () => {
    expect(terrainImageUrl(0)).toBe('/terrain/biome-1.webp');
    expect(terrainImageUrl(2, { 2: 'https://cdn.example.com/peak.jpg' })).toBe('https://cdn.example.com/peak.jpg');
    expect(terrainImageUrl(2, { 2: 'http://insecure.example.com/peak.jpg' })).toBe('/terrain/biome-3.webp');
    expect(terrainImageUrl(4, { 4: '/terrain/custom.png' })).toBe('/terrain/custom.png');
    expect(terrainImageUrl(9)).toBeNull();
  });

  it('round-trips sanitized overrides through localStorage', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    expect(readTerrainOverrides()).toEqual({});

    writeTerrainOverrides({
      0: 'https://cdn.example.com/garden.png',
      1: 'http://evil.example.com/x.png',
      4: '/terrain/sky.png',
      9: 'https://cdn.example.com/ignored.png',
    });
    const raw = JSON.parse(storage.getItem(TERRAIN_OVERRIDE_KEY)!) as Record<string, string>;
    expect(raw).toEqual({
      'home-garden': 'https://cdn.example.com/garden.png',
      'sky-canopy': '/terrain/sky.png',
    });
    expect(readTerrainOverrides()).toEqual({ 0: 'https://cdn.example.com/garden.png', 4: '/terrain/sky.png' });

    // Clearing every slot removes the key entirely (no lingering "{}" entry).
    writeTerrainOverrides({});
    expect(storage.getItem(TERRAIN_OVERRIDE_KEY)).toBeNull();
    expect(readTerrainOverrides()).toEqual({});

    storage.setItem(TERRAIN_OVERRIDE_KEY, '{not json');
    expect(readTerrainOverrides()).toEqual({});
    storage.setItem(TERRAIN_OVERRIDE_KEY, JSON.stringify(['nope']));
    expect(readTerrainOverrides()).toEqual({});
    storage.setItem(
      TERRAIN_OVERRIDE_KEY,
      JSON.stringify({ 'home-garden': 'javascript:alert(1)', 'workshop-town': 42 }),
    );
    expect(readTerrainOverrides()).toEqual({});
  });
});
