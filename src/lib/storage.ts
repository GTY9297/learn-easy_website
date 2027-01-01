/* Drift.Path — AppState v3 persistence + strict validation + download helpers. */

import {
  ACTIVE_DAY_LABELS,
  CHECK_INS,
  GOALS,
  LEITNER_MAX_BOX,
  LEVELS,
  SCOPE_MODES,
  SKILL_DOMAINS,
  TIME_OF_DAY,
  type AppState,
  type CheckInStatus,
  type DomainState,
  type ErrorLogItem,
  type GenerationError,
  type LearningTree,
  type MasteryRecord,
  type Profile,
  type Progress,
  type ScheduleState,
  type SessionLogEntry,
  type StudySession,
  type TreeMeta,
} from '../types';
import { sanitizeDeadline } from './deadline';
import { isValidISODate, todayISO } from './date';
import { cleanActiveDays, MAX_SESSION_MINUTES, MIN_SESSION_MINUTES } from './feasibility';
import { validateQuestionSet } from './schema';
import { sanitizeStoredTree } from './tree';

export const STORAGE_KEY = 'drift.path.state.v3';

export const MAX_LEARNER_NAME_LENGTH = 24;
export const MAX_CONSTRAINTS = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegative(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isStringArray(value: unknown, max = 10000): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(isString);
}

/* ---------- Profile ---------- */

export function isValidProfile(value: unknown): value is Profile {
  if (!isRecord(value)) return false;
  if (!isString(value.skill) || value.skill.trim().length < 2 || value.skill.length > 60) return false;
  if (!isString(value.level) || !(LEVELS as readonly string[]).includes(value.level)) return false;
  if (!isString(value.goal) || !(GOALS as readonly string[]).includes(value.goal)) return false;
  if (!sanitizeDeadline(value.deadline)) return false;
  if (
    !isFiniteNumber(value.minutesPerSession) ||
    !Number.isInteger(value.minutesPerSession) ||
    value.minutesPerSession < MIN_SESSION_MINUTES ||
    value.minutesPerSession > MAX_SESSION_MINUTES
  ) {
    return false;
  }
  if (!isString(value.timeOfDay) || !(TIME_OF_DAY as readonly string[]).includes(value.timeOfDay)) return false;
  if (!Array.isArray(value.activeDays)) return false;
  const days = cleanActiveDays(value.activeDays as number[]);
  if (days.length === 0 || days.length !== value.activeDays.length) return false;
  if (value.activeDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return false;
  if (value.activeDaysPerWeek !== days.length) return false;
  if (!isString(value.scope) || !(SCOPE_MODES as readonly string[]).includes(value.scope)) return false;
  return true;
}

/* ---------- Tree meta / progress ---------- */

function readGenerationError(value: unknown): GenerationError | null | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  if (!isString(value.code) || !value.code.trim() || value.code.length > 60) return null;
  if (!isString(value.reason) || !value.reason.trim() || value.reason.length > 300) return null;
  if (value.status !== undefined && (!isFiniteNumber(value.status) || value.status < 100 || value.status > 599)) {
    return null;
  }
  return {
    code: value.code,
    reason: value.reason,
    ...(value.status !== undefined ? { status: value.status } : {}),
  };
}

function readTreeMeta(value: unknown): TreeMeta | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return undefined;
  if (value.source !== 'ai' && value.source !== 'fallback') return undefined;
  if (typeof value.cached !== 'boolean') return undefined;
  const error = readGenerationError(value.error);
  if (error === null) return undefined;
  if (value.warning !== undefined && !isString(value.warning)) return undefined;
  return {
    source: value.source,
    cached: value.cached,
    ...(error ? { error } : {}),
    ...(typeof value.warning === 'string' ? { warning: value.warning } : {}),
  };
}

function isValidProgress(value: unknown): value is Progress {
  if (!isRecord(value)) return false;
  if (!isStringArray(value.masteredSubdivisionIds)) return false;
  if (!isNonNegative(value.xp) || !isNonNegative(value.streak)) return false;
  if (value.lastActiveDate !== undefined && !isString(value.lastActiveDate)) return false;
  if (!isRecord(value.activityLog)) return false;
  if (!Object.values(value.activityLog).every(isNonNegative)) return false;
  return true;
}

/* ---------- Schedule ---------- */

const SESSION_STATUSES = ['scheduled', 'completed', 'partial', 'missed', 'skipped'] as const;
const SESSION_INTENSITIES = ['normal', 'deload'] as const;

