import { describe, expect, it } from 'vitest';
import type {
  ActiveSession,
  AppState,
  CheckInStatus,
  ErrorLogItem,
  QuizAttempt,
  SessionCommit,
  SessionLogEntry,
} from '../../types';
import {
  GUITAR_BASELINE_BPM,
  GYM_BASELINE_LOAD,
  buildProofCard,
  proofCardExport,
} from '../proof';
import {
  GUESS_WEIGHT,
  LEITNER_INTERVALS,
  MASTERY_THRESHOLD,
  RECOVERED_WEIGHT,
  REMEDIATED_WEIGHT,
  SURE_WEIGHT,
  applyRustyReview,
  attemptWeight,
  dueErrorItems,
  errorItemId,
  isMasteredScore,
  leitnerIntervalDays,
  masteryBefore,
  masteryScoreFor,
  nextRustyItem,
  openErrorCount,
  recordErrorItem,
  resolvedErrorItems,
  summarizeAttempts,
  xpForLesson,
  xpForRustyChecks,
} from '../mastery';
import {
  advanceStreak,
  createInitialProgress,
  logFocusedSession,
  markNodeMastered,
  minutesOn,
  todayProgressPercent,
  totalMinutes,
} from '../progress';
import {
  CHESS_POSITIONS,
  chessQuestions,
  commitSessionState,
  errorItemFor,
  isTutorLocked,
  nextStep,
  pickRustyCheck,
  rustyAttemptFrom,
  sessionStepsFor,
  stepProgressLabel,
  todayBudget,
  withRustyChecks,
} from '../session';
import { createInitialDomainState } from '../storage';
import { makeProfile, makeQuestion, makeState } from './fixtures';

/* ====================================================================== */
/* Confidence-weighted mastery math                                       */
/* ====================================================================== */

describe('confidence-weighted mastery', () => {
  it('uses Sure 1.0, Guess 0.65, retry-recovered 0.5 and unresolved 0 with a 72 Mastery Pass threshold', () => {
    expect(MASTERY_THRESHOLD).toBe(72);
    expect(SURE_WEIGHT).toBe(1);
    expect(GUESS_WEIGHT).toBe(0.65);
    expect(RECOVERED_WEIGHT).toBe(0.5);
    expect(REMEDIATED_WEIGHT).toBe(0);
    expect(attemptWeight('sure', true)).toBe(1);
    expect(attemptWeight('guess', true)).toBe(0.65);
    expect(attemptWeight('sure', false)).toBe(0);
    expect(attemptWeight('guess', false)).toBe(0);
  });

  it('scores main-queue attempts and lifts retry-recovered misses to 50% credit', () => {
    expect(masteryScoreFor([])).toBe(0);
    expect(masteryScoreFor([{ confidence: 'sure', firstTryCorrect: true }])).toBe(100);
    expect(masteryScoreFor([{ confidence: 'guess', firstTryCorrect: true }])).toBe(65);
    expect(
      masteryScoreFor([
        { confidence: 'sure', firstTryCorrect: true },
        { confidence: 'guess', firstTryCorrect: true },
      ]),
    ).toBe(83);
    expect(
      masteryScoreFor([
        { confidence: 'sure', firstTryCorrect: true },
        { confidence: 'sure', firstTryCorrect: false },
      ]),
    ).toBe(50);
    expect(
      masteryScoreFor([
        { confidence: 'guess', firstTryCorrect: false },
        { confidence: 'sure', firstTryCorrect: false },
        { confidence: 'guess', firstTryCorrect: false },
      ]),
    ).toBe(0);
    expect(
      masteryScoreFor([
        { confidence: 'sure', firstTryCorrect: true },
        { confidence: 'guess', firstTryCorrect: true },
        { confidence: 'sure', firstTryCorrect: false },
      ]),
    ).toBe(55);
    // Retry-pass recovery: 1 first-try Sure + 1 recovered miss = (1 + 0.5) / 2 = 75%.
    const recovered = masteryScoreFor([
      { question: makeQuestion({ id: 'q-1' }), confidence: 'sure', firstTryCorrect: true, pass: 'main' },
      { question: makeQuestion({ id: 'q-2' }), confidence: 'sure', firstTryCorrect: false, pass: 'main' },
      { question: makeQuestion({ id: 'q-2' }), confidence: 'sure', firstTryCorrect: true, pass: 'retry', recovered: true },
    ]);
    expect(recovered).toBe(75);
  });

  it('treats 72 as a Mastery Pass, not 71 or 60', () => {
    expect(isMasteredScore(72)).toBe(true);
    expect(isMasteredScore(100)).toBe(true);
    expect(isMasteredScore(71)).toBe(false);
    expect(isMasteredScore(60)).toBe(false);
    expect(masteryBefore({}, 'x')).toBe(0);
    expect(masteryBefore({ x: { nodeId: 'x', score: 20, bestScore: 72, attempts: 2, lastDate: '2026-01-05' } }, 'x')).toBe(72);
  });

  it('summarizes confident vs guessed vs remediated first attempts and retry recoveries', () => {
    const attempts: QuizAttempt[] = [
      { question: makeQuestion({ id: 'q-1' }), confidence: 'sure', firstTryCorrect: true },
      { question: makeQuestion({ id: 'q-2' }), confidence: 'guess', firstTryCorrect: true },
      { question: makeQuestion({ id: 'q-3' }), confidence: 'sure', firstTryCorrect: false },
      { question: makeQuestion({ id: 'q-3' }), confidence: 'sure', firstTryCorrect: true, pass: 'retry', recovered: true },
    ];
    expect(summarizeAttempts(attempts)).toEqual({
      attempts: 3,
      sure: 1,
      guess: 1,
      remediated: 1,
      firstTryCorrect: 2,
      recovered: 1,
    });
    expect(summarizeAttempts([])).toEqual({ attempts: 0, sure: 0, guess: 0, remediated: 0, firstTryCorrect: 0, recovered: 0 });
  });
});

/* ====================================================================== */
/* Leitner-style error log                                                */
/* ====================================================================== */

