import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  Clock,
  Copy,
  Download,
  Flame,
  PlayCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  Trophy,
} from 'lucide-react';
import {
  ACTIVE_DAY_LABELS,
  DOMAIN_LABEL,
  TRACK_MODE_LABEL,
  type AppState,
  type RoutePath,
  type SessionStatus,
} from '../types';
import { addDaysISO, formatLongDate, formatShortDate, greetingForNow, parseISO, startOfWeekISO } from '../lib/date';
import { detectSkillDomain, trackModeForDomain } from '../lib/domain';
import { assessFeasibility, feasibilityLabel } from '../lib/feasibility';
import { buildLevelStateMap, learnStateFor, roadmapLevels } from '../lib/curriculum';
import { dueErrorItems } from '../lib/mastery';
import { buildProofCard } from '../lib/proof';
import { buildPocketCardModel, todaySession, upcomingSessions } from '../lib/schedule';
import { todayBudget } from '../lib/session';
import { deadlineSummary } from '../lib/deadline';

interface HomeProps {
  state: AppState;
  today: string;
  onNavigate: (to: RoutePath) => void;
  onResume: (nodeId: string) => void;
  onStartRusty: () => void;
  onCopyProof: () => void;
  onExportProof: () => void;
  proofCopied: boolean;
}

const STATUS_LABEL: Record<SessionStatus, string> = {
  scheduled: 'Scheduled',
  completed: 'Done',
  partial: 'Partial',
  missed: 'Missed',
  skipped: 'Skipped',
};

type ScheduleTab = 'week' | 'upcoming';

