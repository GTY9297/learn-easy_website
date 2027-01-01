import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Printer,
  RefreshCw,
  TimerReset,
} from 'lucide-react';
import {
  ACTIVE_DAY_LABELS,
  type AppState,
  type ScheduleState,
  type SessionStatus,
} from '../types';
import { formatLongDate, formatShortDate, parseISO } from '../lib/date';
import { deadlineSummary } from '../lib/deadline';
import {
  defaultWeeklySplit,
  detectSkillDomain,
  GYM_SPLIT_TEMPLATES,
  gymBalanceReport,
  gymSplitForTemplate,
  implementationIntention,
  SPLIT_LABELS,
  timeOfDayOption,
  type GymSplitTemplateId,
} from '../lib/domain';
import {
  applyWeeklySplit,
  buildICS,
  buildPocketCardModel,
  calendarMonthKey,
  deloadUpcomingSessions,
  monthGrid,
  monthsUntil,
  rescheduleMissedSessions,
  sessionsByDate,
  weeksUntil,
} from '../lib/schedule';
import { downloadICS, safeFilename } from '../lib/storage';

interface TimetableProps {
  state: AppState;
  today: string;
  onScheduleChange: (schedule: ScheduleState, message?: string) => void;
  onCopyIntention: () => void;
  intentionCopied: boolean;
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const STATUS_TEXT: Record<SessionStatus, string> = {
  scheduled: 'Scheduled',
  completed: 'Completed',
  partial: 'Partial',
  missed: 'Missed',
  skipped: 'Skipped',
};

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function Timetable({ state, today, onScheduleChange, onCopyIntention, intentionCopied, notify }: TimetableProps) {
  const { profile, schedule } = state;
  const domain = detectSkillDomain(profile.skill);
  const activeDays = profile.activeDays;
  const intention = implementationIntention(profile, ACTIVE_DAY_LABELS);
  const todayDate = parseISO(today) ?? new Date();
  const [cursor, setCursor] = useState<{ year: number; month: number }>(() => ({
    year: todayDate.getFullYear(),
    month: todayDate.getMonth(),
  }));
  const [rescheduleNote, setRescheduleNote] = useState<string | null>(null);

  const months = useMemo(() => monthsUntil(today, schedule.endDate), [today, schedule.endDate]);
  const monthOptions = months.length > 0 ? months : [{ year: todayDate.getFullYear(), month: todayDate.getMonth() }];
  const cursorKey = calendarMonthKey(cursor.year, cursor.month);
  const minKey = calendarMonthKey(monthOptions[0]!.year, monthOptions[0]!.month);
  const maxKey = calendarMonthKey(monthOptions[monthOptions.length - 1]!.year, monthOptions[monthOptions.length - 1]!.month);
  const canPrev = cursorKey > minKey;
  const canNext = cursorKey < maxKey;

  function shiftMonth(delta: number) {
    setCursor((current) => {
      const next = new Date(current.year, current.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  const grid = useMemo(() => monthGrid(cursor.year, cursor.month, today), [cursor.year, cursor.month, today]);
  const byDate = useMemo(() => sessionsByDate(schedule.sessions), [schedule.sessions]);

  const upcoming = useMemo(
    () => schedule.sessions.filter((s) => s.date >= today && (s.status === 'scheduled' || s.status === 'partial')).slice(0, 6),
    [schedule.sessions, today],
  );
  const missedCount = schedule.sessions.filter((s) => s.status === 'missed').length;
  const completedCount = schedule.sessions.filter((s) => s.status === 'completed' || s.status === 'partial').length;
  const deloadUpcoming = upcoming.filter((s) => s.intensity === 'deload').length;

  const splitLabels = SPLIT_LABELS[domain];
  const split: Record<number, string> = { ...defaultWeeklySplit(domain, activeDays), ...schedule.weeklySplit };
  const balance = domain === 'gym' ? gymBalanceReport(split, activeDays) : null;

  const pocket = buildPocketCardModel({
    learnerName: state.learnerName,
    skill: profile.skill,
    timeOfDay: profile.timeOfDay,
    minutesPerSession: profile.minutesPerSession,
    activeDays,
    weeklySplit: split,
    deadlineLabel: deadlineSummary(profile.deadline),
    schedule,
    today,
  });

  function handleSplitChange(day: number, value: string) {
    const nextSplit = { ...split, [day]: value };
    onScheduleChange(applyWeeklySplit(schedule, nextSplit, today));
  }

  function handleGymTemplate(id: GymSplitTemplateId) {
    const template = GYM_SPLIT_TEMPLATES.find((item) => item.id === id);
    const nextSplit = { ...split, ...gymSplitForTemplate(id, activeDays) };
    onScheduleChange(
      applyWeeklySplit(schedule, nextSplit, today),
      `${template?.label ?? 'Split'} template applied to your active days.`,
    );
  }

  function handleReschedule() {
    const result = rescheduleMissedSessions(schedule, today);
    if (!result.changed) {
      setRescheduleNote('No missed sessions to reschedule — you are on track.');
      notify('No missed sessions to reschedule.', 'info');
      return;
    }
    onScheduleChange(result.schedule, 'Missed sessions redistributed');
    const note = `${result.missedCount} missed session${result.missedCount === 1 ? '' : 's'} redistributed: +${result.redistributedMinutes} min across ${result.touchedUpcoming} upcoming session${result.touchedUpcoming === 1 ? '' : 's'}. No goals were deleted.`;
    setRescheduleNote(note);
    notify(note, 'success');
  }

  function handleDeload() {
    const result = deloadUpcomingSessions(schedule, today, 3);
    if (!result.changed) {
      notify('No upcoming sessions available for a deload right now.', 'info');
      return;
    }
    onScheduleChange(result.schedule, `Deload applied to ${result.shifted} upcoming session${result.shifted === 1 ? '' : 's'} (−25% minutes, same goals).`);
    notify(`Deload shifted onto the next ${result.shifted} session${result.shifted === 1 ? '' : 's'} — 75% minutes, same goals.`, 'success');
  }

  function handleICS() {
    const ics = buildICS(schedule.sessions, {
      learnerName: state.learnerName,
      skill: profile.skill,
      intention,
    });
    const filename = `learn-easy-${safeFilename(profile.skill)}.ics`;
    downloadICS(filename, ics);
    const exported = schedule.sessions.filter((s) => s.status !== 'missed' && s.status !== 'skipped').length;
    notify(`Downloaded ${filename} with ${exported} calendar event${exported === 1 ? '' : 's'}.`, 'success');
  }

  return (
    <main className="page timetable" data-testid="timetable">
      <section className="page-head timetable-head">
        
        <div>
          <span className="eyebrow"><CalendarDays size={13} aria-hidden="true" /> Timetable</span>
          <h1>Study calendar</h1>
          <p className="page-sub timetable-sub">
            {profile.skill} · {profile.minutesPerSession} min/session · {activeDays.length} active day{activeDays.length === 1 ? '' : 's'}/week ·{' '}
            {weeksUntil(today, schedule.endDate)} week{weeksUntil(today, schedule.endDate) === 1 ? '' : 's'} to {formatLongDate(schedule.endDate)}
          </p>
        </div>
      </section>
        {/* Hero calendar — the whole first screen belongs to the timetable */}
      <section className="card-3d calendar-card calendar-hero" data-testid="calendar-card">
        <div className="calendar-head">
            <button type="button" className="dp-icon-btn" aria-label="Previous month" disabled={!canPrev} onClick={() => shiftMonth(-1)}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <h2 data-testid="calendar-month">
              <CalendarDays size={18} aria-hidden="true" /> {new Date(cursor.year, cursor.month, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
            </h2>
            <button type="button" className="dp-icon-btn" aria-label="Next month" disabled={!canNext} onClick={() => shiftMonth(1)}>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="calendar-legend">
            <span className="legend-dot status-completed" /> Completed
            <span className="legend-dot status-partial" /> Partial
            <span className="legend-dot status-missed" /> Missed
            <span className="legend-dot status-skipped" /> Skipped
            <span className="legend-dot status-scheduled" /> Scheduled
            <span className="legend-dot is-deload" /> Deload
          </div>
          <div className="calendar-grid" role="grid" aria-label="Month calendar">
            {WEEKDAY_HEADERS.map((day) => (
              <div key={day} className="calendar-weekday" role="columnheader">{day}</div>
            ))}
            {grid.flat().map((cell) => {
              const sessions = byDate[cell.date] ?? [];
              return (
                <div
                  key={cell.date}
                  role="gridcell"
                  className={`calendar-cell ${cell.inMonth ? '' : 'is-outside'} ${cell.isToday ? 'is-today' : ''} ${sessions.length > 0 ? 'has-session' : ''}`}
                  data-testid={`cal-cell-${cell.date}`}
                  data-date={cell.date}
                >
                  <span className="calendar-daynum">{cell.day}</span>
                  <div className="calendar-sessions">
                    {sessions.slice(0, 2).map((session) => (
                      <span
                        key={session.id}
                        className={`cal-session status-${session.status} ${session.intensity === 'deload' ? 'is-deload' : ''}`}
                        data-testid={`cal-session-${session.id}`}
                        data-status={session.status}
                        title={`${session.focus} · ${session.startTime} · ${session.minutes} min · ${STATUS_TEXT[session.status]}${session.intensity === 'deload' ? ' · Deload' : ''}`}
                      >
                        <span className="cal-session-time">{session.startTime}</span>
                        <span className="cal-session-focus">{session.focus}</span>
                        <span className="cal-session-min">{session.minutes}m</span>
                      </span>
                    ))}
                    {sessions.length > 2 ? <span className="cal-more">+{sessions.length - 2}</span> : null}
                    {sessions.length === 0 && cell.inMonth ? (
                      <span className="cal-rest">{activeDays.includes((new Date(cell.date + 'T00:00:00').getDay() + 6) % 7) ? '' : 'Rest'}</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

      {/* Secondary controls — strictly below the calendar */}
      <section className="card-3d intention-card" data-testid="intention-card">
        <div>
          <span className="eyebrow">Implementation intention</span>
          <p className="intention-line" data-testid="intention-line">
            “{intention}”
          </p>
          <p className="stat-note">
            Written into every exported .ics event · {timeOfDayOption(profile.timeOfDay).label.toLowerCase()} anchor at {timeOfDayOption(profile.timeOfDay).clock}.
          </p>
        </div>
        <button type="button" className="btn-3d btn-void btn-sm no-print" onClick={onCopyIntention}>
          <Copy size={14} aria-hidden="true" /> {intentionCopied ? 'Copied!' : 'Copy'}
        </button>
      </section>

      <section className="card-3d timetable-tools no-print" data-testid="timetable-tools" aria-label="Export and print">
        <div className="timetable-tools-copy">
          <span className="eyebrow">Take it with you</span>
          <p className="stat-note">
            Export every session as a calendar file or print the pocket card for your desk.
          </p>
        </div>
        <div className="timetable-tools-actions">
          <button type="button" className="btn-3d btn-primary btn-sm" data-testid="ics-download" onClick={handleICS}>
            <Download size={15} aria-hidden="true" /> Download .ics
          </button>
          <button type="button" className="btn-3d btn-void btn-sm" data-testid="pocket-print" onClick={() => window.print()}>
            <Printer size={15} aria-hidden="true" /> Print Pocket Card
          </button>
        </div>
      </section>

      <div className="timetable-side">
          <section className="card-3d side-card" data-testid="reschedule-card">
            <h2><RefreshCw size={18} aria-hidden="true" /> Missed-session auto-rescheduler</h2>
            <p className="stat-note">
              Missed minutes are redistributed across upcoming sessions — goals and future sessions stay.
            </p>
            <div className="mini-metrics">
              <div><span>Missed</span><strong data-testid="missed-count">{missedCount}</strong></div>
              <div><span>Completed</span><strong>{completedCount}</strong></div>
              <div><span>Redistributed</span><strong>{schedule.rescheduledMinutes} min</strong></div>
            </div>
            <button type="button" className="btn-3d btn-sky btn-sm" data-testid="auto-reschedule" onClick={handleReschedule}>
              <RefreshCw size={15} aria-hidden="true" /> Auto-reschedule missed
            </button>
            {rescheduleNote ? (
              <p className="stat-note" data-testid="reschedule-note" role="status">{rescheduleNote}</p>
            ) : null}
          </section>

          <section className="card-3d side-card" data-testid="deload-card">
            <h2><TimerReset size={18} aria-hidden="true" /> Fatigue &amp; deload shifting</h2>
            <p className="stat-note">
              Shifts the next 3 sessions to 75% minutes — same slot and goal.
            </p>
            <div className="mini-metrics">
              <div><span>Deloads</span><strong data-testid="deload-count">{schedule.deloadCount}</strong></div>
              <div><span>Upcoming deload</span><strong>{deloadUpcoming}</strong></div>
              <div><span>Next rest</span><strong>−25%</strong></div>
            </div>
            <button type="button" className="btn-3d btn-void btn-sm" data-testid="apply-deload" onClick={handleDeload}>
              <TimerReset size={15} aria-hidden="true" /> Apply deload to next 3
            </button>
          </section>

          {/* Weekly split builder */}
          <section className="card-3d side-card" data-testid="split-builder">
            <h2>Weekly split builder</h2>
            <p className="stat-note">Applied to future sessions on your selected Mon–Sun days.</p>
            {domain === 'gym' ? (
              <div className="split-templates" data-testid="gym-split-generator">
                <span className="split-templates-label">Split generator</span>
                <div className="chip-grid">
                  {GYM_SPLIT_TEMPLATES.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      className="pill-btn"
                      data-testid={`gym-split-${template.id}`}
                      title={template.blurb}
                      onClick={() => handleGymTemplate(template.id)}
                    >
                      {template.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="split-rows">
              {activeDays.map((day) => (
                <label key={day} className="split-row">
                  <span className="split-day">{ACTIVE_DAY_LABELS[day]}</span>
                  <select
                    className="input-field split-select"
                    data-testid={`split-select-${day}`}
                    value={split[day] ?? splitLabels[0]}
                    onChange={(event) => handleSplitChange(day, event.target.value)}
                  >
                    {Array.from(new Set([split[day] ?? splitLabels[0], ...splitLabels])).map((label) => (
                      <option key={label} value={label}>{label}</option>
                    ))}
                  </select>
                  <span className="split-time">{timeOfDayOption(profile.timeOfDay).clock}</span>
                </label>
              ))}
            </div>
            {balance ? (
              <div className={`balance-box ${balance.status === 'balanced' ? 'is-balanced' : 'is-warning'}`} data-testid="gym-balance">
                <strong>
                  {balance.status === 'balanced' ? <Check size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />}
                  Split balance: {balance.status === 'balanced' ? 'balanced' : 'needs attention'}
                </strong>
                <span className="balance-counts">
                  Push {balance.counts.push} · Pull {balance.counts.pull} · Squat {balance.counts.squat} · Hinge {balance.counts.hinge} · Core {balance.counts.core}
                </span>
                {balance.warnings.map((warning) => (
                  <span key={warning} className="balance-warning">{warning}</span>
                ))}
              </div>
            ) : null}
          </section>

          {/* Upcoming list */}
          <section className="card-3d side-card" data-testid="upcoming-list">
            <h2>Next sessions</h2>
            {upcoming.length === 0 ? (
              <p className="stat-note">No upcoming sessions before the deadline — use auto-reschedule or edit your deadline in Settings.</p>
            ) : (
              <ul className="session-list">
                {upcoming.map((session) => (
                  <li key={session.id}>
                    <span className="session-list-date">{formatShortDate(session.date)} · {session.startTime}</span>
                    <strong>{session.focus} · {session.minutes} min</strong>
                    {session.intensity === 'deload' ? <em className="badge badge-amber">Deload</em> : null}
                    {session.status === 'partial' ? <em className="badge badge-sky">Partial</em> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

      {/* Printable Pocket Card */}
      <section className="card-3d pocket-card" id="pocket-card" data-testid="pocket-card">
        <div className="pocket-head">
          <div>
            <span className="eyebrow">{pocket.title}</span>
            <h2>{pocket.skill} — {pocket.learnerName}</h2>
          </div>
          <span className="badge badge-soft">{pocket.minutesPerSession} min/session</span>
        </div>
        <p className="pocket-intention">“{pocket.intention}”</p>
        <div className="pocket-cols">
          <div>
            <h3>Weekly split</h3>
            <ul className="pocket-list">
              {pocket.splitLines.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>
          <div>
            <h3>Next sessions</h3>
            <ul className="pocket-list">
              {pocket.nextSessions.length > 0 ? pocket.nextSessions.map((line) => <li key={line}>{line}</li>) : <li>No upcoming sessions.</li>}
            </ul>
          </div>
          <div>
            <h3>Deadline</h3>
            <ul className="pocket-list">
              <li>{pocket.deadline}</li>
              <li>Anchor: {pocket.timeLabel}</li>
              <li>Days: {pocket.activeDayLabels.join(', ')}</li>
            </ul>
          </div>
        </div>
      </section>
    </main>
  );
}
