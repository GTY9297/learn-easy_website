import { describe, expect, it } from 'vitest';
import type { ScheduleState, StudySession } from '../../types';
import {
  DEFAULT_CATCHUP_FOCUS,
  MAX_SCHEDULE_SESSIONS,
  MAX_SESSION_CAP,
  applyWeeklySplit,
  buildICS,
  buildPocketCardModel,
  buildSchedule,
  calendarMonthKey,
  createScheduleState,
  deloadUpcomingSessions,
  escapeICSText,
  foldICSLine,
  markNextSessionSkipped,
  monthGrid,
  monthsUntil,
  rescheduleMissedSessions,
  sessionsByDate,
  sessionsInNextWeek,
  todaySession,
  upcomingSessions,
  weeksUntil,
} from '../schedule';
import { TODAY } from './fixtures';

function baseOptions(overrides: Partial<Parameters<typeof createScheduleState>[0]> = {}) {
  return {
    startDate: '2026-01-05',
    deadlineDate: '2026-01-09',
    minutesPerSession: 20,
    activeDays: [0, 1, 2, 3, 4],
    timeOfDay: 'evening' as const,
    domain: 'cognitive' as const,
    ...overrides,
  };
}

function plainSchedule(overrides: Partial<ScheduleState> = {}): ScheduleState {
  return { ...createScheduleState(baseOptions()), ...overrides };
}

/* ====================================================================== */
/* Building & the calendar view                                           */
/* ====================================================================== */

describe('buildSchedule', () => {
  it('places sessions only on selected weekdays from start through the deadline', () => {
    const sessions = buildSchedule({
      startDate: '2026-01-05',
      deadlineDate: '2026-01-18',
      minutesPerSession: 30,
      activeDays: [0, 2, 4],
      timeOfDay: 'evening',
      domain: 'cognitive',
    });
    expect(sessions.map((session) => session.date)).toEqual([
      '2026-01-05',
      '2026-01-07',
      '2026-01-09',
      '2026-01-12',
      '2026-01-14',
      '2026-01-16',
    ]);
    expect(sessions.map((session) => session.weekday)).toEqual([0, 2, 4, 0, 2, 4]);
    expect(sessions.map((session) => session.focus)).toEqual([
      'Learn',
      'Practice',
      'Recall',
      'Learn',
      'Practice',
      'Recall',
    ]);
    expect(sessions[0]).toEqual({
      id: 'session-2026-01-05',
      date: '2026-01-05',
      weekday: 0,
      startTime: '19:00',
      minutes: 30,
      focus: 'Learn',
      status: 'scheduled',
      intensity: 'normal',
    });
  });

  it('returns an empty list for inverted ranges, no valid active days or invalid dates', () => {
    const base = {
      startDate: '2026-01-09',
      deadlineDate: '2026-01-05',
      minutesPerSession: 20,
      activeDays: [0, 1, 2],
      timeOfDay: 'morning' as const,
      domain: 'cognitive' as const,
    };
    expect(buildSchedule(base)).toEqual([]);
    expect(buildSchedule({ ...base, startDate: '2026-01-05', deadlineDate: '2026-01-09', activeDays: [] })).toEqual([]);
    expect(buildSchedule({ ...base, startDate: '2026-01-05', deadlineDate: '2026-01-09', activeDays: [7, -2] })).toEqual([]);
    expect(buildSchedule({ ...base, startDate: 'bad', deadlineDate: '2026-01-09' })).toEqual([]);
  });

  it('de-duplicates and sorts active days and applies explicit weekly split labels', () => {
    const sessions = buildSchedule({
      startDate: '2026-01-05',
      deadlineDate: '2026-01-11',
      minutesPerSession: 15,
      activeDays: [4, 0, 0, 2],
      weeklySplit: { 0: 'Deep work', 2: 'Recall drills' },
      timeOfDay: 'morning',
      domain: 'cognitive',
    });
    expect(sessions.map((session) => [session.date, session.startTime, session.focus])).toEqual([
      ['2026-01-05', '07:30', 'Deep work'],
      ['2026-01-07', '07:30', 'Recall drills'],
      ['2026-01-09', '07:30', 'Practice'],
    ]);
  });

  it('caps the total number of generated sessions', () => {
    const sessions = buildSchedule({
      startDate: '2020-01-01',
      deadlineDate: '2040-01-01',
      minutesPerSession: 10,
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      timeOfDay: 'anytime',
      domain: 'cognitive',
    });
    expect(sessions).toHaveLength(MAX_SCHEDULE_SESSIONS);
    expect(MAX_SCHEDULE_SESSIONS).toBe(400);
    expect(sessions[399]!.date > sessions[0]!.date).toBe(true);
  });
});