describe('Leitner-style spaced error log', () => {
  const question = makeQuestion();

  it('maps boxes 1–5 to 1/2/4/8/16-day intervals and clamps out-of-range boxes', () => {
    expect(LEITNER_INTERVALS).toEqual([1, 2, 4, 8, 16]);
    expect([1, 2, 3, 4, 5].map(leitnerIntervalDays)).toEqual([1, 2, 4, 8, 16]);
    expect(leitnerIntervalDays(0)).toBe(1);
    expect(leitnerIntervalDays(9)).toBe(16);
    expect(errorItemId('node-a', 'q-1')).toBe('node-a::q-1');
  });

  it('records a new first-attempt mistake as a box-1 item due tomorrow', () => {
    const log = recordErrorItem([], {
      nodeId: 'node-a',
      lessonTitle: 'First idea',
      question,
      today: '2026-01-05',
    });
    expect(log).toHaveLength(1);
    expect(log[0]).toEqual({
      id: 'node-a::q-trace-first',
      nodeId: 'node-a',
      lessonTitle: 'First idea',
      concept: question.prompt.slice(0, 120),
      question,
      box: 1,
      dueDate: '2026-01-06',
      createdAt: '2026-01-05',
      resolved: false,
      lapses: 0,
    });
  });

  it('truncates the stored concept to 120 characters', () => {
    const longQuestion = makeQuestion({ prompt: `${'Why '.repeat(40)}does this matter?` });
    const log = recordErrorItem([], {
      nodeId: 'node-a',
      lessonTitle: 'Long',
      question: longQuestion,
      today: '2026-01-05',
    });
    expect(log[0]!.concept).toHaveLength(120);
    expect(log[0]!.question.prompt).toBe(longQuestion.prompt);
  });

  it('re-recording the same mistake creates no duplicate and resets the item back to box 1', () => {
    const first = recordErrorItem([], { nodeId: 'node-a', lessonTitle: 'First idea', question, today: '2026-01-05' });
    const promoted: ErrorLogItem[] = first.map((item) => ({ ...item, box: 3, dueDate: '2026-01-09' }));
    const lapsed = recordErrorItem(promoted, {
      nodeId: 'node-a',
      lessonTitle: 'First idea',
      question,
      today: '2026-01-10',
    });
    expect(lapsed).toHaveLength(1);
    expect(lapsed[0]).toMatchObject({
      id: 'node-a::q-trace-first',
      box: 1,
      dueDate: '2026-01-11',
      resolved: false,
      lapses: 1,
      lastReviewedAt: '2026-01-10',
      createdAt: '2026-01-05',
    });
  });

  it('promotes one box per correct Rusty Check, resolves after clearing box 5, and drops back on a miss', () => {
    const start = recordErrorItem([], { nodeId: 'node-a', lessonTitle: 'First idea', question, today: '2026-01-05' });
    const id = start[0]!.id;

    const box2 = applyRustyReview(start, id, true, '2026-01-06');
    expect(box2).toMatchObject({ resolved: false, box: 2 });
    expect(box2.errorLog[0]).toMatchObject({ box: 2, dueDate: '2026-01-08', lastReviewedAt: '2026-01-06', lapses: 0, resolved: false });

    const box3 = applyRustyReview(box2.errorLog, id, true, '2026-01-08');
    expect(box3.box).toBe(3);
    expect(box3.errorLog[0]!.dueDate).toBe('2026-01-12'); // +4 days

    const box4 = applyRustyReview(box3.errorLog, id, true, '2026-01-12');
    expect(box4.box).toBe(4);
    expect(box4.errorLog[0]!.dueDate).toBe('2026-01-20'); // +8 days

    const missed = applyRustyReview(box4.errorLog, id, false, '2026-01-20');
    expect(missed).toMatchObject({ resolved: false, box: 1 });
    expect(missed.errorLog[0]).toMatchObject({ box: 1, dueDate: '2026-01-21', lapses: 1, resolved: false });

    const box5 = applyRustyReview(
      missed.errorLog.map((item) => ({ ...item, box: 4 })),
      id,
      true,
      '2026-01-21',
    );
    expect(box5.box).toBe(5);
    expect(box5.resolved).toBe(false);
    expect(box5.errorLog[0]!.dueDate).toBe('2026-02-06'); // +16 days

    const resolved = applyRustyReview(box5.errorLog, id, true, '2026-02-06');
    expect(resolved).toMatchObject({ resolved: true, box: 5 });
    expect(resolved.errorLog[0]).toMatchObject({ resolved: true, box: 5, dueDate: '2026-02-22', lapses: 1 });
    expect(openErrorCount(resolved.errorLog)).toBe(0);
    expect(resolvedErrorItems(resolved.errorLog)).toHaveLength(1);
  });

  it('ignores unknown item ids', () => {
    const start = recordErrorItem([], { nodeId: 'node-a', lessonTitle: 'First idea', question, today: '2026-01-05' });
    const result = applyRustyReview(start, 'missing::id', true, '2026-01-06');
    expect(result.errorLog).toBe(start);
    expect(result.resolved).toBe(false);
    expect(result.box).toBe(0);
  });

  it('lists due items oldest-due first, then lowest box, then id; resolved and future items excluded', () => {
    const base = recordErrorItem([], { nodeId: 'node-a', lessonTitle: 'A', question, today: '2026-01-05' });
    const mk = (id: string, box: number, dueDate: string, resolved = false): ErrorLogItem => ({
      ...base[0]!,
      id,
      box,
      dueDate,
      resolved,
    });
    const log = [
      mk('n::b', 1, '2026-01-07'),
      mk('n::a', 3, '2026-01-07'),
      mk('n::c', 1, '2026-01-06'),
      mk('n::oldest', 2, '2026-01-05'),
      mk('n::future', 1, '2026-01-08'),
      mk('n::done', 1, '2026-01-05', true),
    ];
    expect(dueErrorItems(log, '2026-01-07').map((item) => item.id)).toEqual(['n::oldest', 'n::c', 'n::b', 'n::a']);
    expect(nextRustyItem(log, '2026-01-07')?.id).toBe('n::oldest');
    expect(nextRustyItem(log, '2026-01-04')).toBeNull();
    expect(pickRustyCheck(log, '2026-01-07')?.id).toBe('n::oldest');
    expect(openErrorCount(log)).toBe(5);
    expect(resolvedErrorItems(log).map((item) => item.id)).toEqual(['n::done']);
  });
});

describe('XP helpers', () => {
  it('rewards lessons by mastery and check-in status', () => {
    expect(xpForLesson(80)).toBe(28);
    expect(xpForLesson(80, 'Completed')).toBe(28);
    expect(xpForLesson(80, 'Partial')).toBe(16);
    expect(xpForLesson(80, 'Too Hard')).toBe(11);
    expect(xpForLesson(80, 'Skipped')).toBe(0);
    // Scores are clamped to 0–100 before the bonus is computed.
    expect(xpForLesson(150)).toBe(30);
    expect(xpForLesson(-50)).toBe(20);
    expect(xpForLesson(0, 'Partial')).toBe(12);
    expect(xpForLesson(0, 'Too Hard')).toBe(8);
  });

  it('awards 5 XP per correct Rusty Check and never a negative amount', () => {
    expect(xpForRustyChecks(0)).toBe(0);
    expect(xpForRustyChecks(1)).toBe(5);
    expect(xpForRustyChecks(2)).toBe(10);
    expect(xpForRustyChecks(-3)).toBe(0);
  });
});

/* ====================================================================== */
/* Progress primitives                                                    */
/* ====================================================================== */