export function Home({
  state,
  today,
  onNavigate,
  onResume,
  onStartRusty,
  onCopyProof,
  onExportProof,
  proofCopied,
}: HomeProps) {
  const { profile, progress, schedule } = state;
  const domain = detectSkillDomain(profile.skill);
  const track = trackModeForDomain(domain);

  const levels = useMemo(() => (state.tree ? roadmapLevels(state.tree) : []), [state.tree]);
  const stateMap = useMemo(
    () => buildLevelStateMap(levels, progress.masteredSubdivisionIds),
    [levels, progress.masteredSubdivisionIds],
  );
  const currentLevel = levels.find((level) => stateMap[level.node.id] === 'current') ?? null;
  const masteredCount = levels.filter((level) => stateMap[level.node.id] === 'completed').length;
  const overallPct = levels.length > 0 ? Math.round((masteredCount / levels.length) * 100) : 0;

  const budget = todayBudget(state, today);
  const now = useMemo(() => parseISO(today) ?? new Date(), [today]);
  const feasibility = useMemo(
    () =>
      assessFeasibility({
        targetDate: profile.deadline.targetDate,
        minutesPerSession: profile.minutesPerSession,
        activeDays: profile.activeDays,
        level: profile.level,
        scope: profile.scope,
        now,
      }),
    [profile.deadline.targetDate, profile.minutesPerSession, profile.activeDays, profile.level, profile.scope, now],
  );

  const dueRusty = dueErrorItems(state.errorLog, today);
  const proof = useMemo(() => buildProofCard(state, today), [state, today]);
  const weekStart = startOfWeekISO(today);
  const weekDays = ACTIVE_DAY_LABELS.map((label, index) => {
    const date = addDaysISO(weekStart, index);
    const session = schedule.sessions.find((entry) => entry.date === date);
    return {
      label,
      date,
      index,
      session,
      isToday: date === today,
      active: profile.activeDays.includes(index),
    };
  });
  const todayFocus = todaySession(schedule, today);
  const upNext = upcomingSessions(schedule, today, 6);
  const doneThisWeek = weekDays.filter(
    (day) => day.session && (day.session.status === 'completed' || day.session.status === 'partial'),
  ).length;
  const pocket = buildPocketCardModel({
    learnerName: state.learnerName,
    skill: profile.skill,
    timeOfDay: profile.timeOfDay,
    minutesPerSession: profile.minutesPerSession,
    activeDays: profile.activeDays,
    weeklySplit: schedule.weeklySplit,
    deadlineLabel: deadlineSummary(profile.deadline),
    schedule,
    today,
  });

  const [scheduleTab, setScheduleTab] = useState<ScheduleTab>('week');
  const [proofSample, setProofSample] = useState(false);
  const hasProof = proof.concepts.length > 0;

  return (
    <main className="page home" data-testid="home">
      <section className="home-hero">
        
        <div>
          <span className="eyebrow">{greetingForNow(new Date())} · {formatLongDate(today)}</span>
          <h1>
            {state.learnerName}, ready for {profile.skill}?
          </h1>
          <div className="badge-row">
            <span className="badge badge-sky" data-testid="domain-badge">{DOMAIN_LABEL[domain]}</span>
            <span className={`badge ${track === 'guided' ? 'badge-amber' : 'badge-leaf'}`} data-testid="track-badge">
              {TRACK_MODE_LABEL[track]}
            </span>
            <span className="badge badge-soft">{profile.level}</span>
            <span className="badge badge-soft">{deadlineSummary(profile.deadline)}</span>
          </div>
        </div>
        <div className="home-hero-actions">
          <button type="button" className="btn-3d btn-primary" data-testid="resume-cta" onClick={() => currentLevel && onResume(currentLevel.node.id)} disabled={!currentLevel}>
            <PlayCircle size={18} aria-hidden="true" /> {currentLevel ? 'Resume next lesson' : 'All levels mastered'}
          </button>
          <button type="button" className="btn-3d btn-void" onClick={() => onNavigate('/learn')}>
            Open Learn map <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* Today strip */}
      <section className="home-stats" aria-label="Today at a glance">
        <article className="card-3d stat-card stat-card-wide stat-card-today" data-testid="today-minutes">
          <div className="stat-head">
            <span className="stat-icon tone-bg-sky"><Clock size={18} aria-hidden="true" /></span>
            <span className="stat-label">Minutes today</span>
          </div>
          <div className="stat-big">
            {budget.done}
            <span> / {budget.goal} min</span>
          </div>
          <div className="progress-track" role="progressbar" aria-valuenow={budget.percent} aria-valuemin={0} aria-valuemax={100}>
            <span
              className={budget.percent >= 100 ? 'is-leaf' : 'is-sky'}
              style={{ transform: `scaleX(${Math.min(100, Math.max(0, budget.percent)) / 100})` }}
            />
          </div>
          <p className="stat-note">
            {budget.remaining > 0 ? `${budget.remaining} min left to hit today's goal` : 'Daily goal hit — anything extra is bonus.'}
          </p>
        </article>

        <article className="card-3d stat-card stat-card-streak">
          <div className="stat-head">
            <span className="stat-icon tone-bg-coral"><Flame size={18} aria-hidden="true" /></span>
            <span className="stat-label">Streak</span>
          </div>
          <div className="stat-big" data-testid="streak-value">
            {progress.streak}
            <span> day{progress.streak === 1 ? '' : 's'}</span>
          </div>
          <p className="stat-note">{progress.lastActiveDate ? `Last active ${formatShortDate(progress.lastActiveDate)}` : 'Log a session to start your streak.'}</p>
        </article>

        <article className="card-3d stat-card stat-card-mastery">
          <div className="stat-head">
            <span className="stat-icon tone-bg-leaf"><Trophy size={18} aria-hidden="true" /></span>
            <span className="stat-label">Mastery</span>
          </div>
          <div className="stat-big" data-testid="mastery-value">{overallPct}%</div>
          <div className="progress-track" role="progressbar" aria-valuenow={overallPct} aria-valuemin={0} aria-valuemax={100} aria-label="Overall mastery">
            <span
              className="is-mastery"
              style={{ transform: `scaleX(${Math.min(100, Math.max(0, overallPct)) / 100})` }}
            />
          </div>
          <p className="stat-note">{masteredCount} of {levels.length} levels mastered</p>
        </article>
      </section>

      {/* This week / Upcoming sessions */}
      <section className="card-3d home-week" aria-label="Schedule">
        
        <div className="section-head">
          <div>
            <h2>
              {scheduleTab === 'week' ? (
                <>
                  <CalendarDays size={18} aria-hidden="true" /> This week
                </>
              ) : (
                <>
                  <Clock size={18} aria-hidden="true" /> Upcoming sessions
                </>
              )}
            </h2>
            <p>
              {scheduleTab === 'week'
                ? pocket.intention
                : upNext.length > 0
                  ? `Next ${upNext.length} scheduled block${upNext.length === 1 ? '' : 's'} · ${profile.minutesPerSession} min per session`
                  : `Nothing scheduled before ${formatShortDate(schedule.endDate)}`}
            </p>
          </div>
          <button
            type="button"
            className="btn-3d btn-sm home-timetable-jump"
            data-testid="home-timetable-jump"
            onClick={() => onNavigate('/timetable')}
          >
            <CalendarDays size={15} aria-hidden="true" /> Full timetable <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="home-tabs" role="tablist" aria-label="Schedule views">
          <button
            type="button"
            role="tab"
            id="home-tab-week"
            className={`home-tab ${scheduleTab === 'week' ? 'is-active' : ''}`}
            aria-selected={scheduleTab === 'week'}
            aria-controls="home-schedule-panel"
            data-testid="home-tab-week"
            onClick={() => setScheduleTab('week')}
          >
            This week <span className="home-tab-count">{doneThisWeek}/7 done</span>
          </button>
          <button
            type="button"
            role="tab"
            id="home-tab-upcoming"
            className={`home-tab ${scheduleTab === 'upcoming' ? 'is-active' : ''}`}
            aria-selected={scheduleTab === 'upcoming'}
            aria-controls="home-schedule-panel"
            data-testid="home-tab-upcoming"
            onClick={() => setScheduleTab('upcoming')}
          >
            Upcoming sessions <span className="home-tab-count">{upNext.length}</span>
          </button>
        </div>

        <div
          id="home-schedule-panel"
          role="tabpanel"
          aria-labelledby={scheduleTab === 'week' ? 'home-tab-week' : 'home-tab-upcoming'}
          className="home-tab-panel"
        >
          {scheduleTab === 'week' ? (
            <>
              <div className="week-pills" data-testid="week-pills">
                {weekDays.map((day) => {
                  const status = day.session?.status ?? null;
                  return (
                    <button
                      key={day.label}
                      type="button"
                      className={`week-pill ${day.isToday ? 'is-today' : ''} ${day.active ? 'is-active-day' : 'is-off'} ${status ? `status-${status}` : ''}`}
                      data-testid={`week-pill-${day.index}`}
                      data-status={status ?? 'none'}
                      aria-label={`${day.label}: ${
                        day.session
                          ? `${day.session.startTime}, ${day.session.focus}, ${day.session.minutes} minutes, ${status ? STATUS_LABEL[status] : 'Scheduled'}`
                          : day.active
                            ? 'No session'
                            : 'Rest day'
                      } — open timetable`}
                      onClick={() => onNavigate('/timetable')}
                    >
                      <span className="week-pill-day">{day.label}</span>
                      <span className="week-pill-dot" aria-hidden="true">
                        {status === 'completed' || status === 'partial' ? <Check size={13} strokeWidth={3} /> : null}
                      </span>
                      <span className="week-pill-meta">
                        {day.session
                          ? `${day.session.startTime} · ${day.session.minutes}m`
                          : day.active
                            ? 'No session'
                            : 'Rest'}
                      </span>
                      <span className="week-pill-status">{status ? STATUS_LABEL[status] : day.isToday ? 'Today' : day.active ? 'Scheduled' : 'Rest'}</span>
                    </button>
                  );
                })}
              </div>
              <p className="home-today-focus">
                <Target size={15} aria-hidden="true" /> Today’s focus:{' '}
                <strong>{todayFocus ? `${todayFocus.focus} · ${todayFocus.minutes} min${todayFocus.intensity === 'deload' ? ' · Deload' : ''}` : 'Rest day — recover or do a Rusty Check.'}</strong>
              </p>
            </>
          ) : upNext.length > 0 ? (
            <>
              <ol className="upcoming-tab-list" data-testid="upcoming-sessions">
                {upNext.map((session) => (
                  <li
                    key={session.id}
                    className={`upcoming-tab-row ${session.date === today ? 'is-today' : ''}`}
                    data-testid={`upcoming-session-${session.id}`}
                  >
                    <span className="upcoming-tab-date">
                      <strong>{session.date === today ? 'Today' : formatShortDate(session.date)}</strong>
                      <span>{session.startTime}</span>
                    </span>
                    <span className="upcoming-tab-focus">
                      <strong>{session.focus}</strong>
                      <span>
                        {session.minutes} min
                        {session.intensity === 'deload' ? ' · deload (−25%)' : ''}
                      </span>
                    </span>
                    <span className="upcoming-tab-tags">
                      {session.intensity === 'deload' ? <em className="badge badge-amber">Deload</em> : null}
                      {session.status === 'partial' ? <em className="badge badge-sky">Partial</em> : null}
                      {session.date === today ? <em className="badge badge-amber">Next up</em> : null}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="home-today-focus">
                <Target size={15} aria-hidden="true" /> Real session minutes:{' '}
                <strong>
                  {profile.minutesPerSession} min budget{upNext.some((session) => session.intensity === 'deload') ? ' · deload blocks run at 75%' : ''}
                </strong>
              </p>
            </>
          ) : (
            <p className="stat-note">
              No upcoming sessions before {formatShortDate(schedule.endDate)} — open the timetable to reschedule missed
              sessions or adjust your active days.
            </p>
          )}
        </div>
      </section>

      <div className="home-grid">
        {/* Feasibility Gate status */}
        <section className={`card-3d home-card gate-card gate-${feasibility.status}`} data-testid="home-feasibility">
          <h2>
            {feasibility.status === 'feasible' ? <ShieldCheck size={18} aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
            Feasibility Gate
          </h2>
          <p className="gate-pill" data-testid="home-gate-status" data-status={feasibility.status}>
            {feasibilityLabel(feasibility.status)}
          </p>
          <div className="mini-metrics">
            <div><span>Available</span><strong>{feasibility.availableMinutes} min</strong></div>
            <div><span>Demand</span><strong>{feasibility.demandMinutes} min</strong></div>
            <div><span>Coverage</span><strong>{Math.round(feasibility.ratio * 100)}%</strong></div>
          </div>
          <p className="stat-note">
            {feasibility.availableSessions} sessions before {formatShortDate(profile.deadline.targetDate)} · {feasibility.activeDaysPerWeek} active days/week ·{' '}
            {profile.scope === 'core' ? 'core scope' : 'full scope'} ·{' '}
            {feasibility.deficitDays > 0
              ? `${feasibility.deficitDays} day${feasibility.deficitDays === 1 ? '' : 's'} in deficit`
              : `${feasibility.spareDays} spare day${feasibility.spareDays === 1 ? '' : 's'}`}
            .
          </p>
          <button type="button" className="btn-3d btn-ghost btn-sm" onClick={() => onNavigate('/settings')}>
            Adjust plan in Settings
          </button>
        </section>

        {/* Rusty Check */}
        <section className="card-3d home-card" data-testid="rusty-card">
          <h2><Sparkles size={18} aria-hidden="true" /> Rusty Check</h2>
          {dueRusty.length > 0 ? (
            <>
              <p className="rusty-count" data-testid="rusty-due-count">
                {dueRusty.length} missed concept{dueRusty.length === 1 ? '' : 's'} due today
              </p>
              <p className="stat-note">
                “{dueRusty[0]!.concept}” — from {dueRusty[0]!.lessonTitle}. Spaced reviews are also injected at the start of your next lesson.
              </p>
              <button type="button" className="btn-3d btn-sky btn-sm" data-testid="rusty-check-trigger" onClick={onStartRusty}>
                <RefreshCw size={15} aria-hidden="true" /> Start Rusty Check
              </button>
            </>
          ) : (
            <>
              <p className="rusty-count">Queue clear</p>
              <p className="stat-note">
                Missed concepts land here automatically and come back on a Leitner schedule (1 → 2 → 4 → 8 → 16 days) until resolved.
              </p>
            </>
          )}
        </section>

        {/* Resume / next up */}
        <section className="card-3d home-card" data-testid="next-up-card">
          <h2><PlayCircle size={18} aria-hidden="true" /> Up next</h2>
          {currentLevel ? (
            <div className="next-lesson">
              <span className="next-lesson-level">Level {currentLevel.number}</span>
              <strong>{currentLevel.node.title}</strong>
              <span className="stat-note">
                {currentLevel.branch.title} · {learnStateFor(stateMap[currentLevel.node.id])}
              </span>
              <button type="button" className="btn-3d btn-primary btn-sm" onClick={() => onResume(currentLevel.node.id)}>
                Resume lesson <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <p className="stat-note">Every level is mastered — revisit any lesson from the Learn map to keep it fresh.</p>
          )}
        </section>

        {/* Proof of Work */}
        <section className="card-3d home-card proof-card" data-testid="proof-card">
          <div className="section-head">
            <h2><Target size={18} aria-hidden="true" /> Proof-of-Work</h2>
            <div className="proof-actions">
              <button type="button" className="btn-3d btn-void btn-sm" data-testid="proof-copy" onClick={onCopyProof}>
                <Copy size={14} aria-hidden="true" /> {proofCopied ? 'Copied!' : 'Copy'}
              </button>
              <button type="button" className="btn-3d btn-void btn-sm" data-testid="proof-export" onClick={onExportProof}>
                <Download size={14} aria-hidden="true" /> Export
              </button>
            </div>
          </div>

          <div className="proof-summary" data-testid="proof-summary" aria-label="Last 7 days summary">
            <div>
              <span>Sessions · 7d</span>
              <strong>{proof.sessions}</strong>
            </div>
            <div>
              <span>Focused minutes</span>
              <strong>{proof.minutes}</strong>
            </div>
            <div>
              <span>Mistakes fixed</span>
              <strong>{proof.mistakesFixed.length}</strong>
            </div>
            <div>
              <span>Open Rusty</span>
              <strong>{proof.openRustyChecks}</strong>
            </div>
          </div>

          {hasProof ? (
            <>
              <ul className="proof-concepts">
                {proof.concepts.map((concept) => (
                  <li key={concept.nodeId}>
                    <strong>{concept.title}</strong>
                    <span>
                      {concept.before}% → {concept.after}%{concept.mastered ? ' · mastered' : ''}
                    </span>
                  </li>
                ))}
              </ul>
              {domain === 'gym' || proof.gymLoad.delta !== 0 || domain === 'guitar' || proof.guitarBpm.delta !== 0 ? (
                <div className="proof-deltas">
                  {domain === 'gym' || proof.gymLoad.delta !== 0 ? (
                    <span>
                      Gym load <strong>{proof.gymLoad.current} kg</strong> ({proof.gymLoad.delta >= 0 ? '+' : ''}{proof.gymLoad.delta})
                    </span>
                  ) : null}
                  {domain === 'guitar' || proof.guitarBpm.delta !== 0 ? (
                    <span>
                      Guitar tempo <strong>{proof.guitarBpm.current} BPM</strong> ({proof.guitarBpm.delta >= 0 ? '+' : ''}{proof.guitarBpm.delta})
                    </span>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <div className="proof-empty">
              <p className="stat-note">
                No sessions in the last 7 days yet. Finish one session and your concepts, deltas and fixed mistakes land on
                this card.
              </p>
              <button
                type="button"
                className="btn-3d btn-void btn-sm"
                data-testid="proof-sample-toggle"
                aria-expanded={proofSample}
                aria-controls="proof-sample"
                onClick={() => setProofSample((value) => !value)}
              >
                {proofSample ? 'Hide sample preview' : 'Preview sample card'}
              </button>
              {proofSample ? (
                <div className="proof-sample" id="proof-sample" data-testid="proof-sample">
                  <span className="badge badge-amber">Sample preview · not your data</span>
                  <ul className="proof-concepts">
                    <li>
                      <strong>{currentLevel?.node.title ?? 'First lesson'} (sample)</strong>
                      <span>0% → 84% · mastered</span>
                    </li>
                    <li>
                      <strong>Retry-pass recovery (sample)</strong>
                      <span>1 mistake fixed</span>
                    </li>
                  </ul>
                  <div className="proof-deltas">
                    <span>
                      Focused minutes <strong>{profile.minutesPerSession}</strong>
                    </span>
                    <span>
                      Mastered <strong>1</strong>
                    </span>
                    <span>
                      Open Rusty <strong>0</strong>
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