function isValidSession(value: unknown): value is StudySession {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    value.id.length > 0 &&
    value.id.length <= 80 &&
    isString(value.date) &&
    isValidISODate(value.date) &&
    isFiniteNumber(value.weekday) &&
    Number.isInteger(value.weekday) &&
    value.weekday >= 0 &&
    value.weekday <= 6 &&
    isString(value.startTime) &&
    /^\d{2}:\d{2}$/.test(value.startTime) &&
    isFiniteNumber(value.minutes) &&
    value.minutes >= 5 &&
    value.minutes <= 600 &&
    isString(value.focus) &&
    value.focus.length <= 60 &&
    isString(value.status) &&
    (SESSION_STATUSES as readonly string[]).includes(value.status) &&
    isString(value.intensity) &&
    (SESSION_INTENSITIES as readonly string[]).includes(value.intensity)
  );
}

function isValidSchedule(value: unknown): value is ScheduleState {
  if (!isRecord(value)) return false;
  if (!isString(value.startDate) || !isValidISODate(value.startDate)) return false;
  if (!isString(value.endDate) || !isValidISODate(value.endDate)) return false;
  if (!isRecord(value.weeklySplit)) return false;
  for (const [key, label] of Object.entries(value.weeklySplit)) {
    if (!/^[0-6]$/.test(key) || !isString(label) || label.length > 60) return false;
  }
  if (!Array.isArray(value.sessions) || value.sessions.length > 600 || !value.sessions.every(isValidSession)) {
    return false;
  }
  if (!isNonNegative(value.deloadCount) || !isNonNegative(value.rescheduledMinutes) || !isNonNegative(value.rescheduledSessions)) {
    return false;
  }
  if (value.lastRescheduledOn !== undefined && (!isString(value.lastRescheduledOn) || !isValidISODate(value.lastRescheduledOn))) {
    return false;
  }
  return true;
}

/* ---------- Mastery / error log / logs / domains ---------- */

function isValidMasteryMap(value: unknown): value is Record<string, MasteryRecord> {
  if (!isRecord(value)) return false;
  for (const record of Object.values(value)) {
    if (!isRecord(record)) return false;
    if (!isString(record.nodeId) || !isFiniteNumber(record.score) || !isFiniteNumber(record.bestScore)) return false;
    if (record.score < 0 || record.score > 100 || record.bestScore < 0 || record.bestScore > 100) return false;
    if (!isFiniteNumber(record.attempts) || record.attempts < 0 || !isString(record.lastDate)) return false;
    if (record.firstTryCorrect !== undefined && !isNonNegative(record.firstTryCorrect)) return false;
    if (record.recoveredCorrect !== undefined && !isNonNegative(record.recoveredCorrect)) return false;
  }
  return true;
}

function isValidErrorItem(value: unknown): value is ErrorLogItem {
  if (!isRecord(value)) return false;
  if (!isString(value.id) || !isString(value.nodeId) || !isString(value.lessonTitle) || !isString(value.concept)) return false;
  if (!isString(value.dueDate) || !isValidISODate(value.dueDate) || !isString(value.createdAt)) return false;
  if (!isFiniteNumber(value.box) || !Number.isInteger(value.box) || value.box < 1 || value.box > LEITNER_MAX_BOX) return false;
  if (typeof value.resolved !== 'boolean') return false;
  if (!isNonNegative(value.lapses)) return false;
  if (value.lastReviewedAt !== undefined && !isString(value.lastReviewedAt)) return false;
  if (!isRecord(value.question)) return false;
  const question = validateQuestionSet({ questions: [value.question] });
  return question !== null;
}

function isValidSessionLog(value: unknown): value is SessionLogEntry {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.date) &&
    isString(value.nodeId) &&
    isString(value.nodeTitle) &&
    isString(value.domain) &&
    (SKILL_DOMAINS as readonly string[]).includes(value.domain) &&
    (value.mode === 'lesson' || value.mode === 'rusty' || value.mode === 'review') &&
    isFiniteNumber(value.masteryBefore) &&
    isFiniteNumber(value.masteryAfter) &&
    isNonNegative(value.minutes) &&
    isNonNegative(value.xp) &&
    typeof value.mastered === 'boolean' &&
    (value.checkIn === undefined || (isString(value.checkIn) && (CHECK_INS as readonly string[]).includes(value.checkIn))) &&
    isNonNegative(value.rustyChecks) &&
    isStringArray(value.mistakesFixed, 50) &&
    (value.firstTryCorrect === undefined || isNonNegative(value.firstTryCorrect)) &&
    (value.recoveredCorrect === undefined || isNonNegative(value.recoveredCorrect)) &&
    (value.masteryPass === undefined || typeof value.masteryPass === 'boolean')
  );
}

function isValidDomains(value: unknown): value is DomainState {
  if (!isRecord(value)) return false;
  const gym = value.gym;
  const guitar = value.guitar;
  if (!isRecord(gym) || !isRecord(guitar)) return false;
  return (
    isNonNegative(gym.loadStart) &&
    isNonNegative(gym.loadTarget) &&
    isNonNegative(gym.deloads) &&
    isNonNegative(guitar.bpmStart) &&
    isNonNegative(guitar.bpmTarget) &&
    isNonNegative(guitar.cleanPasses)
  );
}