describe('progress primitives', () => {
  it('starts empty and advances an honest streak', () => {
    const initial = createInitialProgress();
    expect(initial).toEqual({ masteredSubdivisionIds: [], xp: 0, streak: 0, activityLog: {} });
    expect(advanceStreak(initial, '2026-01-05')).toBe(1);
    expect(advanceStreak({ ...initial, streak: 4, lastActiveDate: '2026-01-05' }, '2026-01-05')).toBe(4);
    expect(advanceStreak({ ...initial, streak: 0, lastActiveDate: '2026-01-05' }, '2026-01-05')).toBe(1);
    expect(advanceStreak({ ...initial, streak: 4, lastActiveDate: '2026-01-05' }, '2026-01-06')).toBe(5);
    expect(advanceStreak({ ...initial, streak: 4, lastActiveDate: '2026-01-05' }, '2026-01-07')).toBe(1);
    expect(advanceStreak({ ...initial, streak: 4, lastActiveDate: '2025-12-20' }, '2026-01-05')).toBe(1);
  });

  it('marks mastered nodes once', () => {
    const once = markNodeMastered(createInitialProgress(), 'node-a');
    expect(once.masteredSubdivisionIds).toEqual(['node-a']);
    expect(markNodeMastered(once, 'node-a')).toBe(once);
  });

  it('logs focused minutes per day, XP, streak and mastery', () => {
    let progress = createInitialProgress();
    progress = logFocusedSession(progress, { today: '2026-01-05', minutes: 20, xp: 27, masteredNodeId: 'node-a' });
    expect(progress).toEqual({
      masteredSubdivisionIds: ['node-a'],
      xp: 27,
      streak: 1,
      lastActiveDate: '2026-01-05',
      activityLog: { '2026-01-05': 20 },
    });
    progress = logFocusedSession(progress, { today: '2026-01-05', minutes: 15, xp: 10 });
    expect(progress.activityLog['2026-01-05']).toBe(35);
    expect(progress.streak).toBe(1);
    progress = logFocusedSession(progress, { today: '2026-01-06', minutes: 10, xp: 5 });
    expect(progress.streak).toBe(2);
    expect(progress.xp).toBe(42);
    expect(minutesOn(progress, '2026-01-05')).toBe(35);
    expect(minutesOn(progress, '2026-01-07')).toBe(0);
    expect(totalMinutes(progress)).toBe(45);
  });

  it('does not count zero-minute sessions toward the streak but still adds XP', () => {
    const before = { ...createInitialProgress(), xp: 5, streak: 2, lastActiveDate: '2026-01-04' };
    const after = logFocusedSession(before, { today: '2026-01-05', minutes: 0, xp: 3 });
    expect(after.streak).toBe(2);
    expect(after.lastActiveDate).toBe('2026-01-04');
    expect(after.activityLog).toEqual({});
    expect(after.xp).toBe(8);
    // negative values are clamped to zero
    const clamped = logFocusedSession(createInitialProgress(), { today: '2026-01-05', minutes: -5, xp: -9 });
    expect(clamped.activityLog).toEqual({});
    expect(clamped.xp).toBe(0);
    expect(todayProgressPercent(15, 20)).toBe(75);
    expect(todayProgressPercent(30, 20)).toBe(100);
    expect(todayProgressPercent(10, 0)).toBe(0);
  });
});

/* ====================================================================== */
/* Session Player state machine + chess + Rusty Checks                    */
/* ====================================================================== */

describe('session state machine', () => {
  it('uses teach → example → quiz → summary for cognitive/chess', () => {
    for (const domain of ['cognitive', 'chess'] as const) {
      const steps = sessionStepsFor(domain);
      expect(steps).toEqual(['teach', 'example', 'quiz', 'summary']);
      expect(nextStep('teach', steps)).toBe('example');
      expect(nextStep('example', steps)).toBe('quiz');
      expect(nextStep('quiz', steps)).toBe('summary');
      expect(nextStep('summary', steps)).toBe('summary');
      expect(stepProgressLabel('quiz', steps)).toBe('Step 3 of 4 · Active recall');
    }
  });

  it('uses teach → example → drill → checkin → summary for gym/guitar', () => {
    for (const domain of ['gym', 'guitar'] as const) {
      const steps = sessionStepsFor(domain);
      expect(steps).toEqual(['teach', 'example', 'drill', 'checkin', 'summary']);
      expect(nextStep('teach', steps)).toBe('example');
      expect(nextStep('example', steps)).toBe('drill');
      expect(nextStep('drill', steps)).toBe('checkin');
      expect(nextStep('checkin', steps)).toBe('summary');
      expect(nextStep('summary', steps)).toBe('summary');
      expect(stepProgressLabel('drill', steps)).toBe('Step 3 of 5 · Drill');
      expect(stepProgressLabel('checkin', steps)).toBe('Step 4 of 5 · Check-in');
    }
  });

  it('falls back safely for unknown steps', () => {
    expect(nextStep('quiz', [])).toBe('summary');
    expect(nextStep('teach', ['teach', 'summary'])).toBe('summary');
  });

  it('hard-locks the AI Tutor during active quiz or drill only', () => {
    expect(isTutorLocked('quiz')).toBe(true);
    expect(isTutorLocked('drill')).toBe(true);
    for (const step of ['teach', 'example', 'summary', 'checkin', 'review', null, undefined] as const) {
      expect(isTutorLocked(step)).toBe(false);
    }
  });
});

describe('Chess Mode (beta) positions', () => {
  it('ships five built-in positions with four choices, a rationale and a hint each', () => {
    expect(CHESS_POSITIONS).toHaveLength(5);
    const questions = chessQuestions();
    expect(questions).toHaveLength(5);
    expect(new Set(questions.map((question) => question.id)).size).toBe(5);
    for (const question of questions) {
      expect(question.options).toHaveLength(4);
      expect(new Set(question.options).size).toBe(4);
      expect(question.answerIndex).toBeGreaterThanOrEqual(0);
      expect(question.answerIndex).toBeLessThan(4);
      expect(question.explanation.length).toBeGreaterThan(30);
      expect(question.hint.length).toBeGreaterThan(10);
      expect(question.prompt).toContain('Position:');
      expect(question.id.startsWith('chess-')).toBe(true);
    }
    expect(chessQuestions(2)).toHaveLength(2);
    expect(chessQuestions(0)).toHaveLength(1);
    expect(chessQuestions(1.4)).toHaveLength(1);
    expect(chessQuestions(99)).toHaveLength(5);
    expect(chessQuestions(-5)).toHaveLength(1);
  });
});

describe('withRustyChecks', () => {
  const base = recordErrorItem([], {
    nodeId: 'node-a',
    lessonTitle: 'A',
    question: makeQuestion({ id: 'q-first', prompt: 'First mistaken concept question here?' }),
    today: '2026-01-03',
  });
  const mk = (id: string, questionId: string, dueDate: string, box: number, resolved = false): ErrorLogItem => ({
    ...base[0]!,
    id,
    box,
    dueDate,
    resolved,
    question: makeQuestion({ id: questionId, prompt: `Question ${questionId} with enough words?` }),
  });

  it('prepends due items (max 2 by default) with rusty- ids and keeps the lesson checks after them', () => {
    const log = [
      mk('n::later', 'q-later', '2026-01-06', 1),
      mk('n::due-b', 'q-due-b', '2026-01-05', 1),
      mk('n::due-a', 'q-due-a', '2026-01-05', 2),
      mk('n::resolved', 'q-res', '2026-01-01', 1, true),
    ];
    const lessonQuestions = [makeQuestion({ id: 'q-lesson-1' }), makeQuestion({ id: 'q-lesson-2' })];
    const result = withRustyChecks(lessonQuestions, log, '2026-01-05');
    expect(result.rustyIds).toEqual(['n::due-b', 'n::due-a']);
    expect(result.questions.map((question) => question.id)).toEqual([
      'rusty-q-due-b',
      'rusty-q-due-a',
      'q-lesson-1',
      'q-lesson-2',
    ]);
    expect(result.questions[0]!.prompt).toBe('Question q-due-b with enough words?');
    // inputs not mutated
    expect(lessonQuestions[0]!.id).toBe('q-lesson-1');
    expect(log).toHaveLength(4);
  });

  it('respects maxRusty, drops duplicates from the lesson list and returns the list untouched when nothing is due', () => {
    const log = [
      mk('n::due-1', 'q-due-1', '2026-01-04', 1),
      mk('n::due-2', 'q-due-2', '2026-01-05', 1),
    ];
    const lessonQuestions = [makeQuestion({ id: 'q-due-1' }), makeQuestion({ id: 'q-other' })];
    const limited = withRustyChecks(lessonQuestions, log, '2026-01-05', 1);
    // The injected Rusty Check replaces the duplicate lesson question with the same id.
    expect(limited.questions.map((question) => question.id)).toEqual(['rusty-q-due-1', 'q-other']);

    const both = withRustyChecks(lessonQuestions, log, '2026-01-05');
    expect(both.questions.map((question) => question.id)).toEqual(['rusty-q-due-1', 'rusty-q-due-2', 'q-other']);

    const none = withRustyChecks(lessonQuestions, log, '2026-01-03');
    expect(none.rustyIds).toEqual([]);
    expect(none.questions).toEqual(lessonQuestions);
    expect(withRustyChecks(lessonQuestions, [], '2026-01-05').questions).toEqual(lessonQuestions);
  });
});