describe('createScheduleState', () => {
  it('wraps the generated sessions with split + telemetry defaults', () => {
    const schedule = createScheduleState(baseOptions({ activeDays: [0, 2, 4], domain: 'gym' }));
    expect(schedule.startDate).toBe('2026-01-05');
    expect(schedule.endDate).toBe('2026-01-09');
    expect(schedule.weeklySplit).toEqual({ 0: 'Push', 2: 'Pull', 4: 'Squat' });
    expect(schedule.sessions.map((session) => session.focus)).toEqual(['Push', 'Pull', 'Squat']);
    expect(schedule.deloadCount).toBe(0);
    expect(schedule.rescheduledMinutes).toBe(0);
    expect(schedule.rescheduledSessions).toBe(0);
    expect(schedule.lastRescheduledOn).toBeUndefined();
  });
});

describe('calendar helpers', () => {
  it('builds a Monday-first 6-week month grid with today + in-month flags', () => {
    const weeks = monthGrid(2026, 0, '2026-01-05');
    expect(weeks).toHaveLength(6);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    const cells = weeks.flat();
    expect(cells).toHaveLength(42);
    expect(new Set(cells.map((cell) => cell.date)).size).toBe(42);
    // 1 Jan 2026 is a Thursday → the grid starts on Monday 29 Dec 2025.
    expect(cells[0]).toEqual({ date: '2025-12-29', day: 29, inMonth: false, isToday: false });
    expect(cells[3]).toEqual({ date: '2026-01-01', day: 1, inMonth: true, isToday: false });
    expect(cells.filter((cell) => cell.isToday).map((cell) => cell.date)).toEqual(['2026-01-05']);
    expect(cells[41]!.date).toBe('2026-02-08');
    expect(cells.filter((cell) => cell.inMonth)).toHaveLength(31);
    expect(calendarMonthKey(2026, 0)).toBe('2026-01');
  });

  it('groups sessions by date and returns upcoming / today views', () => {
    const schedule = plainSchedule();
    const map = sessionsByDate(schedule.sessions);
    expect(Object.keys(map)).toEqual(['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09']);

    const modified: ScheduleState = {
      ...schedule,
      sessions: schedule.sessions.map((session) =>
        session.id === 'session-2026-01-05'
          ? { ...session, status: 'completed' as const }
          : session.id === 'session-2026-01-06'
            ? { ...session, status: 'partial' as const }
            : session.id === 'session-2026-01-07'
              ? { ...session, status: 'missed' as const }
              : session.id === 'session-2026-01-08'
                ? { ...session, status: 'skipped' as const }
                : session,
      ),
    };
    expect(upcomingSessions(modified, TODAY, 3).map((session) => session.id)).toEqual(['session-2026-01-06', 'session-2026-01-09']);
    expect(upcomingSessions(modified, TODAY, 1).map((session) => session.id)).toEqual(['session-2026-01-06']);
    expect(upcomingSessions(modified, '2026-01-10', 3)).toEqual([]);
    expect(todaySession(modified, TODAY)?.id).toBe('session-2026-01-05');
    expect(todaySession(modified, '2026-01-10')).toBeNull();
  });

  it('lists calendar months from today through the deadline', () => {
    expect(monthsUntil('2026-01-05', '2026-03-10')).toEqual([
      { year: 2026, month: 0 },
      { year: 2026, month: 1 },
      { year: 2026, month: 2 },
    ]);
    expect(monthsUntil('2026-01-05', '2026-01-20')).toEqual([{ year: 2026, month: 0 }]);
    expect(monthsUntil('2026-01-05', '2025-01-01')).toEqual([{ year: 2026, month: 0 }]);
    expect(monthsUntil('bad', '2026-01-20')).toEqual([]);
  });

  it('computes weeks remaining and sessions in the next 7 days', () => {
    expect(weeksUntil('2026-01-05', '2026-01-19')).toBe(2);
    expect(weeksUntil('2026-01-05', '2026-01-05')).toBe(0);
    expect(weeksUntil('2026-01-05', '2026-01-01')).toBe(0);
    const schedule = plainSchedule({
      sessions: [
        { id: 's1', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 20, focus: 'A', status: 'scheduled', intensity: 'normal' },
        { id: 's2', date: '2026-01-11', weekday: 6, startTime: '19:00', minutes: 20, focus: 'A', status: 'partial', intensity: 'normal' },
        { id: 's3', date: '2026-01-12', weekday: 0, startTime: '19:00', minutes: 20, focus: 'A', status: 'scheduled', intensity: 'normal' },
        { id: 's4', date: '2026-01-08', weekday: 3, startTime: '19:00', minutes: 20, focus: 'A', status: 'skipped', intensity: 'normal' },
      ],
    });
    expect(sessionsInNextWeek(schedule, '2026-01-05')).toBe(2);
  });
});

/* ====================================================================== */
/* Weekly split + missed-session auto-rescheduler                         */
/* ====================================================================== */