/* ---------- validateAppState ---------- */

export function validateAppState(value: unknown): AppState | null {
  if (!isRecord(value)) return null;
  if (value.version !== 3) return null;
  if (!isValidProfile(value.profile)) return null;
  if (!isValidProgress(value.progress)) return null;
  if (!isValidSchedule(value.schedule)) return null;
  if (!isValidMasteryMap(value.mastery)) return null;
  if (!Array.isArray(value.errorLog) || value.errorLog.length > 500 || !value.errorLog.every(isValidErrorItem)) return null;
  if (!Array.isArray(value.sessionLogs) || value.sessionLogs.length > 5000 || !value.sessionLogs.every(isValidSessionLog)) return null;
  if (!isValidDomains(value.domains)) return null;

  const learnerName = typeof value.learnerName === 'string' ? value.learnerName.trim() : null;
  if (learnerName === null || learnerName.length > MAX_LEARNER_NAME_LENGTH) return null;
  if (!isStringArray(value.constraints, MAX_CONSTRAINTS)) return null;
  if (value.constraints.some((c) => c.length > 40)) return null;

  let tree: LearningTree | null = null;
  if (value.tree !== undefined && value.tree !== null) {
    const sanitized = sanitizeStoredTree(value.tree);
    if (!sanitized) return null;
    tree = sanitized;
  }
  const treeMeta = readTreeMeta(value.treeMeta);
  if (treeMeta === undefined) return null;

  const rawDeadline = sanitizeDeadline((value.profile as Profile).deadline);
  if (!rawDeadline) return null;

  return {
    version: 3,
    profile: { ...(value.profile as Profile), deadline: rawDeadline },
    learnerName,
    constraints: [...value.constraints],
    tree,
    treeMeta,
    progress: value.progress,
    schedule: value.schedule,
    mastery: value.mastery,
    errorLog: value.errorLog,
    sessionLogs: value.sessionLogs,
    domains: value.domains,
  };
}

function storageAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadAppState(): AppState | null {
  if (!storageAvailable()) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const state = validateAppState(JSON.parse(raw) as unknown);
    if (!state) window.localStorage.removeItem(STORAGE_KEY);
    return state;
  } catch {
    // Corrupted JSON is unrecoverable: drop the stale key so it cannot keep failing.
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage itself is unavailable; nothing more to clean up.
    }
    return null;
  }
}

export function saveAppState(state: AppState): boolean {
  if (!storageAvailable()) return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function clearAppState(): void {
  if (!storageAvailable()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // best-effort
  }
}

/* ---------- Initial state ---------- */

export function createInitialDomainState(): DomainState {
  return {
    gym: { loadStart: 20, loadTarget: 40, deloads: 0 },
    guitar: { bpmStart: 60, bpmTarget: 100, cleanPasses: 0 },
  };
}

/* ---------- Exports & downloads ---------- */

export function buildProgressExport(state: AppState, today: string = todayISO()): Record<string, unknown> {
  return {
    app: 'Learn Easy',
    version: 3,
    exportedAt: new Date().toISOString(),
    profile: state.profile,
    learnerName: state.learnerName,
    totalLevels: state.tree ? state.tree.branches.reduce((sum, b) => sum + b.nodes.length, 0) : 0,
    masteredLevels: state.progress.masteredSubdivisionIds.length,
    xp: state.progress.xp,
    streak: state.progress.streak,
    minutesByDay: state.progress.activityLog,
    sessionsCompleted: state.schedule.sessions.filter((s) => s.status === 'completed' || s.status === 'partial').length,
    openRustyChecks: state.errorLog.filter((item) => !item.resolved).length,
    mastery: state.mastery,
    errorLog: state.errorLog,
    sessionLogs: state.sessionLogs,
    asOf: today,
  };
}

export function activeDayLabels(days: number[]): string[] {
  const labels: string[] = [];
  for (const day of days) {
    const label = ACTIVE_DAY_LABELS[day];
    if (label) labels.push(label);
  }
  return labels;
}

export function isCheckInStatus(value: unknown): value is CheckInStatus {
  return typeof value === 'string' && (CHECK_INS as readonly string[]).includes(value);
}

function triggerDownload(filename: string, blob: Blob): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function downloadJson(filename: string, data: unknown): void {
  triggerDownload(filename, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
}

export function downloadText(filename: string, text: string, mime: string): void {
  triggerDownload(filename, new Blob([text], { type: mime }));
}

/** Download an RFC 5545 calendar as `text/calendar`. */
export function downloadICS(filename: string, ics: string): void {
  triggerDownload(filename, new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
}

export function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  }
  return Promise.resolve(false);
}

export function safeFilename(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'learn-easy';
}