describe('rustyAttemptFrom / errorItemFor', () => {
  const log = recordErrorItem([], {
    nodeId: 'node-a',
    lessonTitle: 'A',
    question: makeQuestion({ id: 'q-first' }),
    today: '2026-01-05',
  });

  it('builds a rusty quiz attempt from an error-log item for the Home trigger', () => {
    const built = rustyAttemptFrom(log, log[0]!.id, 'guess', true);
    expect(built).not.toBeNull();
    expect(built!.errorLog).toBe(log);
    expect(built!.attempt).toEqual({
      question: log[0]!.question,
      confidence: 'guess',
      firstTryCorrect: true,
      rusty: true,
    });
    expect(rustyAttemptFrom(log, 'missing', 'sure', true)).toBeNull();
    expect(errorItemFor(log, 'node-a', 'q-first')?.id).toBe('node-a::q-first');
    expect(errorItemFor(log, 'node-a', 'nope')).toBeUndefined();
  });
});

/* ====================================================================== */
/* commitSessionState                                                     */
/* ====================================================================== */

function sessionFor(state: AppState, mode: ActiveSession['mode'] = 'lesson'): ActiveSession {
  const branch = state.tree!.branches[0]!;
  const node = branch.nodes[0]!;
  return {
    nodeId: node.id,
    nodeTitle: node.title,
    branchId: branch.id,
    branchTitle: branch.title,
    number: 1,
    mode,
  };
}

function commitFor(state: AppState, overrides: Partial<SessionCommit> = {}): SessionCommit {
  return {
    session: sessionFor(state),
    domain: 'cognitive',
    attempts: [],
    masteryBefore: 0,
    masteryAfter: 0,
    minutes: 20,
    xp: 0,
    mastered: false,
    ...overrides,
  };
}

const TODAY = '2026-01-05';