describe('applyWeeklySplit', () => {
  it('relabels only future scheduled sessions and protects catch-up and past/completed ones', () => {
    const schedule = plainSchedule({
      sessions: [
        { id: 'session-2026-01-05', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 20, focus: 'Learn', status: 'completed', intensity: 'normal' },
        { id: 'session-2026-01-06', date: '2026-01-06', weekday: 1, startTime: '19:00', minutes: 20, focus: 'Practice', status: 'scheduled', intensity: 'normal' },
        { id: 'session-2026-01-07', date: '2026-01-07', weekday: 2, startTime: '19:00', minutes: 20, focus: 'Recall', status: 'scheduled', intensity: 'normal' },
        { id: 'catchup-2026-01-08', date: '2026-01-08', weekday: 3, startTime: '19:00', minutes: 20, focus: DEFAULT_CATCHUP_FOCUS, status: 'scheduled', intensity: 'normal' },
        { id: 'session-2026-01-09', date: '2026-01-09', weekday: 4, startTime: '19:00', minutes: 20, focus: 'Review', status: 'scheduled', intensity: 'normal' },
      ],
    });
    const split = { 0: 'Deep work', 1: 'Reading', 2: 'Recall drills', 3: 'Projects' };
    const next = applyWeeklySplit(schedule, split, '2026-01-07');
    expect(next.weeklySplit).toBe(split);
    expect(next.sessions.map((session) => session.focus)).toEqual([
      'Learn', // completed + past
      'Practice', // past scheduled, untouched
      'Recall drills', // future scheduled, relabeled
      DEFAULT_CATCHUP_FOCUS, // catch-up protected
      'Review', // no label in the new split → unchanged
    ]);
    expect(next.sessions[2]!.id).toBe('session-2026-01-07');
    // original schedule is not mutated
    expect(schedule.sessions[2]!.focus).toBe('Recall');
  });
});

