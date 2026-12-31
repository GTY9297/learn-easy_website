/* Drift.Path — Pre-Flight Feasibility Gate (pure).
 *
 * Compares the time the learner actually has before their deadline (sessions on
 * their chosen Mon–Sun days × minutes per session) with the practice demand of
 * the scope they picked. Impossible plans are refused; the gate always offers
 * three concrete fixes: extend deadline, raise minutes, trim scope.
 */

import type { Level, ScopeMode } from '../types';
import { formatLongDate, parseISO, todayISO } from './date';

export const MIN_SESSION_MINUTES = 5;
export const MAX_SESSION_MINUTES = 120;

/** Focused practice minutes a full-scope curriculum demands, by starting level. */
export const SCOPE_DEMAND_MINUTES: Record<Level, number> = {
  'New to it': 360,
  'Know the basics': 720,
  Comfortable: 1200,
  Advanced: 1800,
};

/** Core-essentials scope keeps the highest-yield 55% of the demand. */
export const CORE_SCOPE_RATIO = 0.55;

/** Below this share of demand the plan is refused outright. */
export const TIGHT_THRESHOLD = 0.75;

export type FeasibilityStatus = 'feasible' | 'tight' | 'impossible';
export type FeasibilityFixId = 'extend-deadline' | 'raise-minutes' | 'trim-scope';

export interface FeasibilityPatch {
  targetDate?: string;
  minutesPerSession?: number;
  scope?: ScopeMode;
}

export interface FeasibilityFix {
  id: FeasibilityFixId;
  label: string;
  detail: string;
  patch: FeasibilityPatch;
}

export interface FeasibilityInput {
  targetDate: string;
  minutesPerSession: number;
  activeDays: number[];
  level: Level;
  scope: ScopeMode;
  now?: Date;
}