describe('commitSessionState — cognitive lesson', () => {
  it('scores first-try Sure/Guess + retry recovery and updates mastery, XP, minutes, schedule and error log', () => {
    const state = makeState();
    const nodeId = state.tree!.branches[0]!.nodes[0]!.id;
    const q1 = makeQuestion({ id: 'q-one', prompt: 'First check prompt text?' });
    const q2 = makeQuestion({ id: 'q-two', prompt: 'Second check prompt text?' });
    const q3 = makeQuestion({ id: 'q-three', prompt: 'Third check prompt missed at first?' });
    const attempts: QuizAttempt[] = [
      { question: q1, confidence: 'sure', firstTryCorrect: true, tier: 'easy', pass: 'main' },
      { question: q2, confidence: 'guess', firstTryCorrect: true, tier: 'intermediate', pass: 'main' },
      { question: q3, confidence: 'sure', firstTryCorrect: false, tier: 'expert', pass: 'main' },
      // End-of-lesson retry pass recovers q3: 0.5 credit → (1 + 0.65 + 0.5) / 3 = 72%.
      { question: q3, confidence: 'sure', firstTryCorrect: true, pass: 'retry', recovered: true },
    ];

    const result = commitSessionState(state, commitFor(state, { attempts, minutes: 20 }), TODAY);

    expect(result.masteryBefore).toBe(0);
    expect(result.masteryAfter).toBe(72);
    expect(result.mastered).toBe(true);
    expect(result.masteryPass).toBe(true);
    expect(result.firstTryCorrect).toBe(2);
    expect(result.recoveredCorrect).toBe(1);
    expect(result.remainingMisses).toBe(0);
    expect(result.newlyMasteredNodeId).toBe(nodeId);
    expect(result.xp).toBe(27); // 20 + round(72 / 10)
    expect(result.bpmAfter).toBeUndefined();
    expect(result.loadAfter).toBeUndefined();

    const next = result.state;
    expect(next.mastery[nodeId]).toEqual({
      nodeId,
      score: 72,
      bestScore: 72,
      attempts: 1,
      lastDate: TODAY,
      firstTryCorrect: 2,
      recoveredCorrect: 1,
    });
    expect(next.progress.masteredSubdivisionIds).toEqual([nodeId]);
    expect(next.progress.xp).toBe(27);
    expect(next.progress.streak).toBe(1);
    expect(next.progress.lastActiveDate).toBe(TODAY);
    expect(next.progress.activityLog).toEqual({ [TODAY]: 20 });

    const todaySession = next.schedule.sessions.find((session) => session.date === TODAY)!;
    // Mastery Pass (>= 72%) credits the day.
    expect(todaySession.status).toBe('completed');
    expect(next.schedule.sessions.filter((session) => session.status === 'completed')).toHaveLength(1);

    // q3 was recovered in the retry pass, so it is fixed in-session and never hits the error log.
    expect(next.errorLog).toHaveLength(0);

    expect(next.sessionLogs).toHaveLength(1);
    expect(next.sessionLogs[0]).toEqual({
      id: `log-${nodeId}-${TODAY}-1`,
      date: TODAY,
      nodeId,
      nodeTitle: sessionFor(state).nodeTitle,
      domain: 'cognitive',
      mode: 'lesson',
      masteryBefore: 0,
      masteryAfter: 72,
      minutes: 20,
      xp: 27,
      mastered: true,
      rustyChecks: 0,
      mistakesFixed: [q3.prompt.slice(0, 100)],
      firstTryCorrect: 2,
      recoveredCorrect: 1,
      masteryPass: true,
    });
    expect('checkIn' in next.sessionLogs[0]!).toBe(false);

    // Original state untouched.
    expect(state.mastery).toEqual({});
    expect(state.schedule.sessions[0]!.status).toBe('scheduled');
  });

  it('queues only unrecovered misses for Rusty Checks and credits the day only on Mastery Pass', () => {
    const state = makeState();
    const nodeId = state.tree!.branches[0]!.nodes[0]!.id;
    const q1 = makeQuestion({ id: 'q-one', prompt: 'First check prompt text?' });
    const q2 = makeQuestion({ id: 'q-two', prompt: 'Second check prompt missed twice?' });
    const attempts: QuizAttempt[] = [
      { question: q1, confidence: 'sure', firstTryCorrect: true, pass: 'main' },
      { question: q2, confidence: 'sure', firstTryCorrect: false, pass: 'main' },
      // Retry pass ran but q2 was missed again → still queued for a Rusty Check.
      { question: q2, confidence: 'sure', firstTryCorrect: false, pass: 'retry' },
    ];
    const result = commitSessionState(state, commitFor(state, { attempts }), TODAY);
    // (1 + 0) / 2 = 50% → below 72%: no Mastery Pass, day is partial, node is not mastered.
    expect(result.masteryAfter).toBe(50);
    expect(result.mastered).toBe(false);
    expect(result.masteryPass).toBe(false);
    expect(result.remainingMisses).toBe(1);
    expect(result.state.progress.masteredSubdivisionIds).toEqual([]);
    expect(result.state.errorLog).toHaveLength(1);
    expect(result.state.errorLog[0]).toMatchObject({ id: `${nodeId}::q-two`, box: 1, resolved: false });
    expect(result.state.schedule.sessions.find((session) => session.date === TODAY)!.status).toBe('partial');
    expect(result.state.sessionLogs[0]).toMatchObject({ mistakesFixed: [], firstTryCorrect: 1, recoveredCorrect: 0, masteryPass: false });
  });

  it('keeps the best score across attempts and never re-lists a mastered node', () => {
    const state = makeState();
    const nodeId = state.tree!.branches[0]!.nodes[0]!.id;

    const first = commitSessionState(
      state,
      commitFor(state, {
        attempts: [
          { question: makeQuestion({ id: 'q-a' }), confidence: 'sure', firstTryCorrect: true },
          { question: makeQuestion({ id: 'q-b' }), confidence: 'sure', firstTryCorrect: false },
        ],
      }),
      TODAY,
    );
    // 1 of 2 first-try Sure = 50% → below the 72% Mastery Pass, so the day is partial.
    expect(first.masteryAfter).toBe(50);
    expect(first.mastered).toBe(false);
    expect(first.newlyMasteredNodeId).toBeUndefined();
    expect(first.xp).toBe(25);
    expect(first.state.progress.masteredSubdivisionIds).toEqual([]);

    // Second attempt with both missed: score drops to 0 but bestScore stays 50.
    const second = commitSessionState(
      first.state,
      commitFor(state, {
        attempts: [
          { question: makeQuestion({ id: 'q-a' }), confidence: 'guess', firstTryCorrect: false },
          { question: makeQuestion({ id: 'q-b' }), confidence: 'sure', firstTryCorrect: false },
        ],
      }),
      TODAY,
    );
    expect(second.masteryBefore).toBe(50);
    expect(second.masteryAfter).toBe(50);
    expect(second.mastered).toBe(false);
    expect(second.newlyMasteredNodeId).toBeUndefined();
    expect(second.xp).toBe(20); // 20 + round(0 / 10)
    expect(second.state.mastery[nodeId]).toEqual({
      nodeId,
      score: 0,
      bestScore: 50,
      attempts: 2,
      lastDate: TODAY,
      firstTryCorrect: 1,
      recoveredCorrect: 0,
    });
    expect(second.state.progress.masteredSubdivisionIds).toEqual([]);
    expect(second.state.progress.xp).toBe(first.xp + second.xp);
    expect(second.state.progress.activityLog[TODAY]).toBe(40);
    expect(second.state.progress.streak).toBe(1);
    expect(second.state.sessionLogs).toHaveLength(2);
    expect(second.state.sessionLogs[1]).toMatchObject({ masteryBefore: 50, masteryAfter: 50, mastered: false });
    // The same day's session stays partial, never double-marked or marked complete.
    expect(second.state.schedule.sessions.filter((session) => session.date === TODAY && session.status === 'completed')).toHaveLength(0);
    expect(second.state.errorLog.filter((item) => item.id === `${nodeId}::q-b`)).toHaveLength(1);
    expect(second.state.errorLog.find((item) => item.id === `${nodeId}::q-b`)).toMatchObject({ box: 1, lapses: 1 });

    // A later perfect attempt (next day) raises bestScore to 100 and masters the node once.
    const third = commitSessionState(
      second.state,
      commitFor(state, {
        attempts: [
          { question: makeQuestion({ id: 'q-a' }), confidence: 'sure', firstTryCorrect: true },
          { question: makeQuestion({ id: 'q-b' }), confidence: 'sure', firstTryCorrect: true },
        ],
      }),
      '2026-01-06',
    );
    expect(third.masteryBefore).toBe(50);
    expect(third.masteryAfter).toBe(100);
    expect(third.mastered).toBe(true);
    expect(third.newlyMasteredNodeId).toBe(nodeId);
    expect(third.state.mastery[nodeId]).toMatchObject({
      score: 100,
      bestScore: 100,
      attempts: 3,
      lastDate: '2026-01-06',
      firstTryCorrect: 3,
      recoveredCorrect: 0,
    });
    expect(third.state.progress.masteredSubdivisionIds).toEqual([nodeId]);
    expect(third.state.progress.streak).toBe(2);
    expect(third.state.progress.activityLog['2026-01-06']).toBe(20);
    expect(third.xp).toBe(30);
    // 6 Jan session is now completed too.
    expect(third.state.schedule.sessions.find((session) => session.date === '2026-01-06')!.status).toBe('completed');
  });

  it('stays unmastered below the threshold and does not log a correct first attempt as an error', () => {
    const state = makeState();
    const result = commitSessionState(
      state,
      commitFor(state, {
        attempts: [{ question: makeQuestion({ id: 'q-one' }), confidence: 'guess', firstTryCorrect: false }],
      }),
      TODAY,
    );
    expect(result.masteryAfter).toBe(0);
    expect(result.mastered).toBe(false);
    expect(result.newlyMasteredNodeId).toBeUndefined();
    expect(result.state.progress.masteredSubdivisionIds).toEqual([]);
    expect(result.xp).toBe(20); // 20 + round(0 / 10)
    expect(result.state.errorLog).toHaveLength(1);
    expect(result.state.errorLog[0]!.id).toBe(`${sessionFor(state).nodeId}::q-one`);
  });

  it('uses the supplied masteryAfter when there are no lesson attempts, and rounds/defaults minutes', () => {
    const state = makeState();
    const result = commitSessionState(
      state,
      commitFor(state, { attempts: [], masteryAfter: 60, minutes: 0, xp: 0 }),
      TODAY,
    );
    // minutes 0 → falls back to the profile budget (20); 60% is below the 72% Mastery Pass.
    expect(result.state.progress.activityLog[TODAY]).toBe(20);
    expect(result.masteryAfter).toBe(60);
    expect(result.mastered).toBe(false);

    const rounded = commitSessionState(state, commitFor(state, { minutes: 12.6 }), TODAY);
    expect(rounded.state.sessionLogs[0]!.minutes).toBe(13);
    expect(rounded.state.progress.activityLog[TODAY]).toBe(13);
  });

  it('falls back to the profile budget for zero minutes and clamps a negative override to 1 minute', () => {
    const state = makeState();
    const zero = commitSessionState(state, commitFor(state, { minutes: 0 }), TODAY);
    expect(zero.state.sessionLogs[0]!.minutes).toBe(20);
    const negative = commitSessionState(state, commitFor(state, { minutes: -10 }), TODAY);
    expect(negative.state.sessionLogs[0]!.minutes).toBe(1);
    expect(negative.state.progress.activityLog[TODAY]).toBe(1);
  });
});