describe('rescheduleMissedSessions', () => {
  it('does nothing when no scheduled session is in the past', () => {
    const schedule = plainSchedule();
    const result = rescheduleMissedSessions(schedule, '2026-01-05');
    expect(result.changed).toBe(false);
    expect(result.missedCount).toBe(0);
    expect(result.redistributedMinutes).toBe(0);
    expect(result.touchedUpcoming).toBe(0);
    expect(result.schedule).toBe(schedule);
  });

  it('marks past sessions missed and redistributes their minutes without deleting any session or goal', () => {
    const schedule = plainSchedule();
    const before = schedule.sessions.reduce((sum, session) => sum + session.minutes, 0);
    const result = rescheduleMissedSessions(schedule, '2026-01-08');
    expect(result.changed).toBe(true);
    expect(result.missedCount).toBe(3);
    expect(result.redistributedMinutes).toBe(60);
    expect(result.touchedUpcoming).toBe(2);
    expect(result.schedule.sessions).toHaveLength(5);
    expect(result.schedule.sessions.map((session) => [session.id, session.status, session.minutes, session.focus])).toEqual([
      ['session-2026-01-05', 'missed', 20, 'Learn'],
      ['session-2026-01-06', 'missed', 20, 'Practice'],
      ['session-2026-01-07', 'missed', 20, 'Recall'],
      ['session-2026-01-08', 'scheduled', 50, 'Build'],
      ['session-2026-01-09', 'scheduled', 50, 'Review'],
    ]);
    const scheduledMinutes = result.schedule.sessions
      .filter((session) => session.status === 'scheduled')
      .reduce((sum, session) => sum + session.minutes, 0);
    const missedMinutes = result.schedule.sessions
      .filter((session) => session.status === 'missed')
      .reduce((sum, session) => sum + session.minutes, 0);
    // The 60 missed minutes are added to the remaining sessions; nothing is dropped.
    expect(scheduledMinutes + missedMinutes).toBe(before + 60);
    expect(scheduledMinutes).toBe(100);
    expect(result.schedule.rescheduledMinutes).toBe(60);
    expect(result.schedule.rescheduledSessions).toBe(3);
    expect(result.schedule.lastRescheduledOn).toBe('2026-01-08');
  });

  it('spreads odd remainders across the earliest upcoming sessions first', () => {
    const schedule = plainSchedule({ weeklySplit: {}, sessions: [] });
    // Monday 5 Jan missed (25 min) with 4 upcoming sessions 6–9 Jan.
    const sessions: StudySession[] = [
      { id: 'session-2026-01-05', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 25, focus: 'A', status: 'scheduled', intensity: 'normal' },
      { id: 'session-2026-01-06', date: '2026-01-06', weekday: 1, startTime: '19:00', minutes: 25, focus: 'B', status: 'scheduled', intensity: 'normal' },
      { id: 'session-2026-01-07', date: '2026-01-07', weekday: 2, startTime: '19:00', minutes: 25, focus: 'C', status: 'scheduled', intensity: 'normal' },
      { id: 'session-2026-01-08', date: '2026-01-08', weekday: 3, startTime: '19:00', minutes: 25, focus: 'D', status: 'scheduled', intensity: 'normal' },
      { id: 'session-2026-01-09', date: '2026-01-09', weekday: 4, startTime: '19:00', minutes: 25, focus: 'E', status: 'scheduled', intensity: 'normal' },
    ];
    const result = rescheduleMissedSessions({ ...schedule, sessions }, '2026-01-06');
    expect(result.missedCount).toBe(1);
    expect(result.redistributedMinutes).toBe(25);
    expect(result.touchedUpcoming).toBe(4);
    expect(result.schedule.sessions.map((session) => session.minutes)).toEqual([25, 32, 31, 31, 31]);
    expect(result.schedule.sessions[0]!.status).toBe('missed');
  });

  it('preserves deload flags and labels on redistributed sessions', () => {
    const schedule = plainSchedule({
      sessions: [
        { id: 's1', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 40, focus: 'Learn', status: 'scheduled', intensity: 'normal' },
        { id: 's2', date: '2026-01-06', weekday: 1, startTime: '19:00', minutes: 30, focus: 'Practice', status: 'scheduled', intensity: 'deload' },
      ],
    });
    const result = rescheduleMissedSessions(schedule, '2026-01-06');
    expect(result.schedule.sessions[1]).toMatchObject({
      minutes: 70,
      focus: 'Practice',
      intensity: 'deload',
      status: 'scheduled',
    });
  });

  it('respects the 600-minute per-session cap and pushes overflow into catch-up sessions on the deadline', () => {
    expect(MAX_SESSION_CAP).toBe(600);
    const schedule = createScheduleState(
      baseOptions({ startDate: '2026-01-05', deadlineDate: '2026-01-07', activeDays: [0, 1, 2], minutesPerSession: 600 }),
    );
    const result = rescheduleMissedSessions(schedule, '2026-01-07');
    expect(result.missedCount).toBe(2);
    expect(result.redistributedMinutes).toBe(1200);
    expect(result.touchedUpcoming).toBe(2);
    expect(result.schedule.sessions.map((session) => [session.id, session.date, session.minutes, session.focus, session.status, session.intensity])).toEqual([
      ['session-2026-01-05', '2026-01-05', 600, 'Learn', 'missed', 'normal'],
      ['session-2026-01-06', '2026-01-06', 600, 'Practice', 'missed', 'normal'],
      ['session-2026-01-07', '2026-01-07', 600, 'Recall', 'scheduled', 'normal'],
      ['catchup-2026-01-07', '2026-01-07', 600, DEFAULT_CATCHUP_FOCUS, 'scheduled', 'normal'],
      ['catchup-2026-01-07-2', '2026-01-07', 600, DEFAULT_CATCHUP_FOCUS, 'scheduled', 'normal'],
    ]);
    for (const session of result.schedule.sessions) {
      expect(session.minutes).toBeLessThanOrEqual(MAX_SESSION_CAP);
      expect(session.minutes).toBeGreaterThanOrEqual(5);
    }
    // 3 original sessions (1800 min) + 2 catch-up sessions absorbing the 1200 missed minutes.
    const total = result.schedule.sessions.reduce((sum, session) => sum + session.minutes, 0);
    expect(total).toBe(3000);
  });

  it('creates a catch-up session on the deadline when no upcoming sessions remain but the deadline is in the future', () => {
    const schedule = createScheduleState(
      baseOptions({ startDate: '2026-01-05', deadlineDate: '2026-01-08', activeDays: [0], minutesPerSession: 20 }),
    );
    expect(schedule.sessions).toHaveLength(1);
    const result = rescheduleMissedSessions(schedule, '2026-01-06');
    expect(result.missedCount).toBe(1);
    expect(result.redistributedMinutes).toBe(20);
    expect(result.touchedUpcoming).toBe(1);
    expect(result.schedule.sessions).toHaveLength(2);
    expect(result.schedule.sessions[1]).toEqual({
      id: 'catchup-2026-01-08',
      date: '2026-01-08',
      weekday: 3,
      startTime: '19:00',
      minutes: 20,
      focus: DEFAULT_CATCHUP_FOCUS,
      status: 'scheduled',
      intensity: 'normal',
    });
  });

  it('creates catch-up sessions on today when the deadline already passed and nothing is upcoming', () => {
    const schedule = createScheduleState(
      baseOptions({ startDate: '2026-01-05', deadlineDate: '2026-01-07', activeDays: [0, 1, 2], minutesPerSession: 30 }),
    );
    const result = rescheduleMissedSessions(schedule, '2026-01-10');
    expect(result.missedCount).toBe(3);
    expect(result.schedule.sessions).toHaveLength(4);
    expect(result.schedule.sessions.map((session) => [session.id, session.date, session.status, session.minutes])).toEqual([
      ['session-2026-01-05', '2026-01-05', 'missed', 30],
      ['session-2026-01-06', '2026-01-06', 'missed', 30],
      ['session-2026-01-07', '2026-01-07', 'missed', 30],
      ['catchup-2026-01-10', '2026-01-10', 'scheduled', 90],
    ]);
    const catchup = result.schedule.sessions[3]!;
    expect(catchup.weekday).toBe(5); // Saturday
    expect(catchup.startTime).toBe('19:00');
    expect(catchup.focus).toBe(DEFAULT_CATCHUP_FOCUS);
    expect(catchup.intensity).toBe('normal');
  });

  it('does not collide with an existing catch-up id', () => {
    const schedule = plainSchedule({
      endDate: '2026-01-08',
      sessions: [
        { id: 'session-2026-01-05', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 20, focus: 'Learn', status: 'scheduled', intensity: 'normal' },
        { id: 'catchup-2026-01-08', date: '2026-01-08', weekday: 3, startTime: '19:00', minutes: 20, focus: DEFAULT_CATCHUP_FOCUS, status: 'scheduled', intensity: 'normal' },
      ],
    });
    // Mark the existing catch-up as skipped so it is neither missed nor a redistribution target.
    const edited: ScheduleState = {
      ...schedule,
      sessions: schedule.sessions.map((session) =>
        session.id === 'catchup-2026-01-08' ? { ...session, status: 'skipped' as const } : session,
      ),
    };
    const result = rescheduleMissedSessions(edited, '2026-01-06');
    expect(result.missedCount).toBe(1);
    expect(result.schedule.sessions.map((session) => session.id)).toEqual([
      'session-2026-01-05',
      'catchup-2026-01-08',
      'catchup-2026-01-08-2',
    ]);
    expect(result.schedule.sessions[2]!.minutes).toBe(20);
  });
});

