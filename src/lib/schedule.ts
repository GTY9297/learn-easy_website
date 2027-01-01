/* Drift.Path — Timetable & Calendar Scheduler engine (pure).
 *
 * Builds the deadline-aware session schedule, auto-reschedules missed sessions
 * WITHOUT deleting goals, shifts a fatigue deload onto upcoming sessions, and
 * exports RFC 5545 `.ics` calendars.
 */

import type { ScheduleState, StudySession, TimeOfDay } from '../types';
import { ACTIVE_DAY_LABELS } from '../types';
import { addDaysISO, daysBetween, monthKey, parseISO, todayISO, weekdayMondayIndex } from './date';
import { defaultWeeklySplit, implementationIntention, startTimeForTimeOfDay, timeOfDayOption } from './domain';

export const MAX_SCHEDULE_SESSIONS = 400;
/** Upper bound for a single session (matches the storage schema validator). */
export const MAX_SESSION_CAP = 600;
export const DEFAULT_CATCHUP_FOCUS = 'Catch-up';

export interface BuildScheduleOptions {
  startDate: string;
  deadlineDate: string;
  minutesPerSession: number;
  activeDays: number[];
  weeklySplit?: Record<number, string>;
  timeOfDay: TimeOfDay;
  domain: Parameters<typeof defaultWeeklySplit>[0];
  keepSessions?: StudySession[];
}

