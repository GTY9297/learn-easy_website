/* Drift.Path — confidence-weighted mastery + Leitner-style error-log spaced queue (pure). */

import {
  LEITNER_MAX_BOX,
  type CheckInStatus,
  type Confidence,
  type ErrorLogItem,
  type MasteryRecord,
  type QuizAttempt,
  type QuizQuestion,
} from '../types';
import { addDaysISO } from './date';
import { MASTERY_PASS_THRESHOLD } from './sessionPlan';

/** Mastery Pass threshold: 72% (18/25 equivalent). */
export const MASTERY_THRESHOLD = MASTERY_PASS_THRESHOLD;
export const SURE_WEIGHT = 1;
export const GUESS_WEIGHT = 0.65;
/** Credit for a first-try miss that is fixed in the end-of-lesson retry pass. */
export const RECOVERED_WEIGHT = 0.5;
/** An unrecovered first-try miss earns no mastery credit until a Rusty Check. */
export const REMEDIATED_WEIGHT = 0;

type ScoringAttempt = Pick<QuizAttempt, 'confidence' | 'firstTryCorrect'> &
  Partial<Pick<QuizAttempt, 'question' | 'pass' | 'recovered'>>;

/** Weight of one answer: Sure+correct 1.0, Guess+correct 0.65, first-try miss 0. */
export function attemptWeight(confidence: Confidence, firstTryCorrect: boolean): number {
  if (!firstTryCorrect) return REMEDIATED_WEIGHT;
  return confidence === 'sure' ? SURE_WEIGHT : GUESS_WEIGHT;
}

/**
 * Adaptive mastery score (0–100). Main-queue answers are scored on the first
 * try (Sure 1.0 / Guess 0.65). Retry-pass answers never replace a main answer;
 * they only lift a missed question to RECOVERED_WEIGHT (0.5) when recovered.
 */
export function masteryScoreFor(attempts: ScoringAttempt[]): number {
  const main = attempts.filter((attempt) => attempt.pass !== 'retry');
  if (main.length === 0) return 0;
  const recoveredIds = new Set(
    attempts
      .filter((attempt) => attempt.pass === 'retry' && attempt.firstTryCorrect)
      .map((attempt) => attempt.question?.id)
      .filter((id): id is string => typeof id === 'string'),
  );
  const total = main.reduce((sum, attempt) => {
    if (attempt.firstTryCorrect) return sum + attemptWeight(attempt.confidence, true);
    if (attempt.recovered) return sum + RECOVERED_WEIGHT;
    const id = attempt.question?.id;
    return sum + (id && recoveredIds.has(id) ? RECOVERED_WEIGHT : 0);
  }, 0);
  return Math.round((total / main.length) * 100);
}

/** True when a score unlocks the Mastery Pass (72%+). */
export function isMasteryPass(score: number): boolean {
  return score >= MASTERY_PASS_THRESHOLD;
}

export function masteryBefore(mastery: Record<string, MasteryRecord>, nodeId: string): number {
  return mastery[nodeId]?.bestScore ?? 0;
}

export function isMasteredScore(score: number): boolean {
  return score >= MASTERY_THRESHOLD;
}

/* ---------- Leitner-style spaced queue ---------- */

/** Days until the next review for boxes 1..5. */
export const LEITNER_INTERVALS = [1, 2, 4, 8, 16] as const;

export function leitnerIntervalDays(box: number): number {
  const index = Math.min(LEITNER_INTERVALS.length - 1, Math.max(0, Math.round(box) - 1));
  return LEITNER_INTERVALS[index]!;
}

export function errorItemId(nodeId: string, questionId: string): string {
  return `${nodeId}::${questionId}`;
}

/**
 * Record a first-attempt mistake: adds a new box-1 item due tomorrow, or
 * resets an existing item back to box 1 (lapse) when it is missed again.
 */