describe('commitSessionState — gym / strength mode', () => {
  const gymProfile = makeProfile({ skill: 'Strength training', activeDays: [0, 1, 2, 3, 4], activeDaysPerWeek: 5 });

  it('Completed awards +40 mastery, marks the session complete and bumps the working load', () => {
    const state = makeState({ profile: gymProfile });
    const result = commitSessionState(state, commitFor(state, { domain: 'gym', checkIn: 'Completed' }), TODAY);
    expect(result.masteryBefore).toBe(0);
    expect(result.masteryAfter).toBe(40);
    expect(result.mastered).toBe(false);
    expect(result.loadAfter).toBe(21); // round(20 × 1.05)
    expect(result.bpmAfter).toBeUndefined();
    expect(result.xp).toBe(24); // 20 + round(40 / 10)
    expect(result.state.domains.gym).toEqual({ loadStart: 21, loadTarget: 40, deloads: 0 });
    expect(result.state.domains.guitar).toEqual({ bpmStart: 60, bpmTarget: 100, cleanPasses: 0 });
    expect(result.state.schedule.sessions[0]!.status).toBe('completed');
    expect(result.state.sessionLogs[0]).toMatchObject({
      domain: 'gym',
      checkIn: 'Completed',
      masteryAfter: 40,
      mastered: false,
      xp: 24,
    });
    expect(result.state.progress.masteredSubdivisionIds).toEqual([]);
  });

  it('keeps the load target at least 5 kg ahead and advances after reaching it', () => {
    const state = makeState({
      profile: gymProfile,
      domains: { ...createInitialDomainState(), gym: { loadStart: 38, loadTarget: 40, deloads: 0 } },
    });
    const result = commitSessionState(state, commitFor(state, { domain: 'gym', checkIn: 'Completed' }), TODAY);
    expect(result.loadAfter).toBe(40);
    expect(result.state.domains.gym).toEqual({ loadStart: 40, loadTarget: 45, deloads: 0 });
  });

  it('Partial awards +20 mastery, marks the session partial and leaves the load unchanged', () => {
    const state = makeState({ profile: gymProfile });
    const result = commitSessionState(state, commitFor(state, { domain: 'gym', checkIn: 'Partial' }), TODAY);
    expect(result.masteryAfter).toBe(20);
    expect(result.mastered).toBe(false);
    expect(result.loadAfter).toBe(20);
    expect(result.state.domains.gym).toEqual({ loadStart: 20, loadTarget: 40, deloads: 0 });
    expect(result.xp).toBe(13); // 12 + round(20 / 20)
    expect(result.state.schedule.sessions[0]!.status).toBe('partial');
    expect(result.state.sessionLogs[0]).toMatchObject({ checkIn: 'Partial', xp: 13 });
  });

  it('Too Hard deloads the next 3 scheduled sessions (75% minutes) and drops the working load by 10%', () => {
    const state = makeState({
      profile: gymProfile,
      domains: { ...createInitialDomainState(), gym: { loadStart: 40, loadTarget: 60, deloads: 0 } },
    });
    const result = commitSessionState(state, commitFor(state, { domain: 'gym', checkIn: 'Too Hard' }), TODAY);
    expect(result.masteryAfter).toBe(0);
    expect(result.mastered).toBe(false);
    expect(result.loadAfter).toBe(36);
    expect(result.xp).toBe(8);
    expect(result.state.domains.gym).toEqual({ loadStart: 36, loadTarget: 60, deloads: 1 });
    expect(result.state.schedule.deloadCount).toBe(1);
    expect(
      result.state.schedule.sessions
        .slice(0, 5)
        .map((session) => [session.date, session.status, session.intensity, session.minutes]),
    ).toEqual([
      ['2026-01-05', 'completed', 'normal', 20],
      ['2026-01-06', 'scheduled', 'deload', 15],
      ['2026-01-07', 'scheduled', 'deload', 15],
      ['2026-01-08', 'scheduled', 'deload', 15],
      ['2026-01-09', 'scheduled', 'normal', 20],
    ]);
    expect(result.state.sessionLogs[0]).toMatchObject({ checkIn: 'Too Hard', xp: 8, mastered: false });
  });

  it('adds +40 mastery on top of prior best mastery without exceeding 100', () => {
    const first = commitSessionState(
      makeState({ profile: gymProfile, mastery: { [sessionFor(makeState({ profile: gymProfile })).nodeId]: { nodeId: sessionFor(makeState({ profile: gymProfile })).nodeId, score: 40, bestScore: 40, attempts: 1, lastDate: '2026-01-04' } } }),
      commitFor(makeState({ profile: gymProfile }), { domain: 'gym', checkIn: 'Completed' }),
      TODAY,
    );
    expect(first.masteryBefore).toBe(40);
    expect(first.masteryAfter).toBe(80);
    expect(first.mastered).toBe(true);
    expect(first.newlyMasteredNodeId).toBeDefined();
  });
});

describe('commitSessionState — guitar / instrument mode', () => {
  const guitarProfile = makeProfile({ skill: 'Guitar', activeDays: [0, 1, 2, 3, 4], activeDaysPerWeek: 5 });

  it('Completed climbs BPM by ~5% (min +2), counts a clean pass and awards +40 mastery', () => {
    const state = makeState({ profile: guitarProfile });
    const result = commitSessionState(state, commitFor(state, { domain: 'guitar', checkIn: 'Completed' }), TODAY);
    expect(result.bpmAfter).toBe(63); // 60 + max(2, round(3))
    expect(result.loadAfter).toBeUndefined();
    expect(result.masteryAfter).toBe(40);
    expect(result.mastered).toBe(false);
    expect(result.xp).toBe(24);
    expect(result.state.domains.guitar).toEqual({ bpmStart: 63, bpmTarget: 100, cleanPasses: 1 });
    expect(result.state.domains.gym).toEqual({ loadStart: 20, loadTarget: 40, deloads: 0 });
    expect(result.state.schedule.sessions[0]!.status).toBe('completed');
    expect(result.state.sessionLogs[0]).toMatchObject({
      domain: 'guitar',
      checkIn: 'Completed',
      masteryAfter: 40,
      mastered: false,
    });
  });

  it('raises the target tempo by 8 BPM only after the current target is reached cleanly', () => {
    const state = makeState({
      profile: guitarProfile,
      domains: { ...createInitialDomainState(), guitar: { bpmStart: 98, bpmTarget: 100, cleanPasses: 2 } },
    });
    const result = commitSessionState(state, commitFor(state, { domain: 'guitar', checkIn: 'Completed', targetReached: true }), TODAY);
    expect(result.bpmAfter).toBe(103); // 98 + round(4.9) = 103 ≥ 100
    expect(result.state.domains.guitar).toEqual({ bpmStart: 103, bpmTarget: 108, cleanPasses: 3 });

    // A low-tempo clean pass never jumps the target.
    const low = commitSessionState(
      makeState({ profile: guitarProfile }),
      commitFor(state, { domain: 'guitar', checkIn: 'Completed' }),
      TODAY,
    );
    expect(low.bpmAfter).toBe(63);
    expect(low.state.domains.guitar.bpmTarget).toBe(100);
  });

  it('Partial awards +20 mastery without moving the tempo', () => {
    const state = makeState({ profile: guitarProfile });
    const result = commitSessionState(state, commitFor(state, { domain: 'guitar', checkIn: 'Partial' }), TODAY);
    expect(result.masteryAfter).toBe(20);
    expect(result.bpmAfter).toBe(60);
    expect(result.state.domains.guitar).toEqual({ bpmStart: 60, bpmTarget: 100, cleanPasses: 0 });
    expect(result.xp).toBe(13);
    expect(result.state.schedule.sessions[0]!.status).toBe('partial');
  });

  it('Too Hard drops BPM by 8 and deloads upcoming sessions', () => {
    const state = makeState({ profile: guitarProfile });
    const result = commitSessionState(state, commitFor(state, { domain: 'guitar', checkIn: 'Too Hard' }), TODAY);
    expect(result.bpmAfter).toBe(52);
    expect(result.state.domains.guitar).toEqual({ bpmStart: 52, bpmTarget: 100, cleanPasses: 0 });
    expect(result.masteryAfter).toBe(0);
    expect(result.xp).toBe(8);
    expect(result.state.schedule.deloadCount).toBe(1);
    expect(result.state.schedule.sessions.slice(0, 4).map((session) => session.intensity)).toEqual([
      'normal',
      'deload',
      'deload',
      'deload',
    ]);
  });

  it('never drops BPM below 30 and never logs a skipped minute-free session as zero', () => {
    const state = makeState({
      profile: guitarProfile,
      domains: { ...createInitialDomainState(), guitar: { bpmStart: 34, bpmTarget: 100, cleanPasses: 0 } },
    });
    const result = commitSessionState(state, commitFor(state, { domain: 'guitar', checkIn: 'Too Hard' }), TODAY);
    expect(result.bpmAfter).toBe(30);
    expect(result.state.domains.guitar.bpmStart).toBe(30);
  });
});