/* ====================================================================== */
/* Deload shifting + skipped marking                                      */
/* ====================================================================== */

describe('deloadUpcomingSessions', () => {
  it('shifts a 75% deload onto the next 3 upcoming scheduled sessions and keeps their slot + label', () => {
    const schedule = createScheduleState(baseOptions({ minutesPerSession: 40 }));
    const result = deloadUpcomingSessions(schedule, TODAY);
    expect(result.changed).toBe(true);
    expect(result.shifted).toBe(3);
    expect(result.before.map((session) => session.date)).toEqual(['2026-01-05', '2026-01-06', '2026-01-07']);
    expect(result.after.map((session) => session.minutes)).toEqual([30, 30, 30]);
    expect(result.after.every((session) => session.intensity === 'deload')).toBe(true);
    expect(result.schedule.sessions.map((session) => [session.date, session.minutes, session.intensity, session.focus])).toEqual([
      ['2026-01-05', 30, 'deload', 'Learn'],
      ['2026-01-06', 30, 'deload', 'Practice'],
      ['2026-01-07', 30, 'deload', 'Recall'],
      ['2026-01-08', 40, 'normal', 'Build'],
      ['2026-01-09', 40, 'normal', 'Review'],
    ]);
    expect(result.schedule.deloadCount).toBe(1);
    // original untouched
    expect(schedule.sessions[0]!.minutes).toBe(40);
    expect(schedule.deloadCount).toBe(0);
  });

  it('skips already-deloaded sessions on the next call and reports no change once exhausted', () => {
    const schedule = createScheduleState(baseOptions({ minutesPerSession: 40 }));
    const first = deloadUpcomingSessions(schedule, TODAY);
    const second = deloadUpcomingSessions(first.schedule, TODAY);
    expect(second.changed).toBe(true);
    expect(second.shifted).toBe(2);
    expect(second.after.map((session) => session.date)).toEqual(['2026-01-08', '2026-01-09']);
    expect(second.schedule.deloadCount).toBe(2);
    expect(second.schedule.sessions.slice(0, 3).every((session) => session.minutes === 30)).toBe(true);

    const third = deloadUpcomingSessions(second.schedule, TODAY);
    expect(third.changed).toBe(false);
    expect(third.shifted).toBe(0);
    expect(third.before).toEqual([]);
    expect(third.after).toEqual([]);
    expect(third.schedule).toBe(second.schedule);
  });

  it('only targets sessions on/after today, honours the count, and never drops below 5 minutes', () => {
    const schedule = createScheduleState(baseOptions({ minutesPerSession: 5 }));
    const result = deloadUpcomingSessions(schedule, '2026-01-07', 1);
    expect(result.shifted).toBe(1);
    expect(result.after[0]).toMatchObject({ date: '2026-01-07', minutes: 5, intensity: 'deload' });
    expect(result.after[0]!.minutes).toBeGreaterThanOrEqual(5);
    expect(result.schedule.sessions.map((session) => session.intensity)).toEqual(['normal', 'normal', 'deload', 'normal', 'normal']);
  });

  it('ignores completed, partial, missed and skipped sessions', () => {
    const schedule = plainSchedule({
      sessions: createScheduleState(baseOptions({ minutesPerSession: 40 })).sessions.map((session, index) =>
        index === 0 ? { ...session, status: 'completed' as const } : index === 1 ? { ...session, status: 'partial' as const } : session,
      ),
    });
    const result = deloadUpcomingSessions(schedule, TODAY);
    expect(result.after.map((session) => session.date)).toEqual(['2026-01-07', '2026-01-08', '2026-01-09']);
  });
});

