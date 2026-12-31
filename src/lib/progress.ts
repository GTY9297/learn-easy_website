/* Drift.Path — progress primitives: minutes, XP, honest streak, mastered nodes. */

import type { Progress } from '../types';
import { daysBetween } from './date';

export function createInitialProgress(): Progress {
  return {
    masteredSubdivisionIds: [],
    xp: 0,
    streak: 0,
    activityLog: {},
  };
}

/**
 * Streak rule: next-day activity +1, same-day holds, any longer gap resets to 1.
 * A session only counts when it logs at least one focused minute.
 */
export function advanceStreak(progress: Progress, today: string): number {
  if (progress.lastActiveDate === today) return Math.max(1, progress.streak);
  if (!progress.lastActiveDate) return 1;
  const gap = daysBetween(progress.lastActiveDate, today);
  if (gap === 1) return Math.max(1, progress.streak) + 1;
  return 1;
}

export function markNodeMastered(progress: Progress, nodeId: string): Progress {
  if (progress.masteredSubdivisionIds.includes(nodeId)) return progress;
  return { ...progress, masteredSubdivisionIds: [...progress.masteredSubdivisionIds, nodeId] };
}

export interface FocusLogInput {
  today: string;
  minutes: number;
  xp: number;
  masteredNodeId?: string;
}

/** Log focused minutes, XP and the honest streak for a completed check-in. */
export function logFocusedSession(progress: Progress, input: FocusLogInput): Progress {
  const minutes = Math.max(0, Math.round(input.minutes));
  const xp = Math.max(0, Math.round(input.xp));
  let next: Progress = { ...progress, activityLog: { ...progress.activityLog } };
  if (minutes > 0) {
    next.activityLog[input.today] = (next.activityLog[input.today] ?? 0) + minutes;
    next.lastActiveDate = input.today;
    next.streak = advanceStreak(progress, input.today);
  }
  next.xp = progress.xp + xp;
  if (input.masteredNodeId) next = markNodeMastered(next, input.masteredNodeId);
  return next;
}

export function minutesOn(progress: Progress, date: string): number {
  return Math.max(0, Math.round(progress.activityLog[date] ?? 0));
}

export function totalMinutes(progress: Progress): number {
  return Object.values(progress.activityLog).reduce((sum, value) => sum + Math.max(0, value), 0);
}

export function todayProgressPercent(doneMinutes: number, goalMinutes: number): number {
  if (goalMinutes <= 0) return 0;
  return Math.min(100, Math.round((doneMinutes / goalMinutes) * 100));
}