export function recordErrorItem(
  errorLog: ErrorLogItem[],
  input: { nodeId: string; lessonTitle: string; question: QuizQuestion; today: string },
): ErrorLogItem[] {
  const id = errorItemId(input.nodeId, input.question.id);
  const dueDate = addDaysISO(input.today, leitnerIntervalDays(1));
  const existing = errorLog.find((item) => item.id === id);
  if (existing) {
    return errorLog.map((item) =>
      item.id === id
        ? {
            ...item,
            box: 1,
            dueDate,
            resolved: false,
            lapses: item.lapses + 1,
            lastReviewedAt: input.today,
            question: input.question,
            concept: input.question.prompt.slice(0, 120),
          }
        : item,
    );
  }
  const next: ErrorLogItem = {
    id,
    nodeId: input.nodeId,
    lessonTitle: input.lessonTitle,
    concept: input.question.prompt.slice(0, 120),
    question: input.question,
    box: 1,
    dueDate,
    createdAt: input.today,
    resolved: false,
    lapses: 0,
  };
  return [...errorLog, next];
}

/**
 * Apply the result of a Rusty Check. Correct → promote one box (resolved after
 * clearing box 5); wrong → drop back to box 1 and schedule for tomorrow.
 */
export function applyRustyReview(
  errorLog: ErrorLogItem[],
  itemId: string,
  correct: boolean,
  today: string,
): { errorLog: ErrorLogItem[]; resolved: boolean; box: number } {
  const target = errorLog.find((item) => item.id === itemId);
  if (!target) return { errorLog, resolved: false, box: 0 };
  let resolved = false;
  let box = 1;
  if (correct) {
    if (target.box >= LEITNER_MAX_BOX) {
      resolved = true;
      box = target.box;
    } else {
      box = target.box + 1;
    }
  }
  const next: ErrorLogItem = {
    ...target,
    box,
    resolved: resolved || target.resolved,
    dueDate: addDaysISO(today, leitnerIntervalDays(box)),
    lastReviewedAt: today,
    lapses: correct ? target.lapses : target.lapses + 1,
  };
  return {
    errorLog: errorLog.map((item) => (item.id === itemId ? next : item)),
    resolved,
    box,
  };
}

/** Items that are due for a Rusty Check today (oldest due first, then lowest box). */
export function dueErrorItems(errorLog: ErrorLogItem[], today: string): ErrorLogItem[] {
  return errorLog
    .filter((item) => !item.resolved && item.dueDate <= today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.box - b.box || a.id.localeCompare(b.id));
}

export function nextRustyItem(errorLog: ErrorLogItem[], today: string): ErrorLogItem | null {
  return dueErrorItems(errorLog, today)[0] ?? null;
}

export function openErrorCount(errorLog: ErrorLogItem[]): number {
  return errorLog.filter((item) => !item.resolved).length;
}

export function resolvedErrorItems(errorLog: ErrorLogItem[]): ErrorLogItem[] {
  return errorLog.filter((item) => item.resolved);
}

/* ---------- XP ---------- */

export function xpForLesson(masteryScore: number, checkIn?: CheckInStatus): number {
  const score = Math.max(0, Math.min(100, masteryScore));
  if (checkIn === 'Skipped') return 0;
  if (checkIn === 'Too Hard') return 8 + Math.round(score / 25);
  if (checkIn === 'Partial') return 12 + Math.round(score / 20);
  return 20 + Math.round(score / 10);
}

export function xpForRustyChecks(correct: number): number {
  return Math.max(0, Math.round(correct)) * 5;
}

export interface MasterySummary {
  attempts: number;
  sure: number;
  guess: number;
  /** Main-queue checks missed on the first try (recovered or still open). */
  remediated: number;
  firstTryCorrect: number;
  /** Retry-pass answers that recovered a first-try miss. */
  recovered: number;
}

export function summarizeAttempts(attempts: QuizAttempt[]): MasterySummary {
  const summary: MasterySummary = { attempts: 0, sure: 0, guess: 0, remediated: 0, firstTryCorrect: 0, recovered: 0 };
  for (const attempt of attempts) {
    if (attempt.pass === 'retry') {
      if (attempt.firstTryCorrect) summary.recovered += 1;
      continue;
    }
    summary.attempts += 1;
    if (attempt.firstTryCorrect) {
      summary.firstTryCorrect += 1;
      if (attempt.confidence === 'sure') summary.sure += 1;
      else summary.guess += 1;
    } else {
      summary.remediated += 1;
    }
  }
  return summary;
}