describe('markNextSessionSkipped', () => {
  it('marks the first scheduled session on/after today as skipped', () => {
    const schedule = plainSchedule();
    const first = markNextSessionSkipped(schedule, '2026-01-06');
    expect(first.skipped).toBe(true);
    expect(first.schedule.sessions.map((session) => session.status)).toEqual([
      'scheduled',
      'skipped',
      'scheduled',
      'scheduled',
      'scheduled',
    ]);
    const second = markNextSessionSkipped(first.schedule, '2026-01-06');
    expect(second.skipped).toBe(true);
    expect(second.schedule.sessions.map((session) => session.status)).toEqual([
      'scheduled',
      'skipped',
      'skipped',
      'scheduled',
      'scheduled',
    ]);
    // original untouched
    expect(schedule.sessions[1]!.status).toBe('scheduled');
  });

  it('returns skipped: false and the same schedule when nothing is upcoming', () => {
    const schedule = plainSchedule();
    const result = markNextSessionSkipped(schedule, '2026-01-10');
    expect(result.skipped).toBe(false);
    expect(result.schedule).toBe(schedule);
  });
});

/* ====================================================================== */
/* RFC 5545 .ics export                                                   */
/* ====================================================================== */

describe('ICS text escaping & folding', () => {
  it('escapes backslashes, semicolons, commas and newlines per RFC 5545', () => {
    expect(escapeICSText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    expect(escapeICSText('line1\r\nline2\rline3')).toBe('line1\\nline2\\nline3');
    expect(escapeICSText('plain text')).toBe('plain text');
  });

  it('leaves short lines alone and folds long ASCII lines at 75 octets with CRLF + space', () => {
    const short = 'SUMMARY:short';
    expect(foldICSLine(short)).toBe(short);
    const exact = 'x'.repeat(75);
    expect(foldICSLine(exact)).toBe(exact);

    const long = `DESCRIPTION:${'a'.repeat(200)}`;
    const folded = foldICSLine(long);
    const physical = folded.split('\r\n');
    expect(physical).toHaveLength(3);
    expect(physical[0]).toHaveLength(75);
    expect(physical[1]!.startsWith(' ')).toBe(true);
    expect(physical[1]).toHaveLength(75); // 1 leading space + 74 octets
    expect(physical[2]!.startsWith(' ')).toBe(true);
    for (const line of physical) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
  });

  it('folds multi-byte UTF-8 without splitting a character and stays ≤ 75 octets per line', () => {
    const long = `DESCRIPTION:${'é'.repeat(100)}`;
    const folded = foldICSLine(long);
    const physical = folded.split('\r\n');
    expect(physical.length).toBeGreaterThan(1);
    for (const line of physical) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
      expect(line).not.toContain('\uFFFD');
    }
    expect(physical[0]).toBe('DESCRIPTION:' + 'é'.repeat(31)); // 12 + 62 = 74 bytes; one more é = 76 > 75
    expect(physical[1]!.startsWith(' ')).toBe(true);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
  });
});