export interface FeasibilityResult {
  status: FeasibilityStatus;
  demandMinutes: number;
  availableMinutes: number;
  availableSessions: number;
  remainingDays: number;
  activeDaysPerWeek: number;
  ratio: number;
  deadlinePassed: boolean;
  /** Sessions required to cover the demand at the current session length. */
  neededSessions: number;
  /** Earliest calendar date at which the demand is met at the current pace. */
  earliestFitDate: string | null;
  /** Calendar days of buffer between the earliest fit and the deadline (0 when none). */
  spareDays: number;
  /** Calendar days the deadline falls short of the earliest fit (0 when it fits). */
  deficitDays: number;
  fixes: FeasibilityFix[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function cleanActiveDays(days: number[]): number[] {
  const unique = new Set<number>();
  for (const day of days) {
    if (Number.isInteger(day) && day >= 0 && day <= 6) unique.add(day);
  }
  return [...unique].sort((a, b) => a - b);
}

/** Count active-day sessions between today (inclusive) and the target date (inclusive). */
export function countSessionsBetween(today: string, targetDate: string, activeDays: number[]): number {
  const start = parseISO(today);
  const end = parseISO(targetDate);
  if (!start || !end || end.getTime() < start.getTime()) return 0;
  const active = new Set(cleanActiveDays(activeDays));
  if (active.size === 0) return 0;
  let count = 0;
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let guard = 0; guard < 366 * 10; guard += 1) {
    if (cursor.getTime() > end.getTime()) break;
    if (active.has((cursor.getDay() + 6) % 7)) count += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return count;
}

export function demandForScope(level: Level, scope: ScopeMode): number {
  const base = SCOPE_DEMAND_MINUTES[level] ?? SCOPE_DEMAND_MINUTES['Know the basics'];
  return Math.round(base * (scope === 'core' ? CORE_SCOPE_RATIO : 1));
}

/** Earliest date on/after `targetDate` that fits `demandMinutes` at the current pace. */
export function earliestFeasibleDate(
  today: string,
  targetDate: string,
  activeDays: number[],
  minutesPerSession: number,
  demandMinutes: number,
): string | null {
  const active = cleanActiveDays(activeDays);
  if (active.length === 0 || minutesPerSession <= 0) return null;
  const neededSessions = Math.ceil(demandMinutes / minutesPerSession);
  const start = parseISO(today);
  const target = parseISO(targetDate);
  if (!start || !target) return null;

  // Start counting sessions already available up to the target date.
  let sessions = countSessionsBetween(today, targetDate, active);
  if (sessions >= neededSessions) return targetDate;

  const cursor = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  if (cursor.getTime() < start.getTime()) {
    cursor.setTime(start.getTime());
  }
  // Advance day by day, adding sessions on active days, until the demand fits.
  for (let guard = 0; guard < 366 * 12; guard += 1) {
    cursor.setDate(cursor.getDate() + 1);
    if (active.includes((cursor.getDay() + 6) % 7)) sessions += 1;
    if (sessions >= neededSessions) return todayISO(cursor);
  }
  return null;
}

export function assessFeasibility(input: FeasibilityInput): FeasibilityResult {
  const now = input.now ?? new Date();
  const today = todayISO(now);
  const activeDays = cleanActiveDays(input.activeDays);
  const minutesPerSession = clamp(Math.round(input.minutesPerSession), MIN_SESSION_MINUTES, MAX_SESSION_MINUTES);
  const demandMinutes = demandForScope(input.level, input.scope);
  const availableSessions = countSessionsBetween(today, input.targetDate, activeDays);
  const availableMinutes = availableSessions * minutesPerSession;
  const remainingDays = countDays(today, input.targetDate);
  const ratio = demandMinutes > 0 ? availableMinutes / demandMinutes : 0;
  const deadlinePassed = availableSessions === 0 || remainingDays <= 0;

  // Spare vs. deficit days: compare the deadline with the earliest date the
  // same pace can cover the demand, counting from today.
  const neededSessions = minutesPerSession > 0 ? Math.ceil(demandMinutes / minutesPerSession) : 0;
  const earliestFitDate = earliestFeasibleDate(today, today, activeDays, minutesPerSession, demandMinutes);
  let spareDays = 0;
  let deficitDays = 0;
  if (earliestFitDate) {
    const slack = countDays(today, input.targetDate) - countDays(today, earliestFitDate);
    if (slack >= 0) spareDays = slack;
    else deficitDays = -slack;
  }

  const status: FeasibilityStatus =
    availableMinutes >= demandMinutes ? 'feasible' : ratio >= TIGHT_THRESHOLD ? 'tight' : 'impossible';

  const fixes: FeasibilityFix[] = [];

  // 1) Extend the deadline to the earliest date that fits the demand.
  const extended = earliestFeasibleDate(today, input.targetDate, activeDays, minutesPerSession, demandMinutes);
  if (extended && extended !== input.targetDate) {
    fixes.push({
      id: 'extend-deadline',
      label: `Extend deadline to ${formatLongDate(extended)}`,
      detail: `${availableSessions} → ${countSessionsBetween(today, extended, activeDays)} sessions at ${minutesPerSession} min each.`,
      patch: { targetDate: extended },
    });
  }

  // 2) Raise minutes per session so the existing sessions fit the demand.
  if (availableSessions > 0) {
    const needed = Math.ceil(demandMinutes / availableSessions);
    const raised = clamp(needed, MIN_SESSION_MINUTES, MAX_SESSION_MINUTES);
    if (raised > minutesPerSession) {
      const covers = raised * availableSessions >= demandMinutes;
      fixes.push({
        id: 'raise-minutes',
        label: `Raise to ${raised} min per session`,
        detail: covers
          ? `${availableSessions} sessions × ${raised} min = ${raised * availableSessions} min, enough for the ${demandMinutes} min scope.`
          : `${availableSessions} sessions × ${raised} min still falls short — 120 min is the per-session cap, so pair this with a longer deadline or a trimmed scope.`,
        patch: { minutesPerSession: raised },
      });
    }
  }

  // 3) Trim scope to core essentials.
  if (input.scope === 'full') {
    const coreDemand = demandForScope(input.level, 'core');
    fixes.push({
      id: 'trim-scope',
      label: 'Trim scope to core essentials',
      detail: `Keep the highest-yield 55% of the curriculum (${coreDemand} min instead of ${demandMinutes} min).`,
      patch: { scope: 'core' },
    });
  }

  return {
    status,
    demandMinutes,
    availableMinutes,
    availableSessions,
    remainingDays,
    activeDaysPerWeek: activeDays.length,
    ratio: Math.round(ratio * 100) / 100,
    deadlinePassed,
    neededSessions,
    earliestFitDate,
    spareDays,
    deficitDays,
    fixes,
  };
}

function countDays(today: string, targetDate: string): number {
  const a = parseISO(today);
  const b = parseISO(targetDate);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

export function feasibilityLabel(status: FeasibilityStatus): string {
  if (status === 'feasible') return 'Feasible';
  if (status === 'tight') return 'Tight — plan allowed with a warning';
  return 'Impossible — blocked until fixed';
}
