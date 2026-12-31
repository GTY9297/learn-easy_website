/* Drift.Path — adaptive session plan (pure, browser + server + tests).
 *
 * Turns a session minute budget into the structured blocks every lesson node
 * must cover:
 *   - Teach + worked example = 33% of the budget
 *   - Graded practice       = 67% of the budget
 * The practice block is split into a rusty-check warm-up, the main question
 * queue (Easy → Intermediate → Expert thirds) and a proof-of-work artifact.
 * Also owns the Mastery Pass threshold (72%) and the retry-pass cap.
 */

import type { QuestionTier } from '../types';

/** A session needs 72% (18/25 equivalent) to unlock the Mastery Pass. */
export const MASTERY_PASS_THRESHOLD = 72;

/** At most this many missed checks come back in the end-of-lesson retry pass. */
export const RETRY_PASS_CAP = 3;

/** Three tiers means at least three main-queue questions. */
export const MIN_QUESTIONS_FOR_TIERS = 3;

/** Practice-time scaling never exceeds this many checks in one session. */
export const MAX_QUESTIONS_SCALED = 10;

/** Every Nth level is a periodic mini-capstone checkpoint. */
export const CAPSTONE_EVERY = 5;

export const TIER_LABEL: Record<QuestionTier, string> = {
  easy: 'Easy',
  intermediate: 'Intermediate',
  expert: 'Expert',
};

export function isMiniCapstoneLevel(level: number, every: number = CAPSTONE_EVERY): boolean {
  const step = Math.max(1, Math.floor(every));
  return Number.isFinite(level) && level > 0 && Math.floor(level) % step === 0;
}

/** First third = Easy, middle third = Intermediate, final third = Expert. */
export function tierForQuestion(index: number, total: number): QuestionTier {
  const safeTotal = Math.max(1, Math.floor(total));
  const safeIndex = Math.max(0, Math.min(safeTotal - 1, Math.floor(index)));
  if (safeIndex < safeTotal / 3) return 'easy';
  if (safeIndex < (2 * safeTotal) / 3) return 'intermediate';
  return 'expert';
}

export function tierCounts(total: number): Record<QuestionTier, number> {
  const counts: Record<QuestionTier, number> = { easy: 0, intermediate: 0, expert: 0 };
  const safeTotal = Math.max(0, Math.floor(total));
  for (let index = 0; index < safeTotal; index += 1) counts[tierForQuestion(index, safeTotal)] += 1;
  return counts;
}

export interface TeachPracticeSplit {
  minutes: number;
  /** 33% of the session: focused teach + worked example. */
  teachMinutes: number;
  /** 67% of the session: graded practice (warm-up, checks, proof artifact). */
  practiceMinutes: number;
}

export function splitTeachPractice(minutesPerSession: number): TeachPracticeSplit {
  const numeric = Number.isFinite(minutesPerSession) ? minutesPerSession : 20;
  const minutes = Math.max(5, Math.round(numeric));
  const teachMinutes = Math.max(1, Math.round(minutes * 0.33));
  return { minutes, teachMinutes, practiceMinutes: Math.max(1, minutes - teachMinutes) };
}

/**
 * Scale the main question count to the graded-practice minutes.
 * One check per ~3 practice minutes, nudged by timeline urgency, a sparse
 * week (≤2 days) and lesson depth, clamped to [3, 10] so every tier exists
 * and a single session can never explode.
 */
export function questionsForPractice(
  practiceMinutes: number,
  depth: 'concise' | 'standard' | 'deep' = 'standard',
  urgencyAdj = 0,
  sparseWeek = false,
): number {
  const safe = Math.max(1, practiceMinutes);
  const depthAdj = depth === 'deep' ? 1 : depth === 'concise' ? -1 : 0;
  const raw = Math.round(safe / 3) + urgencyAdj + (sparseWeek ? 1 : 0) + depthAdj;
  return Math.min(MAX_QUESTIONS_SCALED, Math.max(MIN_QUESTIONS_FOR_TIERS, raw));
}

export interface SessionBudget {
  minutes: number;
  percentTeach: number;
  percentPractice: number;
  teachMinutes: number;
  practiceMinutes: number;
  /** Part of the practice block used for the rusty-check / warm-up. */
  warmUpMinutes: number;
  /** Part of the practice block reserved for the proof-of-work artifact. */
  proofMinutes: number;
  /** Minutes left for the main question queue. */
  questionMinutes: number;
  questionCount: number;
  tiers: Record<QuestionTier, number>;
}

/** Structured session budget: 33% teach, 67% practice (warm-up + checks + proof). */
export function buildSessionBudget(minutesPerSession: number, questionCount?: number): SessionBudget {
  const { minutes, teachMinutes, practiceMinutes } = splitTeachPractice(minutesPerSession);
  const count =
    questionCount === undefined
      ? questionsForPractice(practiceMinutes)
      : Math.min(MAX_QUESTIONS_SCALED, Math.max(MIN_QUESTIONS_FOR_TIERS, Math.round(questionCount)));
  const warmUpMinutes = Math.min(2, Math.max(1, Math.round(practiceMinutes * 0.12)));
  const proofMinutes = Math.max(1, Math.round(practiceMinutes * 0.1));
  const questionMinutes = Math.max(1, practiceMinutes - warmUpMinutes - proofMinutes);
  return {
    minutes,
    percentTeach: 33,
    percentPractice: 67,
    teachMinutes,
    practiceMinutes,
    warmUpMinutes,
    proofMinutes,
    questionMinutes,
    questionCount: count,
    tiers: tierCounts(count),
  };
}

/** Total budgeted hours for the Expected Ceiling summary. */
export function budgetedHours(questCount: number, minutesPerSession: number): number {
  const safeQuests = Math.max(0, Number(questCount) || 0);
  const safeMinutes = Math.max(0, Number(minutesPerSession) || 0);
  return Math.round(((safeQuests * safeMinutes) / 60) * 10) / 10;
}