describe('buildICS', () => {
  const sessions: StudySession[] = [
    { id: 'session-2026-01-05', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 45, focus: 'Learn', status: 'completed', intensity: 'normal' },
    { id: 'session-2026-01-06', date: '2026-01-06', weekday: 1, startTime: '19:00', minutes: 30, focus: 'Practice', status: 'scheduled', intensity: 'deload' },
    { id: 'session-2026-01-07', date: '2026-01-07', weekday: 2, startTime: '19:00', minutes: 20, focus: 'Recall', status: 'partial', intensity: 'normal' },
    { id: 'session-2026-01-08', date: '2026-01-08', weekday: 3, startTime: '23:30', minutes: 45, focus: 'Build', status: 'scheduled', intensity: 'normal' },
    { id: 'session-2026-01-09', date: '2026-01-09', weekday: 4, startTime: '19:00', minutes: 20, focus: 'Learn', status: 'missed', intensity: 'normal' },
    { id: 'session-2026-01-10', date: '2026-01-10', weekday: 5, startTime: '19:00', minutes: 20, focus: 'Review', status: 'skipped', intensity: 'normal' },
  ];
  const now = new Date(Date.UTC(2026, 0, 5, 9, 0, 0));
  const ics = buildICS(sessions, {
    learnerName: 'Pranav',
    skill: 'Python',
    intention: 'After I finish dinner, I will practise Python for 20 minutes on Mon, Wed, Fri.',
    now,
  });
  const unfoldedLines = ics.replace(/\r\n[ \t]/g, '').split('\r\n');

  it('emits a complete CRLF calendar with the required header properties', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(unfoldedLines).toContain('PRODID:-//Learn Easy//Skill Mastery Platform//EN');
    expect(unfoldedLines).toContain('CALSCALE:GREGORIAN');
    expect(unfoldedLines).toContain('METHOD:PUBLISH');
    expect(unfoldedLines).toContain('X-WR-CALNAME:Python sessions — Pranav');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(/[^\r]\n/.test(ics)).toBe(false); // every LF is preceded by CR
    expect(ics.includes('\r\r')).toBe(false);
    expect(ics.endsWith('\r\n')).toBe(true);
  });

  it('folds every physical line to at most 75 octets', () => {
    const physical = ics.split('\r\n');
    for (const line of physical) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(physical.some((line) => line.startsWith(' '))).toBe(true);
  });

  it('omits missed and skipped sessions and exports completed, partial, scheduled and deload sessions', () => {
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(4);
    expect((ics.match(/END:VEVENT/g) ?? []).length).toBe(4);
    expect(unfoldedLines).toContain('UID:session-2026-01-05@learn-easy.local');
    expect(unfoldedLines).toContain('UID:session-2026-01-06@learn-easy.local');
    expect(unfoldedLines).toContain('UID:session-2026-01-07@learn-easy.local');
    expect(unfoldedLines).toContain('UID:session-2026-01-08@learn-easy.local');
    expect(unfoldedLines).not.toContain('UID:session-2026-01-09@learn-easy.local');
    expect(unfoldedLines).not.toContain('UID:session-2026-01-10@learn-easy.local');
    expect(unfoldedLines).not.toContain('X-DRIFTPATH-STATUS:MISSED');
    expect(unfoldedLines).not.toContain('X-DRIFTPATH-STATUS:SKIPPED');
    expect(unfoldedLines.filter((line) => line.startsWith('X-DRIFTPATH-STATUS:'))).toEqual([
      'X-DRIFTPATH-STATUS:COMPLETED',
      'X-DRIFTPATH-STATUS:SCHEDULED',
      'X-DRIFTPATH-STATUS:PARTIAL',
      'X-DRIFTPATH-STATUS:SCHEDULED',
    ]);
  });

  it('writes floating local DTSTART/DTEND times, carrying minutes past midnight', () => {
    expect(unfoldedLines).toContain('DTSTAMP:20260105T090000Z');
    expect(unfoldedLines).toContain('DTSTART:20260105T190000');
    expect(unfoldedLines).toContain('DTEND:20260105T194500');
    expect(unfoldedLines).toContain('DTSTART:20260106T190000');
    expect(unfoldedLines).toContain('DTEND:20260106T193000');
    expect(unfoldedLines).toContain('DTSTART:20260107T190000');
    expect(unfoldedLines).toContain('DTEND:20260107T192000');
    expect(unfoldedLines).toContain('DTSTART:20260108T233000');
    expect(unfoldedLines).toContain('DTEND:20260109T001500');
    expect(unfoldedLines.filter((line) => line === 'DTSTAMP:20260105T090000Z')).toHaveLength(4);
    expect(unfoldedLines.filter((line) => line === 'STATUS:CONFIRMED')).toHaveLength(4);
  });

  it('labels deload sessions in SUMMARY and DESCRIPTION and includes the intention', () => {
    expect(unfoldedLines).toContain('SUMMARY:Python — Learn');
    expect(unfoldedLines).toContain('SUMMARY:Python — Practice (Deload)');
    expect(unfoldedLines).toContain('SUMMARY:Python — Recall');
    expect(unfoldedLines).toContain('SUMMARY:Python — Build');
    expect(unfoldedLines).toContain('CATEGORIES:Learn Easy\\,Python');

    const descriptions = unfoldedLines.filter((line) => line.startsWith('DESCRIPTION:'));
    expect(descriptions).toHaveLength(4);
    expect(descriptions[0]).toBe(
      'DESCRIPTION:After I finish dinner\\, I will practise Python for 20 minutes on Mon\\, Wed\\, Fri.\\n' +
        'Session 1: Learn · 45 min.\\nRecurring weekday: Mon.',
    );
    expect(descriptions[1]).toBe(
      'DESCRIPTION:After I finish dinner\\, I will practise Python for 20 minutes on Mon\\, Wed\\, Fri.\\n' +
        'Session 2: Practice · 30 min · deload (75% load).\\nRecurring weekday: Tue.',
    );
    expect(descriptions[2]).toContain('Session 3: Recall · 20 min.');
    // Session index reflects the source array (the missed 5th session is skipped) → Session 4.
    expect(descriptions[3]).toContain('Session 4: Build · 45 min.');
    expect(descriptions[3]).toContain('Recurring weekday: Thu.');
  });

  it('escapes commas and other reserved characters in the calendar name, summary and categories', () => {
    const special = buildICS(
      [
        { id: 's-1', date: '2026-01-05', weekday: 0, startTime: '19:00', minutes: 20, focus: 'Read; write, trace', status: 'scheduled', intensity: 'normal' },
      ],
      { learnerName: 'Ada', skill: 'Math, Logic', intention: 'After lunch; daily\\practice', now },
    );
    const lines = special.replace(/\r\n[ \t]/g, '').split('\r\n');
    expect(lines).toContain('X-WR-CALNAME:Math\\, Logic sessions — Ada');
    expect(lines).toContain('SUMMARY:Math\\, Logic — Read\\; write\\, trace');
    expect(lines).toContain('CATEGORIES:Learn Easy\\,Math\\, Logic');
    expect(lines).toContain('DESCRIPTION:After lunch\\; daily\\\\practice\\nSession 1: Read\\; write\\, trace · 20 min.\\nRecurring weekday: Mon.');
  });

  it('handles an empty session list with a valid empty calendar', () => {
    const empty = buildICS([], { learnerName: 'Pranav', skill: 'Python', intention: 'x', now });
    expect((empty.match(/BEGIN:VEVENT/g) ?? []).length).toBe(0);
    expect(empty.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(empty.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });
});

/* ====================================================================== */
/* Pocket card                                                            */
/* ====================================================================== */

describe('buildPocketCardModel', () => {
  it('summarizes the learner commitment, split lines, intention and next sessions', () => {
    const schedule = createScheduleState(
      baseOptions({
        startDate: '2026-01-05',
        deadlineDate: '2026-01-19',
        minutesPerSession: 25,
        activeDays: [0, 2, 4],
        weeklySplit: { 0: 'Technique', 2: 'Theory', 4: 'Repertoire' },
        timeOfDay: 'morning',
        domain: 'guitar',
      }),
    );
    const deloaded: ScheduleState = {
      ...schedule,
      sessions: schedule.sessions.map((session) =>
        session.date === '2026-01-07' ? { ...session, minutes: 20, intensity: 'deload' as const } : session,
      ),
    };
    const card = buildPocketCardModel({
      learnerName: 'Pranav',
      skill: 'Guitar',
      timeOfDay: 'morning',
      minutesPerSession: 25,
      activeDays: [0, 2, 4],
      weeklySplit: { 0: 'Technique', 2: 'Theory', 4: 'Repertoire' },
      deadlineLabel: '6 months · by Jul 5, 2026',
      schedule: deloaded,
      today: TODAY,
    });
    expect(card.title).toBe('Pocket Card');
    expect(card.learnerName).toBe('Pranav');
    expect(card.skill).toBe('Guitar');
    expect(card.deadline).toBe('6 months · by Jul 5, 2026');
    expect(card.minutesPerSession).toBe(25);
    expect(card.timeLabel).toBe('Morning · 07:30');
    expect(card.activeDayLabels).toEqual(['Mon', 'Wed', 'Fri']);
    expect(card.intention).toBe('After I finish my morning coffee, I will practise Guitar for 25 minutes on Mon, Wed, Fri.');
    expect(card.splitLines).toEqual([
      'Mon — Technique · 07:30',
      'Wed — Theory · 07:30',
      'Fri — Repertoire · 07:30',
    ]);
    expect(card.nextSessions).toEqual([
      '2026-01-05 · Technique · 25 min',
      '2026-01-07 · Theory · 20 min · Deload',
      '2026-01-09 · Repertoire · 25 min',
    ]);
  });

  it('omits unknown weekday labels and falls back to generic focus labels', () => {
    const schedule = createScheduleState(baseOptions({ activeDays: [0, 1], weeklySplit: {}, domain: 'cognitive' }));
    const card = buildPocketCardModel({
      learnerName: 'Ada',
      skill: 'Python',
      timeOfDay: 'anytime',
      minutesPerSession: 20,
      activeDays: [0, 9],
      weeklySplit: {},
      deadlineLabel: '1 month',
      schedule,
      today: TODAY,
    });
    expect(card.activeDayLabels).toEqual(['Mon']);
    expect(card.splitLines).toEqual(['Mon — Practice · 18:00']);
    expect(card.timeLabel).toBe('Anytime · 18:00');
  });
});