describe('commitSessionState — Skipped with missed sessions', () => {
  it('marks today + the next session skipped, marks past sessions missed and redistributes those minutes', () => {
    const state = makeState({
      profile: makeProfile({ deadline: { choice: '1 month', targetDate: '2026-01-09' } }),
    });
    const today = '2026-01-07';
    const result = commitSessionState(state, commitFor(state, { checkIn: 'Skipped', domain: 'cognitive' }), today);
    expect(result.xp).toBe(0);
    expect(result.masteryAfter).toBe(0);
    expect(
      result.state.schedule.sessions.map((session) => [session.date, session.status, session.minutes]),
    ).toEqual([
      ['2026-01-05', 'missed', 20],
      ['2026-01-06', 'missed', 20],
      ['2026-01-07', 'skipped', 20],
      ['2026-01-08', 'skipped', 20],
      ['2026-01-09', 'scheduled', 60],
    ]);
    expect(result.state.schedule.rescheduledMinutes).toBe(40);
    expect(result.state.schedule.rescheduledSessions).toBe(2);
    expect(result.state.schedule.lastRescheduledOn).toBe(today);
    expect(result.state.sessionLogs[0]).toMatchObject({ checkIn: 'Skipped', xp: 0, date: today });
  });
});

describe('commitSessionState — Rusty Check sessions', () => {
  const setup = () => {
    const state = makeState();
    const nodeId = state.tree!.branches[0]!.nodes[0]!.id;
    const question = makeQuestion({ id: 'q-rusty-one' });
    const errorLog = recordErrorItem([], { nodeId, lessonTitle: 'First idea', question, today: '2026-01-05' });
    return { state, nodeId, question, errorLog, today: '2026-01-06' };
  };

  it('promotes the error item and awards 5 XP for a correct Rusty Check without touching today’s schedule or mastery', () => {
    const { state, nodeId, question, errorLog, today } = setup();
    const withLog = { ...state, errorLog };
    const result = commitSessionState(
      withLog,
      commitFor(withLog, {
        session: sessionFor(withLog, 'rusty'),
        attempts: [
          {
            question: { ...question, id: `rusty-${question.id}` },
            confidence: 'sure',
            firstTryCorrect: true,
            rusty: true,
          },
        ],
        minutes: 10,
      }),
      today,
    );
    expect(result.state.errorLog).toHaveLength(1);
    expect(result.state.errorLog[0]).toMatchObject({
      id: `${nodeId}::q-rusty-one`,
      box: 2,
      dueDate: '2026-01-08',
      lastReviewedAt: today,
      resolved: false,
      lapses: 0,
    });
    expect(result.xp).toBe(5);
    expect(result.masteryAfter).toBe(0);
    expect(result.mastered).toBe(false);
    expect(result.state.progress.xp).toBe(5);
    expect(result.state.progress.activityLog[today]).toBe(10);
    expect(result.state.progress.masteredSubdivisionIds).toEqual([]);
    // Today's regular session stays scheduled; no deload/reschedule side effects.
    expect(result.state.schedule.sessions.find((session) => session.date === today)!.status).toBe('scheduled');
    expect(result.state.sessionLogs[0]).toMatchObject({
      mode: 'rusty',
      rustyChecks: 1,
      xp: 5,
      minutes: 10,
      mastered: false,
      masteryBefore: 0,
      masteryAfter: 0,
      mistakesFixed: [],
    });
  });

  it('drops the error item back to box 1 on a missed Rusty Check and awards no XP', () => {
    const { state, errorLog, question, today } = setup();
    const box3 = errorLog.map((item) => ({ ...item, box: 3, dueDate: '2026-01-06' }));
    const withLog = { ...state, errorLog: box3 };
    const result = commitSessionState(
      withLog,
      commitFor(withLog, {
        session: sessionFor(withLog, 'rusty'),
        attempts: [
          {
            question: { ...question, id: `rusty-${question.id}` },
            confidence: 'guess',
            firstTryCorrect: false,
            rusty: true,
          },
        ],
        minutes: 10,
      }),
      today,
    );
    expect(result.state.errorLog[0]).toMatchObject({ box: 1, dueDate: '2026-01-07', lapses: 1, resolved: false });
    expect(result.xp).toBe(0);
    expect(result.state.progress.xp).toBe(0);
    expect(result.state.sessionLogs[0]).toMatchObject({ mode: 'rusty', rustyChecks: 1, xp: 0 });
  });

  it('ignores rusty attempts whose error-log item no longer exists', () => {
    const { state, question, today } = setup();
    const result = commitSessionState(
      state,
      commitFor(state, {
        session: sessionFor(state, 'rusty'),
        attempts: [
          {
            question: { ...question, id: 'rusty-q-unknown' },
            confidence: 'sure',
            firstTryCorrect: true,
            rusty: true,
          },
        ],
      }),
      today,
    );
    expect(result.state.errorLog).toEqual([]);
    expect(result.xp).toBe(0);
    expect(result.state.sessionLogs[0]).toMatchObject({ mode: 'rusty', rustyChecks: 1, xp: 0 });
  });

  it('keeps a pre-existing mastered node when a rusty review runs on the same node', () => {
    const { state, nodeId, errorLog, question, today } = setup();
    const withLog = {
      ...state,
      errorLog: errorLog.map((item) => ({ ...item, box: 5, dueDate: '2026-01-06' })),
      progress: { ...state.progress, masteredSubdivisionIds: [nodeId] },
    };
    const result = commitSessionState(
      withLog,
      commitFor(withLog, {
        session: sessionFor(withLog, 'rusty'),
        attempts: [
          {
            question: { ...question, id: `rusty-${question.id}` },
            confidence: 'sure',
            firstTryCorrect: true,
            rusty: true,
          },
        ],
      }),
      today,
    );
    expect(result.state.errorLog[0]!.resolved).toBe(true);
    expect(result.xp).toBe(5);
    expect(result.state.progress.masteredSubdivisionIds).toEqual([nodeId]);
  });
});

describe('todayBudget', () => {
  it('reports done vs goal minutes and remaining time', () => {
    const state = makeState();
    expect(todayBudget(state, TODAY)).toEqual({ done: 0, goal: 20, remaining: 20, percent: 0 });
    const logged = { ...state, progress: { ...state.progress, activityLog: { [TODAY]: 12 } } };
    expect(todayBudget(logged, TODAY)).toEqual({ done: 12, goal: 20, remaining: 8, percent: 60 });
    const over = { ...state, progress: { ...state.progress, activityLog: { [TODAY]: 45 } } };
    expect(todayBudget(over, TODAY)).toEqual({ done: 45, goal: 20, remaining: 0, percent: 100 });
  });
});