/** Deterministic session list from startDate through deadlineDate on active weekdays. */
export function buildSchedule(options: BuildScheduleOptions): StudySession[] {
  const start = parseISO(options.startDate);
  const end = parseISO(options.deadlineDate);
  if (!start || !end || end.getTime() < start.getTime()) return [];
  const active = [...new Set(options.activeDays)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
  if (active.length === 0) return [];
  const split = options.weeklySplit ?? defaultWeeklySplit(options.domain, active);
  const startTime = startTimeForTimeOfDay(options.timeOfDay);
  const sessions: StudySession[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let guard = 0; guard < 366 * 12 && sessions.length < MAX_SCHEDULE_SESSIONS; guard += 1) {
    if (cursor.getTime() > end.getTime()) break;
    const date = todayISO(cursor);
    const weekday = weekdayMondayIndex(date);
    if (active.includes(weekday)) {
      sessions.push({
        id: `session-${date}`,
        date,
        weekday,
        startTime,
        minutes: options.minutesPerSession,
        focus: split[weekday] ?? 'Practice',
        status: 'scheduled',
        intensity: 'normal',
      });
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return sessions;
}

/** Re-label future scheduled sessions after the weekly split builder changes. */
export function applyWeeklySplit(schedule: ScheduleState, weeklySplit: Record<number, string>, today: string): ScheduleState {
  return {
    ...schedule,
    weeklySplit,
    sessions: schedule.sessions.map((session) => {
      if (session.date < today || session.status !== 'scheduled') return session;
      if (session.focus === DEFAULT_CATCHUP_FOCUS) return session;
      const label = weeklySplit[session.weekday];
      return label ? { ...session, focus: label } : session;
    }),
  };
}

export function createScheduleState(options: BuildScheduleOptions): ScheduleState {
  const weeklySplit = options.weeklySplit ?? defaultWeeklySplit(options.domain, options.activeDays);
  return {
    startDate: options.startDate,
    endDate: options.deadlineDate,
    weeklySplit,
    sessions: buildSchedule({ ...options, weeklySplit }),
    deloadCount: 0,
    rescheduledMinutes: 0,
    rescheduledSessions: 0,
  };
}

/* ---------- Missed-session auto-rescheduler ---------- */

export interface RescheduleResult {
  changed: boolean;
  schedule: ScheduleState;
  missedCount: number;
  redistributedMinutes: number;
  touchedUpcoming: number;
}

/**
 * Mark past scheduled sessions as missed and redistribute ALL of their minutes
 * across upcoming scheduled sessions (or one catch-up session when none are
 * left). Goals, future sessions and deload flags are never deleted.
 */
export function rescheduleMissedSessions(schedule: ScheduleState, today: string): RescheduleResult {
  const missed = schedule.sessions.filter((session) => session.date < today && session.status === 'scheduled');
  if (missed.length === 0) {
    return { changed: false, schedule, missedCount: 0, redistributedMinutes: 0, touchedUpcoming: 0 };
  }
  const missedIds = new Set(missed.map((session) => session.id));
  const missedMinutes = missed.reduce((sum, session) => sum + session.minutes, 0);

  const sessions = schedule.sessions.map((session) =>
    missedIds.has(session.id) ? { ...session, status: 'missed' as const } : session,
  );

  const upcomingIndices = sessions
    .map((session, index) => ({ session, index }))
    .filter(({ session }) => session.date >= today && session.status === 'scheduled')
    .map(({ index }) => index);

  let touchedUpcoming = 0;
  let redistributedMinutes = 0;

  let remaining = missedMinutes;
  if (upcomingIndices.length > 0 && remaining > 0) {
    // Spread the missed minutes as evenly as possible, never pushing a single
    // session past MAX_SESSION_CAP (the storage schema rejects minutes > 600).
    const share = Math.floor(remaining / upcomingIndices.length);
    const remainder = remaining - share * upcomingIndices.length;
    upcomingIndices.forEach((sessionIndex, order) => {
      if (remaining <= 0) return;
      const current = sessions[sessionIndex]!;
      const wanted = share + (order < remainder ? 1 : 0);
      const extra = Math.min(wanted, Math.max(0, MAX_SESSION_CAP - current.minutes), remaining);
      if (extra <= 0) return;
      sessions[sessionIndex] = { ...current, minutes: current.minutes + extra };
      redistributedMinutes += extra;
      remaining -= extra;
      touchedUpcoming += 1;
    });
  }
  if (remaining > 0) {
    // Overflow (no upcoming sessions, or they all hit the cap): add catch-up
    // session(s) on the deadline (or today if the deadline already passed) so
    // nothing is lost and no goal is deleted.
    const end = parseISO(schedule.endDate);
    const todayDate = parseISO(today);
    const catchupDate =
      end && todayDate && end.getTime() >= todayDate.getTime() ? schedule.endDate : today;
    let carry = remaining;
    let suffix = 1;
    while (carry > 0) {
      const chunk = Math.min(MAX_SESSION_CAP, carry);
      let id = suffix === 1 ? `catchup-${catchupDate}` : `catchup-${catchupDate}-${suffix}`;
      let guard = suffix;
      while (sessions.some((session) => session.id === id)) {
        guard += 1;
        id = `catchup-${catchupDate}-${guard}`;
      }
      suffix = guard + 1;
      sessions.push({
        id,
        date: catchupDate,
        weekday: weekdayMondayIndex(catchupDate),
        startTime: missed[missed.length - 1]!.startTime,
        minutes: chunk,
        focus: DEFAULT_CATCHUP_FOCUS,
        status: 'scheduled',
        intensity: 'normal',
      });
      carry -= chunk;
      redistributedMinutes += chunk;
      remaining -= chunk;
      touchedUpcoming += 1;
    }
    sessions.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  }

  return {
    changed: true,
    missedCount: missed.length,
    redistributedMinutes,
    touchedUpcoming,
    schedule: {
      ...schedule,
      sessions,
      rescheduledMinutes: schedule.rescheduledMinutes + missedMinutes,
      rescheduledSessions: schedule.rescheduledSessions + missed.length,
      lastRescheduledOn: today,
    },
  };
}

/* ---------- Fatigue / deload shifting on "Too Hard" ---------- */

export interface DeloadResult {
  changed: boolean;
  schedule: ScheduleState;
  shifted: number;
  before: StudySession[];
  after: StudySession[];
}

/**
 * Shift a deload onto the next `count` upcoming scheduled sessions: each one
 * keeps its slot, label and goal but drops to 75% of its minutes and is marked
 * `intensity: 'deload'`. Already-deloaded sessions are skipped.
 */
export function deloadUpcomingSessions(schedule: ScheduleState, today: string, count = 3): DeloadResult {
  const targets = schedule.sessions
    .map((session, index) => ({ session, index }))
    .filter(({ session }) => session.date >= today && session.status === 'scheduled' && session.intensity !== 'deload')
    .slice(0, count);
  if (targets.length === 0) {
    return { changed: false, schedule, shifted: 0, before: [], after: [] };
  }
  const before = targets.map(({ session }) => session);
  const after: StudySession[] = [];
  const sessions = [...schedule.sessions];
  for (const { session, index } of targets) {
    const deloaded: StudySession = {
      ...session,
      minutes: Math.max(5, Math.round(session.minutes * 0.75)),
      intensity: 'deload',
    };
    sessions[index] = deloaded;
    after.push(deloaded);
  }
  return {
    changed: true,
    shifted: targets.length,
    before,
    after,
    schedule: { ...schedule, sessions, deloadCount: schedule.deloadCount + 1 },
  };
}

/** Mark the next upcoming scheduled session as skipped (used by check-in Skipped). */
export function markNextSessionSkipped(schedule: ScheduleState, today: string): { schedule: ScheduleState; skipped: boolean } {
  const index = schedule.sessions.findIndex((session) => session.date >= today && session.status === 'scheduled');
  if (index < 0) return { schedule, skipped: false };
  const sessions = [...schedule.sessions];
  sessions[index] = { ...sessions[index]!, status: 'skipped' };
  return { schedule: { ...schedule, sessions }, skipped: true };
}

/* ---------- Calendar helpers ---------- */

export interface CalendarCell {
  date: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

/** Monday-first month grid (6 weeks of 7 cells) for a given year + month index. */
export function monthGrid(year: number, monthIndex: number, today: string): CalendarCell[][] {
  const first = new Date(year, monthIndex, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, monthIndex, 1 - offset);
  const weeks: CalendarCell[][] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let week = 0; week < 6; week += 1) {
    const cells: CalendarCell[] = [];
    for (let day = 0; day < 7; day += 1) {
      const date = todayISO(cursor);
      cells.push({
        date,
        day: cursor.getDate(),
        inMonth: cursor.getMonth() === monthIndex,
        isToday: date === today,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(cells);
  }
  return weeks;
}

export function sessionsByDate(sessions: StudySession[]): Record<string, StudySession[]> {
  const map: Record<string, StudySession[]> = {};
  for (const session of sessions) {
    (map[session.date] ??= []).push(session);
  }
  return map;
}

export function upcomingSessions(schedule: ScheduleState, today: string, limit = 3): StudySession[] {
  return schedule.sessions
    .filter((session) => session.date >= today && (session.status === 'scheduled' || session.status === 'partial'))
    .slice(0, limit);
}

export function todaySession(schedule: ScheduleState, today: string): StudySession | null {
  return schedule.sessions.find((session) => session.date === today) ?? null;
}

/** Month index list (YYYY-MM) spanning today through the deadline. */
export function monthsUntil(today: string, endDate: string): Array<{ year: number; month: number }> {
  const start = parseISO(today);
  const end = parseISO(endDate);
  if (!start || !end) return [];
  const result: Array<{ year: number; month: number }> = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(Math.max(end.getTime(), start.getTime()));
  for (let guard = 0; guard < 36; guard += 1) {
    result.push({ year: cursor.getFullYear(), month: cursor.getMonth() });
    if (cursor.getFullYear() === last.getFullYear() && cursor.getMonth() === last.getMonth()) break;
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return result;
}

/* ---------- RFC 5545 .ics export ---------- */

/** Escape TEXT values per RFC 5545 §3.3.11 (backslash, semicolon, comma, newline). */
export function escapeICSText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

function utf8Length(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}

/** Fold a content line so no physical line exceeds 75 octets (CRLF + space continuation). */
export function foldICSLine(line: string): string {
  if (utf8Length(line) <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const char of line) {
    const bytes = utf8Length(char);
    if (currentBytes + bytes > limit) {
      parts.push(current);
      current = char;
      currentBytes = bytes;
      limit = 74; // continuation lines start with a single space
    } else {
      current += char;
      currentBytes += bytes;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
}

function icsLocalDateTime(date: string, startTime: string, addMinutes = 0): string {
  const parsed = parseISO(date);
  const [h, m] = startTime.split(':').map(Number);
  if (!parsed || !Number.isFinite(h) || !Number.isFinite(m)) {
    return `${date.replace(/-/g, '')}T${startTime.replace(':', '')}00`;
  }
  const value = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), h, m + addMinutes);
  return `${todayISO(value).replace(/-/g, '')}T${String(value.getHours()).padStart(2, '0')}${String(
    value.getMinutes(),
  ).padStart(2, '0')}00`;
}

function icsUtcStamp(now: Date): string {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`;
}

export interface ICSOptions {
  learnerName: string;
  skill: string;
  intention: string;
  now?: Date;
}

/**
 * Build a complete RFC 5545 calendar (CRLF line endings, 75-octet folding,
 * floating local times, escaped text). Missed and skipped sessions are omitted;
 * completed, partial, scheduled and deload sessions are exported.
 */
export function buildICS(sessions: StudySession[], options: ICSOptions): string {
  const stamp = icsUtcStamp(options.now ?? new Date());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Learn Easy//Skill Mastery Platform//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeICSText(`${options.skill} sessions — ${options.learnerName}`)}`,
  ];

  sessions.forEach((session, index) => {
    if (session.status === 'missed' || session.status === 'skipped') return;
    const summary = `${options.skill} — ${session.focus}${session.intensity === 'deload' ? ' (Deload)' : ''}`;
    const description = [
      options.intention,
      `Session ${index + 1}: ${session.focus} · ${session.minutes} min${session.intensity === 'deload' ? ' · deload (75% load)' : ''}.`,
      `Recurring weekday: ${ACTIVE_DAY_LABELS[session.weekday]}.`,
    ].join('\n');
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${session.id}@learn-easy.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${icsLocalDateTime(session.date, session.startTime)}`);
    lines.push(`DTEND:${icsLocalDateTime(session.date, session.startTime, session.minutes)}`);
    lines.push(`SUMMARY:${escapeICSText(summary)}`);
    lines.push(`DESCRIPTION:${escapeICSText(description)}`);
    lines.push(`CATEGORIES:${escapeICSText(`Learn Easy,${options.skill}`)}`);
    lines.push('STATUS:CONFIRMED');
    lines.push(`X-DRIFTPATH-STATUS:${session.status.toUpperCase()}`);
    lines.push('END:VEVENT');
  });

  lines.push('END:VCALENDAR');
  return `${lines.map(foldICSLine).join('\r\n')}\r\n`;
}

/* ---------- Pocket card / shared summary ---------- */

export interface PocketCardModel {
  title: string;
  learnerName: string;
  skill: string;
  deadline: string;
  minutesPerSession: number;
  timeLabel: string;
  activeDayLabels: string[];
  intention: string;
  splitLines: string[];
  nextSessions: string[];
}

export function buildPocketCardModel(input: {
  learnerName: string;
  skill: string;
  timeOfDay: TimeOfDay;
  minutesPerSession: number;
  activeDays: number[];
  weeklySplit: Record<number, string>;
  deadlineLabel: string;
  schedule: ScheduleState;
  today: string;
}): PocketCardModel {
  const next = upcomingSessions(input.schedule, input.today, 3);
  const intention = implementationIntention(
    {
      skill: input.skill,
      timeOfDay: input.timeOfDay,
      minutesPerSession: input.minutesPerSession,
      activeDays: input.activeDays,
    },
    ACTIVE_DAY_LABELS,
  );
  return {
    title: 'Pocket Card',
    learnerName: input.learnerName,
    skill: input.skill,
    deadline: input.deadlineLabel,
    minutesPerSession: input.minutesPerSession,
    timeLabel: `${timeOfDayOption(input.timeOfDay).label} · ${timeOfDayOption(input.timeOfDay).clock}`,
    activeDayLabels: input.activeDays
      .map((day) => ACTIVE_DAY_LABELS[day] ?? '')
      .filter((label) => label.length > 0),
    intention,
    splitLines: input.activeDays
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
      .map(
        (day) => `${ACTIVE_DAY_LABELS[day]} — ${input.weeklySplit[day] ?? 'Practice'} · ${startTimeForTimeOfDay(input.timeOfDay)}`,
      ),
    nextSessions: next.map(
      (session) =>
        `${session.date} · ${session.focus} · ${session.minutes} min${session.intensity === 'deload' ? ' · Deload' : ''}`,
    ),
  };
}

/** Whole weeks remaining until the deadline, floored at 0. */
export function weeksUntil(today: string, endDate: string): number {
  return Math.max(0, Math.ceil(daysBetween(today, endDate) / 7));
}

/** Count of scheduled/partial sessions in the next 7 days. */
export function sessionsInNextWeek(schedule: ScheduleState, today: string): number {
  const end = addDaysISO(today, 6);
  return schedule.sessions.filter(
    (session) =>
      session.date >= today &&
      session.date <= end &&
      (session.status === 'scheduled' || session.status === 'partial'),
  ).length;
}

/** Calendar month label key helper (re-exported for the timetable UI). */
export function calendarMonthKey(year: number, monthIndex: number): string {
  return monthKey(year, monthIndex);
}
