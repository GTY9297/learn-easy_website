import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  Clock,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import {
  ACTIVE_DAY_LABELS,
  DEADLINE_CHOICES,
  GOALS,
  LEVELS,
  SCOPE_MODES,
  type AppState,
  type Deadline,
  type DeadlineChoice,
  type GenerationError,
  type Goal,
  type LearningTree,
  type Level,
  type Profile,
  type ScopeMode,
  type TimeOfDay,
  type TreeInput,
  type TreeMeta,
} from '../types';
import { generateLearningTree } from '../lib/ai';
import { MAX_SESSION_MINUTES, MIN_SESSION_MINUTES, normalizeActiveDaysPerWeek, normalizeScope, roadmapPlan } from '../lib/curriculum';
import { addDaysISO, formatLongDate, todayISO } from '../lib/date';
import { createDeadline, formatDeadlineDate } from '../lib/deadline';
import { TIME_OF_DAY_OPTIONS, detectSkillDomain } from '../lib/domain';
import { assessFeasibility, cleanActiveDays, feasibilityLabel, type FeasibilityFixId } from '../lib/feasibility';
import { treeInputFrom } from '../lib/input';
import { retryBannerCopy } from '../lib/status';
import { proTips, treeLoadingStages } from '../lib/tips';
import { TREE_CONSTRAINTS } from '../types';

export interface OnboardingResult {
  profile: Profile;
  learnerName: string;
  constraints: string[];
  tree: LearningTree;
  treeMeta: TreeMeta;
}

interface OnboardingProps {
  initial: AppState | null;
  editing: boolean;
  onComplete: (result: OnboardingResult) => void;
  onCancel?: () => void;
}

type StepId = 'basics' | 'level' | 'goal' | 'budget' | 'deadline' | 'gate';
const STEPS: Array<{ id: StepId; label: string }> = [
  { id: 'basics', label: 'Skill' },
  { id: 'level', label: 'Level' },
  { id: 'goal', label: 'Goal' },
  { id: 'budget', label: 'Time budget' },
  { id: 'deadline', label: 'Deadline' },
  { id: 'gate', label: 'Feasibility Gate' },
];

const DEFAULT_DAYS = [0, 2, 4];

function clampMinutes(value: number): number {
  if (!Number.isFinite(value)) return MIN_SESSION_MINUTES;
  return Math.min(MAX_SESSION_MINUTES, Math.max(MIN_SESSION_MINUTES, Math.round(value)));
}

