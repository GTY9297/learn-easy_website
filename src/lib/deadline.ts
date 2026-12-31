/* Drift.Path — deadline helpers.
 *
 * One deadline object drives onboarding, settings, the AI prompts, the
 * deterministic fallback trees and the cache keys. Presets resolve to a real
 * target date at creation time; custom deadlines can be entered either as a
 * number of months (1–36) or as an explicit future target date.
 */

import { DEADLINE_CHOICES, type Deadline, type DeadlineChoice } from '../types';
import { isValidISODate, parseISO, todayISO } from './date';

export const MIN_CUSTOM_MONTHS = 1;
export const MAX_CUSTOM_MONTHS = 36;

export function addMonthsISO(fromISO: string, months: number): string {
  const base = parseISO(fromISO);
  if (!base) return fromISO;
  const day = base.getDate();
  const target = new Date(base.getFullYear(), base.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return todayISO(target);
}

export function isDeadlineChoice(value: unknown): value is DeadlineChoice {
  return typeof value === 'string' && (DEADLINE_CHOICES as readonly string[]).includes(value);
}

export function presetMonths(choice: Exclude<DeadlineChoice, 'custom'>): number {
  if (choice === '1 month') return 1;
  if (choice === '6 months') return 6;
  return 12;
}

export interface DeadlineSeed {
  choice: DeadlineChoice;
  customMonths?: number;
  targetDate?: string;
}

/**
 * Build a validated deadline. For presets the target date is always computed
 * from `now`; for custom deadlines either a month count or a target date wins.
 */
export function createDeadline(seed: DeadlineSeed, now: Date = new Date()): Deadline {
  const today = todayISO(now);
  if (seed.choice === 'custom') {
    if (
      typeof seed.customMonths === 'number' &&
      Number.isInteger(seed.customMonths) &&
      seed.customMonths >= MIN_CUSTOM_MONTHS &&
      seed.customMonths <= MAX_CUSTOM_MONTHS
    ) {
      return {
        choice: 'custom',
        customMonths: seed.customMonths,
        targetDate: addMonthsISO(today, seed.customMonths),
      };
    }
    if (seed.targetDate && isValidISODate(seed.targetDate)) {
      return { choice: 'custom', targetDate: seed.targetDate };
    }
  }
  const choice = seed.choice === 'custom' ? '1 month' : seed.choice;
  return { choice, targetDate: addMonthsISO(today, presetMonths(choice)) };
}

/** Validate a stored deadline. Returns null for tampered shapes. */
export function sanitizeDeadline(value: unknown): Deadline | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isDeadlineChoice(record.choice)) return null;
  if (typeof record.targetDate !== 'string' || !isValidISODate(record.targetDate)) return null;

  if (record.choice === 'custom') {
    if (record.customMonths !== undefined) {
      if (
        typeof record.customMonths !== 'number' ||
        !Number.isInteger(record.customMonths) ||
        record.customMonths < MIN_CUSTOM_MONTHS ||
        record.customMonths > MAX_CUSTOM_MONTHS
      ) {
        return null;
      }
      return { choice: 'custom', customMonths: record.customMonths, targetDate: record.targetDate };
    }
    return { choice: 'custom', targetDate: record.targetDate };
  }

  if (record.customMonths !== undefined) return null;
  return { choice: record.choice, targetDate: record.targetDate };
}

export function formatDeadlineDate(iso: string): string {
  const date = parseISO(iso);
  if (!date) return iso;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Short human label for a deadline, e.g. "6 months" or "Custom · 3 months". */
export function deadlineShort(deadline: Deadline): string {
  if (deadline.choice !== 'custom') return deadline.choice;
  if (deadline.customMonths) {
    return `Custom · ${deadline.customMonths} month${deadline.customMonths === 1 ? '' : 's'}`;
  }
  return 'Custom date';
}

/** Full summary shown in the UI, e.g. "6 months · by Jun 29, 2027". */
export function deadlineSummary(deadline: Deadline): string {
  return `${deadlineShort(deadline)} · by ${formatDeadlineDate(deadline.targetDate)}`;
}

/** Text passed to the tree and question prompts. */
export function deadlineInput(deadline: Deadline): string {
  return `${deadlineSummary(deadline)} (target date ${deadline.targetDate})`;
}

/** Stable cache-key fragment for a deadline. */
export function deadlineCacheKey(deadline: Deadline): string {
  if (deadline.choice !== 'custom') return deadline.choice;
  if (deadline.customMonths) return `custom-months:${deadline.customMonths}`;
  return `custom-date:${deadline.targetDate}`;
}

export function daysUntilDeadline(deadline: Deadline, now: Date = new Date()): number {
  const today = parseISO(todayISO(now));
  const target = parseISO(deadline.targetDate);
  if (!today || !target) return 0;
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/** Default deadline used for legacy saved profiles that predate deadlines. */
export function defaultDeadline(now: Date = new Date()): Deadline {
  return createDeadline({ choice: '1 month' }, now);
}