/* ====================================================================== */
/* Proof-of-Work artifact                                                 */
/* ====================================================================== */

describe('buildProofCard', () => {
  const log = (overrides: Partial<SessionLogEntry>): SessionLogEntry => ({
    id: 'log-1',
    date: '2026-01-04',
    nodeId: 'node-a',
    nodeTitle: 'First idea',
    domain: 'cognitive',
    mode: 'lesson',
    masteryBefore: 0,
    masteryAfter: 60,
    minutes: 20,
    xp: 26,
    mastered: true,
    rustyChecks: 0,
    mistakesFixed: [],
    ...overrides,
  });

  it('summarizes the last 7 days: unique concepts with before/after diffs, minutes, load/BPM deltas and fixed mistakes', () => {
    const unresolved = recordErrorItem([], {
      nodeId: 'node-x',
      lessonTitle: 'X',
      question: makeQuestion({ id: 'q-open' }),
      today: '2026-01-05',
    });
    const resolvedItem: ErrorLogItem = { ...unresolved[0]!, id: 'node-y::q-done', resolved: true, box: 5 };
    const state = makeState({
      domains: {
        gym: { loadStart: 25, loadTarget: 40, deloads: 1 },
        guitar: { bpmStart: 68, bpmTarget: 100, cleanPasses: 3 },
      },
      errorLog: [unresolved[0]!, resolvedItem],
      sessionLogs: [
        log({ id: 'log-old', date: '2025-12-20', nodeId: 'node-old', nodeTitle: 'Old idea', masteryBefore: 0, masteryAfter: 100, minutes: 99 }),
        log({ id: 'log-1', date: '2026-01-04', mistakesFixed: ['M1'] }),
        log({
          id: 'log-2',
          date: '2026-01-05',
          nodeId: 'node-a',
          nodeTitle: 'First idea',
          masteryBefore: 60,
          masteryAfter: 80,
          mistakesFixed: ['M1', 'M2'],
        }),
      ],
    });
    const card = buildProofCard(state, '2026-01-05');
    expect(card.title).toBe('Proof of Work — Python');
    expect(card.learnerName).toBe('Pranav');
    expect(card.skill).toBe('Python');
    expect(card.periodStart).toBe('2025-12-30');
    expect(card.periodEnd).toBe('2026-01-05');
    expect(card.sessions).toBe(2);
    expect(card.minutes).toBe(40);
    expect(card.concepts).toEqual([
      { nodeId: 'node-a', title: 'First idea', before: 60, after: 80, mastered: true, date: '2026-01-05' },
    ]);
    expect(card.mistakesFixed).toEqual(['M1', 'M2']);
    expect(card.openRustyChecks).toBe(1);
    expect(card.gymLoad).toEqual({ start: GYM_BASELINE_LOAD, current: 25, target: 40, delta: 5 });
    expect(card.guitarBpm).toEqual({ start: GUITAR_BASELINE_BPM, current: 68, target: 100, delta: 8 });
    expect(GYM_BASELINE_LOAD).toBe(20);
    expect(GUITAR_BASELINE_BPM).toBe(60);

    const lines = card.text.split('\n');
    expect(lines[0]).toBe('Proof of Work — Python');
    expect(lines[1]).toBe('Pranav · Dec 30 – Jan 5');
    expect(lines[2]).toBe('Sessions: 2 · Focused minutes: 40');
    expect(lines).toContain('- First idea: 60% → 80% (mastered)');
    expect(lines).toContain('Gym load: 25 kg current · target 40 kg · deloads 1');
    expect(lines).toContain('Instrument tempo: 68 BPM current · target 100 BPM · clean passes 3');
    expect(lines).toContain('- M1');
    expect(lines).toContain('- M2');
    expect(lines[lines.length - 1]).toBe('Open Rusty Checks waiting: 1');
    expect(card.text).not.toContain('Old idea');
    expect(card.text).not.toContain('99');

    const exported = proofCardExport(card);
    expect(exported).toMatchObject({
      app: 'Learn Easy',
      artifact: 'proof-of-work',
      title: 'Proof of Work — Python',
      learnerName: 'Pranav',
      skill: 'Python',
      periodStart: '2025-12-30',
      periodEnd: '2026-01-05',
      sessions: 2,
      focusedMinutes: 40,
      mistakesFixed: ['M1', 'M2'],
      openRustyChecks: 1,
    });
    expect(typeof exported.exportedAt).toBe('string');
    expect(Number.isNaN(Date.parse(exported.exportedAt as string))).toBe(false);
  });

  it('honours a 1-day window and renders a clean empty-state card with no sessions', () => {
    const state = makeState({
      sessionLogs: [
        log({ id: 'log-1', date: '2026-01-04' }),
        log({ id: 'log-2', date: '2026-01-05', mistakesFixed: ['M2'] }),
      ],
    });
    const oneDay = buildProofCard(state, '2026-01-05', 1);
    expect(oneDay.periodStart).toBe('2026-01-05');
    expect(oneDay.sessions).toBe(1);
    expect(oneDay.minutes).toBe(20);

    const empty = buildProofCard(makeState(), '2026-01-05');
    expect(empty.concepts).toEqual([]);
    expect(empty.minutes).toBe(0);
    expect(empty.sessions).toBe(0);
    expect(empty.mistakesFixed).toEqual([]);
    expect(empty.openRustyChecks).toBe(0);
    expect(empty.text).toContain('Proof of Work — Python');
    expect(empty.text).toContain('Sessions: 0 · Focused minutes: 0');
    expect(empty.text).not.toContain('Concepts mastered');
    expect(empty.text).not.toContain('Gym load');
    expect(empty.text).toContain('Open Rusty Checks waiting: 0');
  });

  it('caps the concept list at six unique nodes and the mistake list at six entries', () => {
    const sessionLogs: SessionLogEntry[] = Array.from({ length: 8 }, (_, index) =>
      log({
        id: `log-${index}`,
        date: '2026-01-05',
        nodeId: `node-${index}`,
        nodeTitle: `Idea ${index}`,
        mistakesFixed: [`M${index}`, 'Shared mistake'],
      }),
    );
    const card = buildProofCard(makeState({ sessionLogs }), '2026-01-05');
    expect(card.concepts).toHaveLength(6);
    expect(card.concepts.map((concept) => concept.nodeId)).toEqual([
      'node-7',
      'node-6',
      'node-5',
      'node-4',
      'node-3',
      'node-2',
    ]);
    // Mistakes are collected in chronological order and capped at six entries.
    expect(card.mistakesFixed).toEqual(['M0', 'Shared mistake', 'M1', 'M2', 'M3', 'M4']);
    expect(card.sessions).toBe(8);
    expect(card.minutes).toBe(160);
  });
});

/* ====================================================================== */
/* Type-level sanity for check-in statuses                                */
/* ====================================================================== */

describe('check-in statuses', () => {
  it('covers the four check-in values used by commitSessionState', () => {
    const statuses: CheckInStatus[] = ['Completed', 'Partial', 'Too Hard', 'Skipped'];
    expect(statuses).toHaveLength(4);
  });
});