/** Debounce a rapidly changing value (Mon–Sun picks, duration) before recalculating the gate. */
function useDebouncedValue<T>(value: T, delay = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function resolveDeadline(choice: DeadlineChoice, customMonths: number | null, customDate: string, now: Date): Deadline {
  if (choice === 'custom') {
    if (customMonths && Number.isInteger(customMonths) && customMonths >= 1 && customMonths <= 36) {
      return createDeadline({ choice: 'custom', customMonths }, now);
    }
    const fallback = addDaysISO(todayISO(now), 30);
    return createDeadline({ choice: 'custom', targetDate: /^\d{4}-\d{2}-\d{2}$/.test(customDate) ? customDate : fallback }, now);
  }
  return createDeadline({ choice }, now);
}

export function Onboarding({ initial, editing, onComplete, onCancel }: OnboardingProps) {
  const now = useMemo(() => {
    const base = new Date();
    return base;
  }, []);
  const today = todayISO(now);

  const [stepIndex, setStepIndex] = useState(0);
  const [name, setName] = useState(initial?.learnerName ?? '');
  const [skill, setSkill] = useState(initial?.profile.skill ?? '');
  const [level, setLevel] = useState<Level>(initial?.profile.level ?? 'New to it');
  const [goal, setGoal] = useState<Goal>(initial?.profile.goal ?? 'Build a habit');
  const [constraints, setConstraints] = useState<string[]>(initial?.constraints ?? []);
  const [minutes, setMinutes] = useState<number>(initial?.profile.minutesPerSession ?? 20);
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>(initial?.profile.timeOfDay ?? 'evening');
  const [activeDays, setActiveDays] = useState<number[]>(initial?.profile.activeDays ?? DEFAULT_DAYS);
  const [deadlineChoice, setDeadlineChoice] = useState<DeadlineChoice>(initial?.profile.deadline.choice ?? '6 months');
  const [customMonths, setCustomMonths] = useState<number | null>(
    initial?.profile.deadline.choice === 'custom' && initial.profile.deadline.customMonths
      ? initial.profile.deadline.customMonths
      : null,
  );
  const [customDate, setCustomDate] = useState<string>(
    initial?.profile.deadline.choice === 'custom' && !initial.profile.deadline.customMonths ? initial.profile.deadline.targetDate : '',
  );
  const [scope, setScope] = useState<ScopeMode>(initial?.profile.scope ?? 'full');
  const [touchedBudget, setTouchedBudget] = useState(false);

  // Generation phase
  const [phase, setPhase] = useState<'form' | 'generating' | 'error'>('form');
  const [treeError, setTreeError] = useState<GenerationError | null>(null);
  const [stageIndex, setStageIndex] = useState(0);
  const [tipIndex, setTipIndex] = useState(0);
  const [pendingInput, setPendingInput] = useState<TreeInput | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (phase !== 'generating') return;
    const timer = window.setInterval(() => {
      setStageIndex((value) => (value + 1) % Math.max(1, treeLoadingStages(skill || 'your skill').length));
      setTipIndex((value) => value + 1);
    }, 1600);
    return () => window.clearInterval(timer);
  }, [phase, skill]);

  const hasSkill = skill.trim().length >= 2;
  const cleanDays = cleanActiveDays(activeDays);
  const daysValid = cleanDays.length > 0;
  const minutesValid = Number.isFinite(minutes) && minutes >= MIN_SESSION_MINUTES && minutes <= MAX_SESSION_MINUTES;
  const deadline = useMemo(
    () => resolveDeadline(deadlineChoice, customMonths, customDate, now),
    [deadlineChoice, customMonths, customDate, now],
  );
  const deadlineInPast = deadline.targetDate <= today;
  // Debounced Feasibility Gate: Mon–Sun and duration changes recalculate after
  // a short pause so dragging the slider or tapping days does not thrash.
  const clampedMinutes = clampMinutes(minutes);
  const dayKey = cleanDays.join(',');
  const debouncedDayKey = useDebouncedValue(dayKey, 220);
  const debouncedMinutes = useDebouncedValue(clampedMinutes, 220);
  const debouncedDays = useMemo(
    () => debouncedDayKey.split(',').filter(Boolean).map((value) => Number(value)),
    [debouncedDayKey],
  );
  const gateRecalculating = debouncedDayKey !== dayKey || debouncedMinutes !== clampedMinutes;
  const feasibility = useMemo(
    () =>
      assessFeasibility({
        targetDate: deadline.targetDate,
        minutesPerSession: debouncedMinutes,
        activeDays: debouncedDays,
        level,
        scope,
        now,
      }),
    [deadline.targetDate, debouncedMinutes, debouncedDays, level, scope, now],
  );

  const step = STEPS[stepIndex]!.id;
  const canGoNext =
    step === 'basics'
      ? hasSkill
      : step === 'budget'
        ? daysValid && minutesValid
        : step === 'deadline'
          ? !deadlineInPast
          : true;

  const nextDisabledReason =
    step === 'basics' && !hasSkill
      ? 'Enter a skill (at least 2 characters) to continue.'
      : step === 'budget' && !daysValid
        ? 'Pick at least one active day so sessions can be scheduled.'
        : step === 'budget' && !minutesValid
          ? `Session length must be between ${MIN_SESSION_MINUTES} and ${MAX_SESSION_MINUTES} minutes.`
          : step === 'deadline' && deadlineInPast
            ? 'Pick a deadline in the future.'
            : '';

  function toggleConstraint(value: string) {
    setConstraints((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : current.length >= 2 ? current : [...current, value],
    );
  }

  function toggleDay(day: number) {
    setTouchedBudget(true);
    setActiveDays((current) => (current.includes(day) ? current.filter((d) => d !== day) : cleanActiveDays([...current, day])));
  }

  function applyFix(id: FeasibilityFixId) {
    const fix = feasibility.fixes.find((item) => item.id === id);
    if (!fix) return;
    if (fix.patch.targetDate) {
      setDeadlineChoice('custom');
      setCustomMonths(null);
      setCustomDate(fix.patch.targetDate);
    }
    if (fix.patch.minutesPerSession) setMinutes(clampMinutes(fix.patch.minutesPerSession));
    if (fix.patch.scope) setScope(fix.patch.scope);
  }

  /** 1-click rebalance: apply the strongest available fix (extend deadline first). */
  function rebalancePlan() {
    const fix = feasibility.fixes.find((item) => item.id === 'extend-deadline') ?? feasibility.fixes[0];
    if (!fix) return;
    applyFix(fix.id);
  }

  function buildProfile(): Profile {
    return {
      skill: skill.trim().slice(0, 60),
      level,
      goal,
      deadline,
      minutesPerSession: clampMinutes(minutes),
      timeOfDay,
      activeDays: cleanDays,
      activeDaysPerWeek: normalizeActiveDaysPerWeek(cleanDays.length),
      scope: normalizeScope(scope),
    };
  }

  async function runGeneration(input: TreeInput, mode: 'live' | 'fallback' | 'retry') {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPendingInput(input);
    setPhase('generating');
    setTreeError(null);
    setStageIndex(0);
    const result = await generateLearningTree(input, {
      signal: controller.signal,
      ...(mode === 'fallback' ? { fallback: true, forceRefresh: true } : {}),
      ...(mode === 'retry' ? { forceRefresh: true } : {}),
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      return { ok: false as const, error: { code: 'server-error', reason: 'Unexpected error while generating the roadmap.', status: 500 } };
    });
    if (!result || !mountedRef.current || controller.signal.aborted) return;
    if (result.ok) {
      const profile = buildProfile();
      onComplete({
        profile,
        learnerName: name.trim().slice(0, 24) || 'Learner',
        constraints: constraints.slice(0, 2),
        tree: result.tree,
        treeMeta: { source: result.source, cached: result.cached },
      });
      return;
    }
    setTreeError(result.error);
    setPhase('error');
  }

  function handleSubmit() {
    if (feasibility.status === 'impossible' || !hasSkill || !daysValid) return;
    const profile = buildProfile();
    const input = treeInputFrom(profile, name.trim() || 'Learner', constraints);
    void runGeneration(input, 'live');
  }

  /* ---------- Generation / error screens ---------- */

  if (phase !== 'form') {
    const stages = treeLoadingStages(skill || 'your skill', deadlineInputLabel(deadline));
    const tips = proTips({ skill: skill || 'your skill', goal, level, deadline: deadlineInputLabel(deadline), constraints });
    const banner = retryBannerCopy(treeError);
    return (
      <main className="onboarding-shell" data-testid="onboarding-generating">
        <div className="card-3d onboarding-gen">
          {phase === 'generating' ? (
            <>
              <div className="gen-orb" aria-hidden="true">
                <Loader2 size={30} className="spin" />
              </div>
              <h1>Charting your {skill.trim() || 'skill'} roadmap…</h1>
              <p className="gen-sub">
                One bounded roadmap scaled to {clampMinutes(minutes)} min/session, {cleanDays.length} active day
                {cleanDays.length === 1 ? '' : 's'}/week, by {formatDeadlineDate(deadline.targetDate)}.
              </p>
              <ul className="gen-stages" aria-live="polite">
                {stages.map((stage, index) => (
                  <li key={stage} className={index < stageIndex ? 'is-done' : index === stageIndex ? 'is-active' : ''}>
                    {index < stageIndex ? <Check size={14} aria-hidden="true" /> : <span className="gen-dot" aria-hidden="true" />}
                    {stage}
                  </li>
                ))}
              </ul>
              <p className="gen-tip">
                <Sparkles size={14} aria-hidden="true" /> {tips[tipIndex % tips.length]}
              </p>
            </>
          ) : (
            <>
              <div className="banner-error" role="alert" data-testid="tree-error-banner">
                <AlertTriangle size={22} aria-hidden="true" />
                <div>
                  <strong>{banner.title}</strong>
                  <p>{banner.detail}</p>
                  {treeError ? (
                    <code className="banner-code">
                      {treeError.code}
                      {treeError.status ? ` · HTTP ${treeError.status}` : ''}
                    </code>
                  ) : null}
                </div>
              </div>
              <p className="gen-sub">
                Your profile is saved locally in this tab only. Nothing was generated yet — choose how to continue.
              </p>
              <div className="gen-actions">
                <button
                  type="button"
                  className="btn-3d btn-primary"
                  data-testid="retry-live"
                  onClick={() => pendingInput && void runGeneration(pendingInput, 'retry')}
                >
                  <RefreshCw size={16} aria-hidden="true" /> Retry live AI
                </button>
                <button
                  type="button"
                  className="btn-3d btn-void"
                  data-testid="demo-fallback"
                  onClick={() => pendingInput && void runGeneration(pendingInput, 'fallback')}
                >
                  <Wand2 size={16} aria-hidden="true" /> Demo Fallback
                </button>
                <button type="button" className="btn-3d btn-ghost" onClick={() => setPhase('form')}>
                  Back to edit
                </button>
              </div>
              <p className="gen-fine">
                Demo Fallback uses a deterministic, locally-built roadmap for this exact profile — clearly labelled
                everywhere it appears and never substituted silently.
              </p>
            </>
          )}
        </div>
      </main>
    );
  }

  const domain = detectSkillDomain(skill);
  const planPreview = roadmapPlan(
    treeInputFrom(buildProfile(), name.trim() || 'Learner', constraints),
    now,
  );

  /* ---------- Form steps ---------- */

  return (
    <main className="onboarding-shell" data-testid="onboarding">
      <div className="onboarding-top no-print">
        <div>
          <span className="eyebrow">{editing ? 'Edit your plan' : 'Set up your plan'}</span>
          <h1>{editing ? 'Refresh your study plan' : 'Five quick choices, then a plan that fits real life'}</h1>
        </div>
        {onCancel ? (
          <button type="button" className="btn-3d btn-ghost btn-sm" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>

      <ol className="stepper no-print" aria-label="Onboarding steps">
        {STEPS.map((item, index) => (
          <li
            key={item.id}
            className={`stepper-item ${index === stepIndex ? 'is-active' : ''} ${index < stepIndex ? 'is-done' : ''}`}
            aria-current={index === stepIndex ? 'step' : undefined}
          >
            <span className="stepper-num">{index < stepIndex ? <Check size={12} aria-hidden="true" /> : index + 1}</span>
            <span className="stepper-label">{item.label}</span>
          </li>
        ))}
      </ol>

      <section className="card-3d onboarding-card">
        {step === 'basics' ? (
          <div className="onb-step" data-testid="step-basics">
            <h2>What do you want to master?</h2>
            <p className="onb-hint">
              Choose a learning goal — Python, chess tactics, strength training, guitar. The skill name also picks your
              execution mode (we detected: <strong>{domainLabel(domain)}</strong>).
            </p>
            <label className="field">
              <span>Your name (optional)</span>
              <input
                className="input-field"
                data-testid="name-input"
                value={name}
                maxLength={24}
                placeholder="Learner"
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Skill</span>
              <input
                className="input-field"
                data-testid="skill-input"
                value={skill}
                maxLength={60}
                placeholder="e.g. Python, Chess tactics, Strength training, Guitar"
                onChange={(event) => setSkill(event.target.value)}
                autoFocus
              />
            </label>
            <div className="onb-try">
              <span>Try:</span>
              {['Python', 'Chess tactics', 'Strength training', 'Guitar'].map((example) => (
                <button key={example} type="button" className="pill-btn" onClick={() => setSkill(example)}>
                  {example}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {step === 'level' ? (
          <div className="onb-step" data-testid="step-level">
            <h2>Where are you starting from?</h2>
            <p className="onb-hint">Your level sets both lesson depth and the practice minutes the Feasibility Gate checks against.</p>
            <div className="option-grid">
              {LEVELS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`option-card ${level === option ? 'is-selected' : ''}`}
                  data-testid={`level-option-${option}`}
                  aria-pressed={level === option}
                  onClick={() => setLevel(option)}
                >
                  <strong>{option}</strong>
                  <span>{LEVEL_BLURB[option]}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {step === 'goal' ? (
          <div className="onb-step" data-testid="step-goal">
            <h2>What outcome matters most?</h2>
            <div className="chip-grid">
              {GOALS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`chip ${goal === option ? 'is-selected' : ''}`}
                  data-testid={`goal-option-${option}`}
                  aria-pressed={goal === option}
                  onClick={() => setGoal(option)}
                >
                  {option}
                </button>
              ))}
            </div>
            <h3 className="onb-subhead">Any constraints? (optional, up to 2)</h3>
            <div className="chip-grid">
              {TREE_CONSTRAINTS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`chip ${constraints.includes(option) ? 'is-selected' : ''}`}
                  data-testid={`constraint-option-${option}`}
                  aria-pressed={constraints.includes(option)}
                  onClick={() => toggleConstraint(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {step === 'budget' ? (
          <div className="onb-step" data-testid="step-budget">
            <h2>When and how long will you practise?</h2>
            <div className="field">
              <span>
                Minutes per focused session: <strong className="tone-leaf">{minutes} min</strong>
              </span>
              <input
                type="range"
                min={MIN_SESSION_MINUTES}
                max={MAX_SESSION_MINUTES}
                step={5}
                value={clampMinutes(minutes)}
                aria-label="Minutes per session"
                onChange={(event) => setMinutes(clampMinutes(Number(event.target.value)))}
              />
              <div className="minutes-row">
                <input
                  className="input-field minutes-input"
                  type="number"
                  data-testid="minutes-input"
                  min={MIN_SESSION_MINUTES}
                  max={MAX_SESSION_MINUTES}
                  value={minutes}
                  onChange={(event) => setMinutes(Number(event.target.value))}
                  onBlur={() => setMinutes((value) => clampMinutes(value))}
                />
                <div className="minutes-presets" role="group" aria-label="Session duration presets">
                  {[10, 15, 25, 45].map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={`pill-btn minutes-preset ${minutes === value ? 'is-selected' : ''}`}
                      data-testid={`minutes-preset-${value}`}
                      aria-pressed={minutes === value}
                      onClick={() => setMinutes(value)}
                    >
                      {value}m
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="field">
              <span>Daily anchor (implementation intention + calendar time)</span>
              <div className="option-grid option-grid-4">
                {TIME_OF_DAY_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`option-card option-card-sm ${timeOfDay === option.id ? 'is-selected' : ''}`}
                    data-testid={`time-anchor-${option.id}`}
                    aria-pressed={timeOfDay === option.id}
                    onClick={() => setTimeOfDay(option.id)}
                  >
                    <strong>
                      {option.label} · {option.clock}
                    </strong>
                    <span>{option.blurb}</span>
                  </button>
                ))}
              </div>
              <p className="onb-hint">
                <Clock size={14} aria-hidden="true" /> After {TIME_OF_DAY_OPTIONS.find((o) => o.id === timeOfDay)?.anchor}, you
                will practise {skill.trim() || 'your skill'} for {clampMinutes(minutes)} minutes.
              </p>
            </div>

            <div className="field">
              <span>
                Active days <small>({cleanDays.length}× per week — never zero)</small>
              </span>
              <div className="day-chips" role="group" aria-label="Active days Monday to Sunday">
                {ACTIVE_DAY_LABELS.map((label, day) => {
                  const selected = activeDays.includes(day);
                  return (
                    <button
                      key={label}
                      type="button"
                      className={`day-chip ${selected ? 'is-selected' : ''}`}
                      data-testid={`day-chip-${day}`}
                      aria-pressed={selected}
                      onClick={() => toggleDay(day)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              {touchedBudget && !daysValid ? (
                <p className="field-error" role="alert" data-testid="days-error">
                  Pick at least one active day — a schedule with zero days can never be built.
                </p>
              ) : null}
            </div>
            <div className="badge-row budget-ceiling-row">
              <span className="badge badge-amber" data-testid="budget-ceiling">
                Expected Ceiling: {planPreview.budgetHours} budgeted hours
              </span>
              <span className="badge badge-sky">{planPreview.questionsPerLesson} checks per lesson</span>
              <span className="badge badge-soft">{planPreview.targetLevels} quests · {planPreview.biomeCount} biomes</span>
            </div>
            <p className="onb-preview">
              Dynamic budget preview: <strong>{planPreview.questionsPerLesson} checks per lesson</strong> (33% teach · 67% practice) ·{' '}
              {planPreview.depthLabel} · {planPreview.scope === 'core' ? 'Core essentials scope' : 'Full scope'} · Expected Ceiling{' '}
              <strong>{planPreview.budgetHours} h</strong>.
            </p>
            <div className={`budget-gate gate-${feasibility.status}`} data-testid="budget-gate" data-status={feasibility.status}>
              <span>
                Live gate: <strong>{feasibilityLabel(feasibility.status)}</strong> · {feasibility.availableMinutes}/{feasibility.demandMinutes} min
                {feasibility.deficitDays > 0 ? ` · ${feasibility.deficitDays} day${feasibility.deficitDays === 1 ? '' : 's'} short` : ` · ${feasibility.spareDays} spare day${feasibility.spareDays === 1 ? '' : 's'}`}
              </span>
              {gateRecalculating ? <span className="gate-recalc" data-testid="gate-recalculating">Recalculating…</span> : null}
              {feasibility.status !== 'feasible' && feasibility.fixes.length > 0 ? (
                <button type="button" className="btn-3d btn-sky btn-sm" data-testid="budget-rebalance" onClick={rebalancePlan}>
                  <RefreshCw size={13} aria-hidden="true" /> Rebalance (1 click)
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {step === 'deadline' ? (
          <div className="onb-step" data-testid="step-deadline">
            <h2>What is your deadline?</h2>
            <div className="chip-grid">
              {DEADLINE_CHOICES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className={`chip ${deadlineChoice === choice ? 'is-selected' : ''}`}
                  data-testid={`deadline-option-${choice}`}
                  aria-pressed={deadlineChoice === choice}
                  onClick={() => setDeadlineChoice(choice)}
                >
                  {choice === 'custom' ? 'Custom' : choice}
                </button>
              ))}
            </div>
            {deadlineChoice === 'custom' ? (
              <div className="custom-deadline">
                <label className="field">
                  <span>Target date</span>
                  <input
                    type="date"
                    className="input-field"
                    data-testid="custom-date-input"
                    min={addDaysISO(today, 1)}
                    value={customDate}
                    onChange={(event) => {
                      setCustomMonths(null);
                      setCustomDate(event.target.value);
                    }}
                  />
                </label>
                <label className="field">
                  <span>…or number of months (1–36)</span>
                  <input
                    type="number"
                    className="input-field"
                    min={1}
                    max={36}
                    value={customMonths ?? ''}
                    placeholder="e.g. 3"
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setCustomMonths(Number.isFinite(value) && value > 0 ? Math.min(36, Math.round(value)) : null);
                    }}
                  />
                </label>
              </div>
            ) : null}
            <div className="deadline-summary card-soft">
              <CalendarClock size={18} aria-hidden="true" />
              <div>
                <strong>Target finish: {formatLongDate(deadline.targetDate)}</strong>
                <span>
                  {deadlineInPast
                    ? 'That date has already passed — pick a future date.'
                    : `${Math.max(0, feasibility.remainingDays)} days from today · ${feasibility.availableSessions} sessions on your active days.`}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {step === 'gate' ? (
          <div className="onb-step" data-testid="step-gate">
            <h2>Pre-Flight Feasibility Gate</h2>
            <p className="onb-hint">
              We compare the minutes you actually have before {formatLongDate(deadline.targetDate)} with the practice
              demand of your scope. Impossible plans are refused until you apply a fix.
            </p>
            <div className={`gate-status gate-${feasibility.status}`} data-testid="gate-status" data-status={feasibility.status}>
              <div className="gate-status-head">
                {feasibility.status === 'feasible' ? (
                  <ShieldCheck size={22} aria-hidden="true" />
                ) : (
                  <AlertTriangle size={22} aria-hidden="true" />
                )}
                <strong>{feasibilityLabel(feasibility.status)}</strong>
              </div>
              <div className="gate-metrics">
                <div>
                  <span>Available</span>
                  <strong>{feasibility.availableMinutes} min</strong>
                  <small>
                    {feasibility.availableSessions} sessions × {clampMinutes(minutes)} min
                  </small>
                </div>
                <div>
                  <span>Demand</span>
                  <strong>{feasibility.demandMinutes} min</strong>
                  <small>
                    {level} · {scope === 'core' ? 'core essentials (55%)' : 'full scope'}
                  </small>
                </div>
                <div>
                  <span>Coverage</span>
                  <strong>{Math.round(feasibility.ratio * 100)}%</strong>
                  <small>{feasibility.activeDaysPerWeek} active days/week</small>
                </div>
              </div>
              <p className="gate-slack" data-testid="gate-slack">
                {feasibility.deficitDays > 0
                  ? `Deficit: ${feasibility.deficitDays} day${feasibility.deficitDays === 1 ? '' : 's'} short of your deadline at this pace (${feasibility.neededSessions} sessions needed, ${feasibility.availableSessions} available).`
                  : `Spare buffer: ${feasibility.spareDays} day${feasibility.spareDays === 1 ? '' : 's'} before your deadline at this pace (${feasibility.neededSessions} sessions needed, ${feasibility.availableSessions} available).`}
              </p>
              {gateRecalculating ? <p className="gate-recalc" data-testid="gate-recalculating">Recalculating…</p> : null}
              {feasibility.status !== 'feasible' && feasibility.fixes.length > 0 ? (
                <button type="button" className="btn-3d btn-sky btn-sm gate-rebalance" data-testid="gate-rebalance" onClick={rebalancePlan}>
                  <RefreshCw size={14} aria-hidden="true" /> Rebalance plan (1 click)
                </button>
              ) : null}
            </div>

            {feasibility.status !== 'feasible' ? (
              <div className="gate-fixes" data-testid="gate-fixes">
                <h3>{feasibility.status === 'impossible' ? 'Fix one of these to unlock your plan' : 'Tight plan — consider one of these fixes'}</h3>
                {feasibility.fixes.length === 0 ? (
                  <p className="onb-hint">No automatic fix fits yet — extend the deadline or raise minutes manually on the previous steps.</p>
                ) : (
                  <ul>
                    {feasibility.fixes.map((fix) => (
                      <li key={fix.id}>
                        <button
                          type="button"
                          className="btn-3d btn-void btn-sm"
                          data-testid={`fix-${fix.id}`}
                          onClick={() => applyFix(fix.id)}
                        >
                          {fix.label}
                        </button>
                        <span>{fix.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}

            <div className="gate-summary">
              <span className="badge badge-sky">{planPreview.questionsPerLesson} checks/lesson</span>
              <span className="badge badge-grape">{planPreview.targetLevels} levels · {planPreview.branchCount} branches</span>
              <span className="badge badge-leaf">{planPreview.biomeCount} biome{planPreview.biomeCount === 1 ? '' : 's'}</span>
              <span className="badge badge-soft">{SCOPE_MODES.includes(scope) ? (scope === 'core' ? 'Core scope' : 'Full scope') : scope}</span>
              <span className="badge badge-amber" data-testid="expected-ceiling">Expected Ceiling: {planPreview.budgetHours} h</span>
              <span className="badge badge-soft" data-testid="quest-floor">
                {planPreview.questFloor} daily quests · 1:1 floor for {planPreview.totalActiveDays} active days
              </span>
            </div>
            {feasibility.status === 'impossible' ? (
              <p className="field-error" role="alert" data-testid="gate-blocked">
                This plan is impossible at your current pace, so it cannot be generated. Apply a fix above to continue.
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      <div className="onboarding-actions no-print">
        <button
          type="button"
          className="btn-3d btn-ghost"
          data-testid="onboarding-back"
          disabled={stepIndex === 0}
          onClick={() => setStepIndex((value) => Math.max(0, value - 1))}
        >
          <ArrowLeft size={16} aria-hidden="true" /> Back
        </button>
        <span className="onb-progress" data-testid="onboarding-progress">
          Step {stepIndex + 1} of {STEPS.length}
        </span>
        {step !== 'gate' ? (
          <button
            type="button"
            className="btn-3d btn-primary"
            data-testid="onboarding-next"
            disabled={!canGoNext}
            onClick={() => setStepIndex((value) => Math.min(STEPS.length - 1, value + 1))}
          >
            Next <ArrowRight size={16} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="btn-3d btn-primary"
            data-testid="onboarding-submit"
            disabled={feasibility.status === 'impossible' || !hasSkill || !daysValid}
            onClick={handleSubmit}
          >
            <Sparkles size={16} aria-hidden="true" /> Generate my roadmap
          </button>
        )}
      </div>
      {nextDisabledReason ? (
        <p className="onb-block-reason" role="status" data-testid="onb-next-reason">
          {nextDisabledReason}
        </p>
      ) : null}
    </main>
  );
}

const LEVEL_BLURB: Record<Level, string> = {
  'New to it': 'Start at first principles — 360 min of core practice.',
  'Know the basics': 'Skip the intro — 720 min at a steady pace.',
  Comfortable: 'Sharpen real technique — 1,200 min of deeper practice.',
  Advanced: 'Edge cases, projects and mastery — 1,800 min.',
};

function deadlineInputLabel(deadline: Deadline): string {
  return `${deadline.choice === 'custom' ? 'Custom' : deadline.choice} · by ${formatDeadlineDate(deadline.targetDate)}`;
}

function domainLabel(domain: 'cognitive' | 'chess' | 'gym' | 'guitar'): string {
  if (domain === 'chess') return 'Chess Mode · Beta';
  if (domain === 'gym') return 'Gym / Strength Mode';
  if (domain === 'guitar') return 'Guitar / Instrument Mode';
  return 'Cognitive Mode';
}
