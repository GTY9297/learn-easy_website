import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const STORAGE_KEY = 'drift.path.state.v3';
const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/* ====================================================================== */
/* Local-date helpers (mirror the app's local-date math, no UTC shifts)   */
/* ====================================================================== */

function localISO(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function shiftDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return localISO(new Date(y!, m! - 1, d! + delta));
}

function weekdayIndex(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return (new Date(y!, m! - 1, d!).getDay() + 6) % 7;
}

/** Mon–Sun picks that always include today (today + two more every other day). */
function daysIncludingToday(): number[] {
  const today = weekdayIndex(localISO(new Date()));
  return [...new Set([today, (today + 2) % 7, (today + 4) % 7])].sort((a, b) => a - b);
}

/** Same FNV-1a hash the deterministic demo builder uses to place correct answers. */
function fnv1a(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function demoCorrectIndex(
  skill: string,
  branchId: string,
  nodeId: string,
  minutes: number,
  daysPerWeek: number,
  scope: string,
  index: number,
): number {
  const seed = fnv1a(`${skill}|${branchId}|${nodeId}|${minutes}|${daysPerWeek}|${scope}`);
  return (seed + index * 3 + 1) % 4;
}

/* ====================================================================== */
/* State shape + browser helpers                                          */
/* ====================================================================== */

interface SessionLite {
  id: string;
  date: string;
  weekday: number;
  startTime: string;
  minutes: number;
  focus: string;
  status: string;
  intensity: string;
}

interface TreeLite {
  branches: Array<{ id: string; title: string; nodes: Array<{ id: string; title: string }> }>;
}

interface StateLite {
  version: number;
  learnerName: string;
  constraints: string[];
  profile: {
    skill: string;
    level: string;
    goal: string;
    minutesPerSession: number;
    timeOfDay: string;
    activeDays: number[];
    activeDaysPerWeek: number;
    scope: string;
    deadline: { choice: string; targetDate: string; customMonths?: number };
  };
  tree: TreeLite | null;
  treeMeta: { source: string; cached: boolean } | null;
  progress: { xp: number; streak: number; masteredSubdivisionIds: string[]; activityLog: Record<string, number> };
  schedule: {
    weeklySplit: Record<string, string>;
    sessions: SessionLite[];
    deloadCount: number;
    rescheduledMinutes: number;
    rescheduledSessions: number;
    lastRescheduledOn?: string;
    endDate: string;
  };
  mastery: Record<string, { score: number; bestScore: number; attempts: number }>;
  errorLog: Array<{
    id: string;
    nodeId: string;
    box: number;
    dueDate: string;
    resolved: boolean;
    lapses: number;
    question: { id: string };
  }>;
  sessionLogs: Array<{
    mode: string;
    domain: string;
    minutes: number;
    xp: number;
    checkIn?: string;
    masteryBefore: number;
    masteryAfter: number;
    mastered: boolean;
    nodeId: string;
    rustyChecks: number;
  }>;
  domains: {
    gym: { loadStart: number; loadTarget: number; deloads: number };
    guitar: { bpmStart: number; bpmTarget: number; cleanPasses: number };
  };
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // Expected: the deterministic live-outage intercept answers HTTP 503.
    if (/status of 503/i.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}

/**
 * Intercept LIVE AI calls and fail them with the same clean 503 shape the
 * server emits when no key is configured. Explicit Demo Fallback requests
 * (`fallback: true`) pass through to the real preview-server route, which
 * serves deterministic demo payloads without touching a provider.
 */
async function mockLiveOutage(page: Page): Promise<void> {
  await page.route('**/api/ai/**', async (route) => {
    let fallback = false;
    try {
      const payload = route.request().postDataJSON() as { fallback?: boolean } | null;
      fallback = payload?.fallback === true;
    } catch {
      fallback = false;
    }
    if (fallback) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        error: { code: 'server-error', reason: 'Simulated outage for deterministic tests.', status: 503 },
      }),
    });
  });
}

async function readState(page: Page): Promise<StateLite> {
  const raw = await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);
  expect(raw, 'expected a persisted v3 state').not.toBeNull();
  return JSON.parse(raw as string) as StateLite;
}

async function writeState(page: Page, state: StateLite): Promise<void> {
  await page.evaluate(({ key, raw }) => window.localStorage.setItem(key, raw), {
    key: STORAGE_KEY,
    raw: JSON.stringify(state),
  });
}

async function totalTreeNodes(tree: TreeLite | null): Promise<number> {
  return tree ? tree.branches.reduce((sum, branch) => sum + branch.nodes.length, 0) : 0;
}

/**
 * Roadmap level bounds the app derives from a profile (mirrors the documented
 * plan-scaling formula: weeks × (0.35 + days × minutes × 0.012), ±15% tolerance).
 * Used so assertions stay correct regardless of the calendar date or deadline.
 */
function expectedPlanRange(profile: StateLite['profile'], today: string): { min: number; max: number } {
  const [y, m, d] = profile.deadline.targetDate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const days = Math.max(
    0,
    Math.round((new Date(y!, m! - 1, d!).getTime() - new Date(ty!, tm! - 1, td!).getTime()) / 86_400_000),
  );
  const months = Math.min(36, Math.max(0.25, days / 30.4375));
  const weeks = months * 4.345;
  const scopeFactor = profile.scope === 'core' ? 0.7 : 1;
  const MAX_LEVELS = 140;
  const scaled = Math.round(weeks * (0.35 + profile.activeDaysPerWeek * profile.minutesPerSession * 0.012) * scopeFactor);
  // 1:1 daily-quest floor: at least one distinct quest per active study day (bounded at 140).
  const totalActiveDays = Math.max(1, Math.round(profile.activeDaysPerWeek * weeks));
  const questFloor = Math.min(MAX_LEVELS, totalActiveDays);
  const target = Math.min(MAX_LEVELS, Math.max(6, Math.max(scaled, questFloor)));
  const tolerance = Math.max(2, Math.round(target * 0.15));
  return { min: Math.max(6, target - tolerance), max: Math.min(MAX_LEVELS, target + tolerance) };
}

async function navTo(page: Page, label: 'Home' | 'Timetable' | 'Roadmap' | 'Learn' | 'AI Tutor'): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary sections' }).getByRole('button', { name: label, exact: true }).click();
}

/* ====================================================================== */
/* Onboarding helpers                                                      */
/* ====================================================================== */

interface OnboardOptions {
  name?: string;
  skill?: string;
  level?: string;
  goal?: string;
  constraints?: string[];
  minutes?: number;
  anchor?: 'morning' | 'afternoon' | 'evening' | 'anytime';
  days?: number[];
  deadline?: string;
}

async function completeOnboarding(page: Page, options: OnboardOptions = {}): Promise<void> {
  const {
    name = 'Pranav',
    skill = 'Python',
    level = 'Know the basics',
    goal = 'Finish a project',
    constraints = ['Project-first'],
    minutes = 20,
    anchor = 'evening',
    days = daysIncludingToday(),
    deadline = '6 months',
  } = options;

  await page.goto('/setup');
  await expect(page.getByTestId('step-basics')).toBeVisible();
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('skill-input').fill(skill);
  await page.getByTestId('onboarding-next').click();

  await expect(page.getByTestId('step-level')).toBeVisible();
  await page.getByTestId(`level-option-${level}`).click();
  await page.getByTestId('onboarding-next').click();

  await expect(page.getByTestId('step-goal')).toBeVisible();
  await page.getByTestId(`goal-option-${goal}`).click();
  for (const option of ['Skip basics', 'Exam cram', 'Project-first']) {
    const chip = page.getByTestId(`constraint-option-${option}`);
    const pressed = (await chip.getAttribute('aria-pressed')) === 'true';
    if (pressed !== constraints.includes(option)) await chip.click();
  }
  await page.getByTestId('onboarding-next').click();

  await expect(page.getByTestId('step-budget')).toBeVisible();
  await page.getByTestId('minutes-input').fill(String(minutes));
  await page.getByTestId(`time-anchor-${anchor}`).click();
  for (let day = 0; day < 7; day += 1) {
    const chip = page.getByTestId(`day-chip-${day}`);
    const pressed = (await chip.getAttribute('aria-pressed')) === 'true';
    if (pressed !== days.includes(day)) await chip.click();
  }
  await page.getByTestId('onboarding-next').click();

  await expect(page.getByTestId('step-deadline')).toBeVisible();
  await page.getByTestId(`deadline-option-${deadline}`).click();
  await page.getByTestId('onboarding-next').click();

  await expect(page.getByTestId('step-gate')).toBeVisible();
  await expect(page.getByTestId('gate-status')).toHaveAttribute('data-status', 'feasible');
  await page.getByTestId('onboarding-submit').click();

  // Live AI is forced to fail (503); the error banner offers Retry + explicit Demo Fallback.
  await expect(page.getByTestId('tree-error-banner')).toBeVisible();
  await page.getByTestId('demo-fallback').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** Open the full-screen player from Home and fall back to the bundled demo lesson. */
async function openSessionAndLoadLesson(page: Page): Promise<void> {
  await page.getByTestId('resume-cta').click();
  await expect(page.getByTestId('session-player')).toBeVisible();
  await expect(page.getByTestId('lesson-error')).toBeVisible();
  await page.getByTestId('lesson-error-fallback').click();
  await expect(page.getByTestId('lesson-teach')).toBeVisible();
}

async function advanceToExample(page: Page): Promise<void> {
  await page.getByTestId('player-next').click();
  await expect(page.getByTestId('lesson-example')).toBeVisible();
}

/* ====================================================================== */
/* Quiz helpers (deterministic demo checks)                               */
/* ====================================================================== */

async function quizTotal(page: Page): Promise<number> {
  const text = await page.getByTestId('quiz-progress').innerText();
  const match = /of (\d+)/i.exec(text);
  if (!match) throw new Error(`Unexpected quiz progress text: ${text}`);
  return Number(match[1]);
}

async function submitOption(page: Page, option: number, confidence: 'sure' | 'guess'): Promise<boolean> {
  await page.getByTestId(`confidence-${confidence}`).click();
  await page.getByTestId(`quiz-option-${option}`).click();
  await expect(page.getByTestId('check-answer')).toBeEnabled();
  await page.getByTestId('check-answer').click();
  const feedback = page.getByTestId('feedback-box');
  await expect(feedback).toBeVisible();
  return (await feedback.getAttribute('data-correct')) === 'true';
}

/**
 * Answer the current check. `wrongFirst` deliberately misses once: the miss is
 * queued for the end-of-lesson retry pass and never re-asked inline.
 */
async function answerCheck(
  page: Page,
  correctIndex: number,
  confidence: 'sure' | 'guess',
  wrongFirst = false,
): Promise<void> {
  if (wrongFirst) {
    const firstRight = await submitOption(page, (correctIndex + 1) % 4, confidence);
    expect(firstRight, 'the deliberately wrong option must be marked wrong').toBe(false);
    await expect(page.getByTestId('feedback-box')).toContainText('Not quite');
    // No inline retry: the wrong answer is queued for the separate retry pass.
    await expect(page.getByTestId('try-again')).toHaveCount(0);
    return;
  }
  const right = await submitOption(page, correctIndex, confidence);
  expect(right, 'the expected option must be accepted as correct').toBe(true);
}

/** Answer every check in the runner with the deterministic demo answer key. */
async function finishChecks(
  page: Page,
  state: StateLite,
  options: { confidence?: 'sure' | 'guess'; wrongFirst?: boolean } = {},
): Promise<number> {
  const { confidence = 'sure', wrongFirst = false } = options;
  const branch = state.tree!.branches[0]!;
  const node = branch.nodes[0]!;
  const total = await quizTotal(page);
  const correctFor = (index: number) =>
    demoCorrectIndex(
      state.profile.skill,
      branch.id,
      node.id,
      state.profile.minutesPerSession,
      state.profile.activeDaysPerWeek,
      state.profile.scope,
      index,
    );
  for (let index = 0; index < total; index += 1) {
    await expect(page.getByTestId('quiz-progress')).toContainText(`Check ${index + 1} of ${total}`);
    await answerCheck(page, correctFor(index), confidence, wrongFirst && index === 0);
    await page.getByTestId('quiz-next').click();
  }
  if (wrongFirst) {
    // Separate end-of-lesson retry pass for the missed first check.
    await expect(page.getByTestId('quiz-runner')).toHaveAttribute('data-pass', 'retry');
    await expect(page.getByTestId('quiz-progress')).toContainText('Retry pass · 1 of');
    await answerCheck(page, correctFor(0), confidence, false);
    await expect(page.getByTestId('feedback-box')).toContainText('Recovered');
    await page.getByTestId('quiz-next').click();
  }
  return total;
}

/* ====================================================================== */
/* 1. Landing, guards, onboarding validation, Feasibility Gate, Home      */
/* ====================================================================== */

test('landing + guards, onboarding validation, impossible gate fixes, demo fallback and Home dashboard', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);

  // Unknown and workspace routes resolve to the landing page when no plan exists.
  await page.goto('/timetable');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('landing')).toBeVisible();
  await page.goto('/not-a-route');
  await expect(page.getByTestId('landing')).toBeVisible();
  await expect(page.getByRole('button', { name: /Build my study plan/ })).toBeVisible();

  // Start from the landing CTA → onboarding step 1.
  await page.getByRole('button', { name: /Build my study plan/ }).click();
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByTestId('onboarding-progress')).toContainText('Step 1 of 6');

  // Step 1: Next stays disabled until a 2+ character skill is entered.
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  await expect(page.getByTestId('onb-next-reason')).toContainText('Enter a skill');
  await page.getByTestId('onboarding-back').isDisabled();
  await page.getByTestId('name-input').fill('Pranav');
  await page.getByTestId('skill-input').fill('Python');
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await page.getByTestId('onboarding-next').click();

  // Step 2: level — going Back keeps earlier answers.
  await expect(page.getByTestId('step-level')).toBeVisible();
  await page.getByTestId('onboarding-back').click();
  await expect(page.getByTestId('skill-input')).toHaveValue('Python');
  await page.getByTestId('name-input').fill('Pranav');
  await page.getByTestId('onboarding-next').click();
  await page.getByTestId('level-option-Know the basics').click();
  await page.getByTestId('onboarding-next').click();

  // Step 3: goal + at most two constraints.
  await expect(page.getByTestId('step-goal')).toBeVisible();
  await page.getByTestId('goal-option-Finish a project').click();
  await page.getByTestId('constraint-option-Project-first').click();
  await page.getByTestId('constraint-option-Exam cram').click();
  await expect(page.getByTestId('constraint-option-Exam cram')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('constraint-option-Skip basics').click();
  await expect(page.getByTestId('constraint-option-Skip basics')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('constraint-option-Exam cram').click(); // keep only Project-first
  await page.getByTestId('onboarding-next').click();

  // Step 4: budget — minutes bounds, zero-day block, time anchor.
  await expect(page.getByTestId('step-budget')).toBeVisible();
  await expect(page.getByTestId('minutes-input')).toHaveValue('20');
  await page.getByTestId('minutes-input').fill('4');
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  await expect(page.getByTestId('onb-next-reason')).toContainText('between 5 and 120');
  await page.getByTestId('minutes-input').fill('20');
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await page.getByTestId('time-anchor-morning').click();
  for (const day of [0, 2, 4]) await page.getByTestId(`day-chip-${day}`).click();
  await expect(page.getByTestId('days-error')).toBeVisible();
  await expect(page.getByTestId('onboarding-next')).toBeDisabled();
  for (const day of [0, 2, 4]) await page.getByTestId(`day-chip-${day}`).click();
  await expect(page.getByTestId('days-error')).toHaveCount(0);
  await expect(page.getByTestId('onboarding-next')).toBeEnabled();
  await page.getByTestId('onboarding-next').click();

  // Step 5: a deadline that is impossible at this pace.
  await expect(page.getByTestId('step-deadline')).toBeVisible();
  await page.getByTestId('deadline-option-1 month').click();
  await page.getByTestId('onboarding-next').click();

  // Step 6: Pre-Flight Feasibility Gate refuses the plan and offers all three fixes.
  await expect(page.getByTestId('gate-status')).toHaveAttribute('data-status', 'impossible');
  await expect(page.getByTestId('gate-blocked')).toBeVisible();
  await expect(page.getByTestId('onboarding-submit')).toBeDisabled();
  await expect(page.getByTestId('gate-status')).toContainText('720 min');
  for (const fix of ['extend-deadline', 'raise-minutes', 'trim-scope']) {
    await expect(page.getByTestId(`fix-${fix}`)).toBeVisible();
  }
  await page.getByTestId('fix-extend-deadline').click();
  await expect(page.getByTestId('gate-status')).toHaveAttribute('data-status', 'feasible');
  await expect(page.getByTestId('gate-blocked')).toHaveCount(0);
  await expect(page.getByTestId('onboarding-submit')).toBeEnabled();

  // Submit: live AI fails with a clean retry banner (no raw JSON dump); Demo Fallback is explicit.
  await page.getByTestId('onboarding-submit').click();
  await expect(page.getByTestId('tree-error-banner')).toBeVisible();
  const bannerText = await page.getByTestId('tree-error-banner').innerText();
  expect(bannerText).not.toContain('{');
  expect(bannerText).not.toContain('"ok"');
  expect(bannerText).toContain('HTTP 503');
  await page.getByTestId('retry-live').click();
  await expect(page.getByTestId('tree-error-banner')).toBeVisible();
  await page.getByTestId('demo-fallback').click();

  // Home dashboard.
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByTestId('toast')).toContainText('Demo Fallback roadmap loaded');
  await expect(page.getByTestId('domain-badge')).toHaveText('Cognitive Mode');
  await expect(page.getByTestId('track-badge')).toHaveText('Interactive Mastery');
  await expect(page.getByTestId('resume-cta')).toBeEnabled();
  await expect(page.getByTestId('resume-cta')).toContainText('Resume next lesson');
  await expect(page.getByTestId('today-minutes')).toContainText('/ 20 min');
  await expect(page.getByTestId('streak-value')).toContainText('0 days');
  await expect(page.getByTestId('xp-value')).toHaveCount(0);
  await expect(page.getByTestId('mastery-value')).toHaveText('0%');
  for (let day = 0; day < 7; day += 1) await expect(page.getByTestId(`week-pill-${day}`)).toBeVisible();
  await expect(page.getByTestId('home-gate-status')).toHaveAttribute('data-status', 'feasible');
  await expect(page.getByTestId('proof-summary')).toBeVisible();
  await expect(page.getByTestId('proof-sample-toggle')).toBeVisible();
  await expect(page.getByTestId('home-tab-upcoming')).toBeVisible();
  await expect(page.getByTestId('upcoming-sessions')).toHaveCount(0);
  await page.getByTestId('home-tab-upcoming').click();
  await expect(page.getByTestId('upcoming-sessions')).toBeVisible();
  await expect(page.getByTestId('upcoming-sessions')).toContainText('min');
  await expect(page.getByTestId('home-timetable-jump')).toBeVisible();
  await page.getByTestId('home-tab-week').click();
  await expect(page.getByTestId('week-pills')).toBeVisible();
  await expect(page.getByTestId('rusty-card')).toContainText('Queue clear');
  await expect(page.getByTestId('next-up-card')).toContainText('Level 1');

  // /setup without ?edit=1 is hidden once a plan exists.
  await page.goto('/setup');
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByTestId('home')).toBeVisible();

  // v3 state persisted; verify the recorded profile + schedule.
  expect((await readState(page)).profile.timeOfDay).toBe('morning');
  const state = await readState(page);
  expect(state.version).toBe(3);
  expect(state.learnerName).toBe('Pranav');
  expect(state.constraints).toEqual(['Project-first']);
  expect(state.profile).toMatchObject({
    skill: 'Python',
    level: 'Know the basics',
    goal: 'Finish a project',
    minutesPerSession: 20,
    timeOfDay: 'morning',
    activeDays: [0, 2, 4],
    activeDaysPerWeek: 3,
    scope: 'full',
  });
  expect(state.profile.deadline.choice).toBe('custom');
  expect(state.profile.deadline.targetDate > localISO(new Date())).toBe(true);
  expect(state.treeMeta).toMatchObject({ source: 'fallback', cached: false });
  // The deadline was extended to the earliest feasible date (~3 months at 3 days/week × 20 min),
  // so the roadmap is scaled to that date's plan bounds.
  const range = expectedPlanRange(state.profile, localISO(new Date()));
  const totalLevels = await totalTreeNodes(state.tree);
  expect(totalLevels).toBeGreaterThanOrEqual(range.min);
  expect(totalLevels).toBeLessThanOrEqual(range.max);
  expect(state.schedule.sessions.length).toBeGreaterThan(0);
  for (const session of state.schedule.sessions) {
    expect([0, 2, 4]).toContain(session.weekday);
    expect(session.startTime).toBe('07:30');
    expect(session.minutes).toBe(20);
  }

  // Reload keeps the plan.
  await page.reload();
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('home')).toContainText('Pranav');

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 2. Timetable & Calendar Scheduler                                      */
/* ====================================================================== */

test('timetable: calendar, split builder, deload, missed-session reschedule, .ics export and pocket card', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  await page.addInitScript(() => {
    const store = window as unknown as { __printCalls: number; print: () => void };
    store.__printCalls = 0;
    store.print = () => {
      store.__printCalls += 1;
    };
  });

  const days = daysIncludingToday();
  const dayLabels = days.map((day) => DAY_LABELS[day]);
  await completeOnboarding(page, { days });

  await navTo(page, 'Timetable');
  await expect(page.getByTestId('timetable')).toBeVisible();
  await expect(page).toHaveURL(/\/timetable$/);

  // Implementation intention synced to profile + active days.
  const intention = `After I finish dinner, I will practise Python for 20 minutes on ${dayLabels.join(', ')}.`;
  await expect(page.getByTestId('intention-line')).toContainText(intention);

  // Calendar shows the first scheduled session on its exact date cell.
  const stateBefore = await readState(page);
  const firstSession = [...stateBefore.schedule.sessions].sort((a, b) => a.date.localeCompare(b.date))[0]!;
  const today = localISO(new Date());
  const expectedMonth = await page.evaluate((iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }, firstSession.date);
  for (let hop = 0; hop < 6; hop += 1) {
    if ((await page.getByTestId('calendar-month').innerText()).includes(expectedMonth)) break;
    await page.getByRole('button', { name: 'Next month' }).click();
  }
  await expect(page.getByTestId('calendar-month')).toContainText(expectedMonth);
  const firstCell = page.getByTestId(`cal-cell-${firstSession.date}`);
  await expect(firstCell).toBeVisible();
  await expect(firstCell).toContainText(firstSession.startTime);
  await expect(firstCell).toContainText(firstSession.focus);
  await expect(firstCell).toContainText(`${firstSession.minutes}m`);

  // Weekly split builder re-labels future sessions for the chosen weekday.
  const firstDay = days[0]!;
  await page.getByTestId(`split-select-${firstDay}`).selectOption('Build');
  await expect
    .poll(async () => (await readState(page)).schedule.weeklySplit[String(firstDay)])
    .toBe('Build');
  await expect(page.getByTestId('upcoming-list')).toContainText('Build');
  // Sessions on the other active days were relabelled from the default split order.
  const stateAfterSplit = await readState(page);
  const relabelled = stateAfterSplit.schedule.sessions.filter(
    (session) => session.date >= today && session.status === 'scheduled' && session.weekday === firstDay,
  );
  expect(relabelled.length).toBeGreaterThan(0);
  expect(relabelled.every((session) => session.focus === 'Build' || session.focus === 'Catch-up')).toBe(true);

  // Fatigue / deload shifting: next 3 scheduled sessions at 75% minutes, same goals.
  const beforeDeload = await readState(page);
  const beforeMinutes = new Map(beforeDeload.schedule.sessions.map((session) => [session.id, session.minutes]));
  await page.getByTestId('apply-deload').click();
  await expect(page.getByTestId('deload-count')).toHaveText('1');
  await expect(page.getByTestId('upcoming-list')).toContainText('Deload');
  const afterDeload = await readState(page);
  const deloaded = afterDeload.schedule.sessions.filter((session) => session.intensity === 'deload');
  expect(deloaded).toHaveLength(3);
  for (const session of deloaded) {
    expect(session.minutes).toBe(Math.max(5, Math.round((beforeMinutes.get(session.id) ?? 20) * 0.75)));
    expect(session.date >= today).toBe(true);
  }

  // Missed-session auto-rescheduler: inject a past scheduled session, then redistribute it.
  const yesterday = shiftDays(today, -1);
  const withPast = await readState(page);
  withPast.schedule.sessions.push({
    id: 'e2e-past-session',
    date: yesterday,
    weekday: weekdayIndex(yesterday),
    startTime: '19:00',
    minutes: 20,
    focus: 'Practice',
    status: 'scheduled',
    intensity: 'normal',
  });
  const minutesBeforeReschedule = withPast.schedule.sessions.reduce((sum, session) => sum + session.minutes, 0);
  const nodesBefore = await totalTreeNodes(withPast.tree);
  await writeState(page, withPast);
  await page.reload();
  await expect(page.getByTestId('timetable')).toBeVisible();
  await expect(page.getByTestId('missed-count')).toHaveText('0');

  await page.getByTestId('auto-reschedule').click();
  await expect(page.getByTestId('reschedule-note')).toContainText('1 missed session redistributed: +20 min across');
  await expect(page.getByTestId('reschedule-note')).toContainText('No goals were deleted');
  await expect(page.getByTestId('missed-count')).toHaveText('1');
  const afterReschedule = await readState(page);
  expect(afterReschedule.schedule.rescheduledMinutes).toBe(20);
  expect(afterReschedule.schedule.rescheduledSessions).toBe(1);
  expect(afterReschedule.schedule.lastRescheduledOn).toBe(today);
  expect(afterReschedule.schedule.sessions.find((session) => session.id === 'e2e-past-session')?.status).toBe('missed');
  expect(afterReschedule.schedule.sessions.reduce((sum, session) => sum + session.minutes, 0)).toBe(
    minutesBeforeReschedule + 20,
  );
  expect(await totalTreeNodes(afterReschedule.tree)).toBe(nodesBefore);
  expect(afterReschedule.profile.skill).toBe('Python');

  // A second click is a calm no-op.
  await page.getByTestId('auto-reschedule').click();
  await expect(page.getByTestId('reschedule-note')).toContainText('No missed sessions to reschedule');

  // RFC 5545 .ics download.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('ics-download').click()]);
  expect(download.suggestedFilename()).toBe('learn-easy-python.ics');
  const icsPath = await download.path();
  const ics = await readFile(icsPath, 'utf8');
  expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
  expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  const physicalLines = ics.split('\r\n').slice(0, -1);
  for (const line of physicalLines) {
    expect(line, `physical line exceeds 75 octets: ${line}`).not.toMatch(/[\r\n]/);
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
  }
  expect(physicalLines.some((line) => line.startsWith(' '))).toBe(true); // folded once at least
  const unfolded = ics.replace(/\r\n[ \t]/g, '');
  const exportable = afterReschedule.schedule.sessions.filter((session) => session.status !== 'missed' && session.status !== 'skipped');
  const eventCount = (unfolded.match(/BEGIN:VEVENT/g) ?? []).length;
  expect(eventCount).toBe(exportable.length);
  expect(eventCount).toBe((unfolded.match(/END:VEVENT/g) ?? []).length);
  expect(unfolded).toContain('VERSION:2.0');
  expect(unfolded).toContain('PRODID:-//Learn Easy//Skill Mastery Platform//EN');
  expect(unfolded).toContain('CALSCALE:GREGORIAN');
  expect(unfolded).toContain('SUMMARY:Python — Build (Deload)');
  expect(unfolded).toContain('DTSTART:');
  expect(unfolded).toContain('DTEND:');
  expect(unfolded).toContain('DTSTAMP:');
  expect(unfolded).toContain('UID:');
  expect(unfolded).toContain('DESCRIPTION:');
  expect(unfolded).toContain('practise Python for 20 minutes');
  expect(unfolded).toContain('STATUS:CONFIRMED');
  expect(unfolded).toContain('X-DRIFTPATH-STATUS:SCHEDULED');
  expect(unfolded).not.toContain('e2e-past-session@driftpath.local');
  expect(unfolded).not.toContain('X-DRIFTPATH-STATUS:MISSED');

  // Printable Pocket Card (print is stubbed by addInitScript above).
  const pocket = page.getByTestId('pocket-card');
  await expect(pocket).toContainText('Pocket Card');
  await expect(pocket).toContainText('Python — Pranav');
  await expect(pocket).toContainText('Weekly split');
  await expect(pocket).toContainText(`${DAY_LABELS[firstDay]} — Build · 19:00`);
  await expect(pocket).toContainText(`Days: ${dayLabels.join(', ')}`);
  await expect(pocket).not.toContainText('undefined');
  await page.getByTestId('pocket-print').click();
  expect(await page.evaluate(() => (window as unknown as { __printCalls: number }).__printCalls)).toBe(1);

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 3. Roadmap (interactive canvas + inspector) + Learn map (bottom-to-top, connectors, motion)  */
/* ====================================================================== */

test('roadmap is an interactive canvas with a launch inspector; Learn map climbs bottom-to-top with anchored connectors and reduced-motion support', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  await completeOnboarding(page);

  const state = await readState(page);
  const levels = state.tree!.branches.flatMap((branch) => branch.nodes.map((node) => ({ branchId: branch.id, nodeId: node.id, title: node.title })));
  const totalLevels = levels.length;

  // ----- Roadmap View -----
  await navTo(page, 'Roadmap');
  await expect(page.getByTestId('roadmap')).toBeVisible();
  await expect(page.getByTestId('overall-mastery')).toHaveText('0%');
  await expect(page.locator('[data-testid="biome-map-roadmap"] .biome-connector').first()).toBeAttached();
  await expect(page.locator('[data-testid^="roadmap-node-"]')).toHaveCount(totalLevels);

  // Progress sheet (ceiling, per-biome bars) lives behind the floating Progress toggle.
  await expect(page.getByTestId('biome-bars')).toHaveCount(0);
  await page.getByTestId('roadmap-progress-toggle').click();
  await expect(page.getByTestId('roadmap-progress-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('roadmap-summary')).toBeVisible();
  await expect(page.getByTestId('expected-ceiling')).toBeVisible();
  await expect(page.locator('[data-testid^="biome-bar-"]').first()).toBeVisible();
  await page.getByTestId('roadmap-progress-toggle').click();
  await expect(page.getByTestId('roadmap-summary')).toHaveCount(0);

  // Every roadmap node is a real button that opens the inspector drawer — nodes never launch a session directly.
  const interactiveNodes = await page.locator('[data-testid^="roadmap-node-"]').evaluateAll((nodes) =>
    nodes.every((node) => node.tagName === 'BUTTON' && node.hasAttribute('aria-expanded')),
  );
  expect(interactiveNodes).toBe(true);

  // Active node (Level 1): a real pointer click opens the drawer, shows Active Guide and the single launch CTA.
  const levelOneNode = page.locator('[data-testid="biome-map-roadmap"] [data-level="1"]').first();
  await levelOneNode.scrollIntoViewIfNeeded();
  const nodeBox = await levelOneNode.boundingBox();
  expect(nodeBox).not.toBeNull();
  await page.mouse.click(nodeBox!.x + nodeBox!.width / 2, nodeBox!.y + nodeBox!.height / 2);
  await expect(page.getByTestId('roadmap-drawer')).toBeVisible();
  await expect(page.getByTestId('roadmap-drawer')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('roadmap-guide')).toHaveAttribute('data-pose', 'thinking');
  await expect(page.getByTestId('roadmap-launch')).toBeEnabled();
  await expect(page.getByTestId('roadmap-launch')).toContainText('Start Level 1 lesson');
  await expect(page.getByTestId('session-player')).toHaveCount(0);
  await expect(page).toHaveURL(/\/roadmap$/);
  await levelOneNode.click();
  await expect(page.getByTestId('roadmap-drawer')).toHaveCount(0);

  // Locked node (Level 3): Guide idles and the launch CTA is disabled — sequential locking stays intact.
  const lockedNode = page.locator('[data-testid="biome-map-roadmap"] [data-level="3"]').first();
  await lockedNode.scrollIntoViewIfNeeded();
  await lockedNode.click();
  await expect(page.getByTestId('roadmap-drawer')).toHaveAttribute('data-state', 'locked');
  await expect(page.getByTestId('roadmap-guide')).toHaveAttribute('data-pose', 'idle');
  await expect(page.getByTestId('roadmap-launch')).toBeDisabled();
  await expect(page.getByTestId('roadmap-launch')).toContainText('Locked');
  await expect(page.getByTestId('session-player')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('roadmap-drawer')).toHaveCount(0);

  // Exit the fullscreen roadmap back to Home, then open the Learn map.
  await page.getByTestId('roadmap-exit').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.getByRole('button', { name: 'Open Learn map' }).click();
  await expect(page.getByTestId('learn')).toBeVisible();
  await expect(page).toHaveURL(/\/learn$/);
  await expect(page.getByTestId('learn-current')).toContainText('Active: Level 1');

  const map = page.getByTestId('biome-map-learn');
  await expect(map).toBeVisible();
  await expect(page.locator('[data-testid^="map-node-"]')).toHaveCount(totalLevels);

  // TRUE bottom-to-top climb: Biome 1 is the bottom card with higher biomes stacked above it,
  // and inside EVERY biome the final lesson is at the top with the first lesson at the bottom.
  const stackInfo = await page.evaluate(() => {
    const mapEl = document.querySelector('[data-testid="biome-map-learn"]') as HTMLElement;
    const stack = mapEl.querySelector('.biome-stack') as HTMLElement;
    const list = mapEl.querySelector('.biome-nodes') as HTMLElement;
    const cards = Array.from(mapEl.querySelectorAll('.biome-card')) as HTMLElement[];
    const tiers = cards.map((card) => Number(card.getAttribute('data-biome-tier')));
    const innerOrders = cards.map((card) =>
      Array.from(card.querySelectorAll('[data-level]')).map((node) => Number(node.getAttribute('data-level'))),
    );
    const active = mapEl.querySelector('.map-node.is-current') as HTMLElement | null;
    const mapRect = mapEl.getBoundingClientRect();
    const activeRect = active?.getBoundingClientRect() ?? null;
    return {
      stackDirection: getComputedStyle(stack).flexDirection,
      listDirection: getComputedStyle(list).flexDirection,
      tiers,
      innerOrders,
      scrollTop: mapEl.scrollTop,
      scrollHeight: mapEl.scrollHeight,
      clientHeight: mapEl.clientHeight,
      activeInView: Boolean(activeRect && activeRect.top >= mapRect.top && activeRect.bottom <= mapRect.bottom),
    };
  });
  expect(stackInfo.stackDirection).toBe('column');
  expect(stackInfo.listDirection).toBe('column');
  expect(stackInfo.tiers[stackInfo.tiers.length - 1]).toBe(0);
  for (let index = 0; index < stackInfo.tiers.length - 1; index += 1) {
    expect(stackInfo.tiers[index]).toBeGreaterThan(stackInfo.tiers[index + 1]!);
  }
  for (const order of stackInfo.innerOrders) {
    expect(order.length).toBeGreaterThan(0);
    for (let index = 0; index < order.length - 1; index += 1) {
      expect(order[index]).toBeGreaterThan(order[index + 1]!);
    }
  }
  // Auto-scroll to the active node on mount.
  expect(stackInfo.scrollHeight).toBeGreaterThan(stackInfo.clientHeight);
  expect(stackInfo.activeInView).toBe(true);
  // Every biome ends with a distinct gate node (House / Checkpoint / Boss) at its top.
  expect(await page.locator('[data-testid="biome-map-learn"] .map-node[data-hierarchy="gate"]').count()).toBe(stackInfo.tiers.length);

  // Node states: Level 1 active, every other level dormant, chips labelled accordingly.
  const level1 = page.locator('[data-testid="biome-map-learn"] [data-level="1"]').first();
  await expect(level1).toHaveAttribute('data-state', 'active');
  await expect(level1.locator('.map-node-chip')).toHaveText('Active');
  const otherStates = await page
    .locator('[data-testid="biome-map-learn"] [data-level]:not([data-level="1"])')
    .evaluateAll((nodes) => [...new Set(nodes.map((node) => node.getAttribute('data-state')))]);
  expect(otherStates).toEqual(['dormant']);
  // Future lessons are locked (state/handler level): rendered as a non-interactive node, not a button.
  const level2 = page.locator('[data-testid="biome-map-learn"] [data-level="2"]').first();
  await expect(level2).toHaveAttribute('data-state', 'dormant');
  await expect(level2).toHaveAttribute('data-locked', 'true');
  await expect(level2).toHaveAttribute('aria-disabled', 'true');
  await expect(level2.locator('.map-node-bubble svg')).toHaveCount(1); // lock icon
  await expect(page.getByRole('button', { name: /Level 2:/ })).toHaveCount(0);

  // No mid-word wrapping on node titles.
  const wrap = await page.locator('.map-node-title').first().evaluate((el) => {
    const style = getComputedStyle(el);
    return { wordBreak: style.wordBreak, hyphens: style.hyphens };
  });
  expect(wrap.wordBreak).toBe('normal');
  expect(wrap.hyphens).not.toBe('auto');

  // Connectors: one cubic curve per adjacent node pair, anchored to exact node centers.
  const measure = async () =>
    page.evaluate(() => {
      const sections = Array.from(document.querySelectorAll('[data-testid="biome-map-learn"] .biome-card'));
      return sections.map((section) => {
        const body = section.querySelector('.biome-body') as HTMLElement | null;
        const anchors = Array.from(section.querySelectorAll('.map-node-anchor')) as HTMLElement[];
        const paths = Array.from(section.querySelectorAll('svg.biome-connectors path')) as SVGPathElement[];
        if (!body || anchors.length === 0) return { ok: false, worst: 999, pathCount: paths.length, nodeCount: anchors.length };
        const bodyRect = body.getBoundingClientRect();
        const centers = anchors.map((el) => {
          const rect = el.getBoundingClientRect();
          return { x: rect.left - bodyRect.left + rect.width / 2, y: rect.top - bodyRect.top + rect.height / 2 };
        });
        let worst = 0;
        paths.forEach((path, index) => {
          const d = path.getAttribute('d') ?? '';
          const m = /^M ([\d.-]+) ([\d.-]+) C [\d.-]+ [\d.-]+, [\d.-]+ [\d.-]+, ([\d.-]+) ([\d.-]+)$/.exec(d);
          const from = centers[index];
          const to = centers[index + 1];
          if (!m || !from || !to) {
            worst = 999;
            return;
          }
          worst = Math.max(
            worst,
            Math.abs(Number(m[1]) - from.x),
            Math.abs(Number(m[2]) - from.y),
            Math.abs(Number(m[3]) - to.x),
            Math.abs(Number(m[4]) - to.y),
          );
        });
        return {
          ok: paths.length === Math.max(0, anchors.length - 1) && worst <= 1.5,
          worst,
          pathCount: paths.length,
          nodeCount: anchors.length,
        };
      });
    });

  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect
    .poll(async () => {
      const sections = await measure();
      return sections.length > 0 && sections.every((section) => section.ok);
    }, { timeout: 8000 })
    .toBe(true);
  const sections = await measure();
  expect(sections.reduce((sum, section) => sum + section.pathCount, 0)).toBe(totalLevels - sections.length);
  expect(sections.some((section) => section.pathCount > 0)).toBe(true);

  // prefers-reduced-motion: connector + active node animations are disabled.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await page.evaluate(() => {
    const activePath = document.querySelector('.biome-connector.is-active') as SVGPathElement | null;
    const activeNode = document.querySelector('.map-node.is-current .map-node-bubble') as HTMLElement | null;
    return {
      hasActivePath: Boolean(activePath),
      pathAnimation: activePath ? getComputedStyle(activePath).animationName : 'missing',
      nodeAnimation: activeNode ? getComputedStyle(activeNode).animationName : 'missing',
    };
  });
  expect(reduced.hasActivePath).toBe(true);
  expect(reduced.pathAnimation).toBe('none');
  expect(reduced.nodeAnimation).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Biomes are collapsible arcs in Learn mode: collapse hides the nodes, expand restores them.
  const biomeOneToggle = page.getByTestId('biome-toggle-0');
  await expect(biomeOneToggle).toHaveAttribute('aria-expanded', 'true');
  await biomeOneToggle.click();
  await expect(biomeOneToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-testid="biome-map-learn"] [data-level="1"]')).toHaveCount(0);
  expect(await page.locator('[data-testid="biome-map-learn"] .map-node').count()).toBeLessThan(totalLevels);
  await biomeOneToggle.click();
  await expect(biomeOneToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-testid="biome-map-learn"] .map-node')).toHaveCount(totalLevels);

  // Explicit jump control scrolls back to the active node; natural map scrolling is not hijacked.
  await page.getByTestId('biome-map-learn').evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.getByTestId('jump-to-active').click();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const mapEl = document.querySelector('[data-testid="biome-map-learn"]') as HTMLElement;
        const active = mapEl.querySelector('.map-node.is-current') as HTMLElement | null;
        if (!active) return false;
        const a = mapEl.getBoundingClientRect();
        const b = active.getBoundingClientRect();
        return b.top >= a.top - 2 && b.bottom <= a.bottom + 2;
      }),
    { timeout: 5000 },
    ).toBe(true);

  // Selecting a level opens the full-screen overlay player (never a drawer).
  await level1.click();
  const overlay = page.getByTestId('session-player');
  await expect(overlay).toBeVisible();
  await expect(page.getByTestId('player-step')).toContainText('Step 1 of 4 · Teach');
  const box = await overlay.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(viewport.width);
  expect(Math.round(box!.height)).toBe(viewport.height);
  const position = await overlay.evaluate((el) => getComputedStyle(el).position);
  expect(position).toBe('fixed');
  await page.getByTestId('player-close').click();
  await expect(overlay).toHaveCount(0);

  // STRICT SEQUENTIAL LOCKING: clicking a future lesson (Level 3) must not load a session or navigate.
  const lockedLevel = page.locator('[data-testid="biome-map-learn"] [data-level="3"]').first();
  await expect(lockedLevel).toHaveAttribute('data-locked', 'true');
  await lockedLevel.click();
  await expect(page.getByTestId('session-player')).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/learn');
  await expect(page.getByRole('button', { name: /Level 3:/ })).toHaveCount(0);

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 4. Cognitive Session Player + Rusty Check                              */
/* ====================================================================== */

test('cognitive session: teach → example → quiz (hint, tutor hard-lock, remediation) → summary, Home updates and Rusty Check flow', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  const days = daysIncludingToday();
  await completeOnboarding(page, { days });

  const state0 = await readState(page);
  const level1 = state0.tree!.branches[0]!.nodes[0]!;
  const today = localISO(new Date());
  const todayWeekday = weekdayIndex(today);

  // Resume → full-screen player → Teach.
  await page.getByTestId('resume-cta').click();
  await expect(page.getByTestId('session-player')).toBeVisible();
  await expect(page.getByTestId('player-step')).toContainText('Step 1 of 4 · Teach');
  await expect(page.getByTestId('lesson-error')).toBeVisible();
  await page.getByTestId('lesson-error-fallback').click();
  await expect(page.getByTestId('lesson-teach')).toBeVisible();
  await expect(page.getByTestId('lesson-teach')).toContainText('DEMO FALLBACK LESSON');
  await expect(page.getByTestId('lesson-teach')).toContainText(level1.title);
  // Allowlisted links only.
  for (const href of await page.getByTestId('lesson-teach').locator('a').evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).href))) {
    expect(new URL(href).host).toBe('developer.mozilla.org');
  }

  // AI Tutor is unlocked on Teach; live failure → Retry + explicit Demo Fallback.
  await page.getByTestId('player-tutor-toggle').click();
  await expect(page.getByTestId('tutor-unlocked-badge')).toBeVisible();
  await page.getByTestId('tutor-input').fill('Why does this step matter?');
  await page.getByTestId('tutor-ask').click();
  await expect(page.getByTestId('tutor-error')).toBeVisible();
  await page.getByTestId('tutor-fallback').click();
  await expect(page.getByTestId('tutor-msg-assistant')).toContainText(level1.title);
  await expect(page.getByTestId('tutor-msg-assistant')).toContainText('DEMO FALLBACK');
  for (const href of await page.getByTestId('tutor-msg-assistant').locator('a').evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).href))) {
    expect(href.startsWith('https://')).toBe(true);
  }
  await page.getByRole('button', { name: 'Close tutor panel' }).click();
  await expect(page.getByTestId('tutor-studio')).toHaveCount(0);

  // Worked example.
  await advanceToExample(page);
  await expect(page.getByTestId('player-step')).toContainText('Step 2 of 4 · Worked example');
  await page.getByTestId('player-next').click();

  // Active recall: questions loader fails live → explicit Demo Fallback checks.
  await expect(page.getByTestId('questions-error')).toBeVisible();
  await page.getByTestId('questions-error-fallback').click();
  await expect(page.getByTestId('quiz-runner')).toBeVisible();
  await expect(page.getByTestId('player-step')).toContainText('Step 3 of 4 · Active recall');

  // The per-lesson budget is dynamic (2–6 checks), never hardcoded to 5:
  // 6 months × 20 min on 3 days/week → ratio ≈ 2.17 → 3 + 0 urgency + 1 sparse week = 4 checks.
  const total = await quizTotal(page);
  expect(total).toBe(4);
  await expect(page.getByTestId('quiz-progress')).toContainText(`Check 1 of ${total}`);

  // Tutor is hard-locked during active quiz.
  await expect(page.getByTestId('player-lock-badge')).toContainText('Locked during active quiz');
  await page.getByTestId('player-tutor-toggle').click();
  await expect(page.getByTestId('tutor-lock-badge')).toHaveText(/Locked during active quiz/);
  await expect(page.getByTestId('tutor-locked-panel')).toBeVisible();
  await expect(page.getByTestId('tutor-locked-panel')).toContainText('Active recall is yours alone');
  await expect(page.getByTestId('tutor-input')).toHaveCount(0);
  await expect(page.getByTestId('player-tutor-toggle')).toContainText('Locked during active quiz');
  await page.getByRole('button', { name: 'Back to the session' }).click();
  await expect(page.getByTestId('tutor-studio')).toHaveCount(0);

  // One progressive hint per lesson; Check answer needs an option + confidence.
  await expect(page.getByTestId('check-answer')).toBeDisabled();
  await expect(page.getByTestId('hint-btn')).toBeEnabled();
  await page.getByTestId('hint-btn').click();
  await expect(page.getByTestId('hint-box')).toBeVisible();
  await expect(page.getByTestId('hint-box')).toContainText('Hint:');
  await expect(page.getByTestId('hint-btn')).toBeDisabled();
  await expect(page.getByTestId('hint-btn')).toContainText('Hint used (1 per lesson)');
  await page.getByTestId('quiz-option-0').click();
  await expect(page.getByTestId('check-answer')).toBeDisabled();
  await page.getByTestId('confidence-guess').click();
  await expect(page.getByTestId('check-answer')).toBeEnabled();

  // Q1: deliberately wrong first (guess) → instant explanation + retry-queue note. The miss is pushed to
  // the end-of-lesson retry pass and never re-asked inline.
  // Q2–Q4: sure + correct on the first try.
  const branch = state0.tree!.branches[0]!;
  const correctFor = (index: number) =>
    demoCorrectIndex('Python', branch.id, level1.id, 20, state0.profile.activeDaysPerWeek, 'full', index);
  expect(await submitOption(page, (correctFor(0) + 1) % 4, 'guess')).toBe(false);
  await expect(page.getByTestId('feedback-box')).toContainText('Not quite — added to the retry queue');
  await expect(page.getByTestId('feedback-box')).toContainText('never re-asked inline');
  await expect(page.getByTestId('feedback-box')).toContainText('Error-Log Rusty Queue');
  await expect(page.getByTestId('try-again')).toHaveCount(0);
  await expect(page.getByTestId('quiz-next')).toContainText('Next ->');
  await page.getByTestId('quiz-next').click();
  for (let index = 1; index < total; index += 1) {
    await expect(page.getByTestId('quiz-progress')).toContainText(`Check ${index + 1} of ${total}`);
    // The single hint was already spent on Q1.
    await expect(page.getByTestId('hint-btn')).toBeDisabled();
    await expect(page.getByTestId('hint-box')).toHaveCount(0);
    await answerCheck(page, correctFor(index), 'sure', false);
    if (index === total - 1) await expect(page.getByTestId('quiz-next')).toContainText('Start retry pass (1)');
    await page.getByTestId('quiz-next').click();
  }

  // End-of-lesson retry pass (clearly labeled): Q1 is served again in its own pass.
  await expect(page.getByTestId('quiz-runner')).toHaveAttribute('data-pass', 'retry');
  await expect(page.getByTestId('quiz-pass-badge')).toContainText('Retry pass');
  await expect(page.getByTestId('quiz-progress')).toContainText('Retry pass · 1 of 1');
  expect(await submitOption(page, correctFor(0), 'guess')).toBe(true);
  await expect(page.getByTestId('feedback-box')).toContainText('Recovered — fixed in the retry pass');
  await expect(page.getByTestId('quiz-next')).toContainText('See my summary');
  await page.getByTestId('quiz-next').click();

  // Summary: recovered miss = 50% credit → (0.5 + 3 × 1.0) / 4 = 88%; XP = 20 + round(8.8) = 29.
  const expectedMastery = Math.round(((0.5 + (total - 1)) / total) * 100);
  const expectedXp = 20 + Math.round(expectedMastery / 10);
  expect(expectedMastery).toBe(88);
  expect(expectedXp).toBe(29);
  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('mastery-pass')).toHaveAttribute('data-pass', 'true');
  await expect(page.getByTestId('mastery-pass')).toContainText('Mastery Pass unlocked at 88%');
  await expect(page.getByTestId('summary-mastery')).toHaveText(`0% → ${expectedMastery}%`);
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('20 min');
  const summaryText = await page.getByTestId('session-summary').innerText();
  expect(summaryText).toContain(`${total - 1} Sure · 0 Guess`);
  expect(summaryText).toContain('1 missed on first try · 1 recovered in the retry pass');
  expect(summaryText).toContain('Mistakes fixed: 1 recovered in the retry pass');
  await expect(page.getByTestId('summary-first-try')).toContainText(`${total - 1}/${total} first try · 1 recovered`);
  await page.getByTestId('summary-close').click();
  await expect(page.getByTestId('home')).toBeVisible();

  // Home reflects the session.
  await expect(page.getByTestId('today-minutes')).toContainText('20 / 20 min');
  await expect(page.getByTestId('today-minutes')).toContainText('Daily goal hit');
  await expect(page.getByTestId('streak-value')).toContainText('1 day');
  await expect(page.getByTestId('xp-value')).toHaveCount(0);
  await expect(page.getByTestId('mastery-value')).not.toHaveText('0%');
  await expect(page.getByTestId(`week-pill-${todayWeekday}`)).toHaveAttribute('data-status', 'completed');
  await expect(page.getByTestId('proof-card')).toContainText(level1.title);
  await expect(page.getByTestId('proof-card')).toContainText(`0% → ${expectedMastery}%`);
  const state1 = await readState(page);
  expect(state1.mastery[level1.id]).toMatchObject({ score: expectedMastery, bestScore: expectedMastery, attempts: 1 });
  expect(state1.progress.masteredSubdivisionIds).toContain(level1.id);
  expect(state1.progress.xp).toBe(expectedXp);
  expect(state1.progress.streak).toBe(1);
  expect(state1.sessionLogs).toHaveLength(1);
  expect(state1.sessionLogs[0]).toMatchObject({
    mode: 'lesson',
    domain: 'cognitive',
    minutes: 20,
    xp: expectedXp,
    mastered: true,
    masteryBefore: 0,
    masteryAfter: expectedMastery,
  });
  // Q1 was recovered in the retry pass, so nothing is left in the Error-Log Rusty Queue.
  expect(state1.errorLog).toHaveLength(0);
  expect(state1.schedule.sessions.find((session) => session.date === today)?.status).toBe('completed');

  // Rusty Check: queue one concrete missed concept due today through the persisted state and reload Home.
  const dueState = await readState(page);
  const duePrompt = 'Which habit keeps a skill from going rusty?';
  dueState.errorLog.push({
    id: `${level1.id}::q-rusty-e2e`,
    nodeId: level1.id,
    lessonTitle: level1.title,
    concept: duePrompt,
    box: 1,
    dueDate: today,
    createdAt: today,
    resolved: false,
    lapses: 0,
    question: {
      id: 'q-rusty-e2e',
      prompt: duePrompt,
      options: ['Re-test from memory after a gap', 'Reread the notes once', 'Skip practice for a month', 'Cram only at the deadline'],
      answerIndex: 0,
      explanation: 'Spaced retrieval after a gap rebuilds durable recall.',
      hint: 'Think spacing plus active recall.',
    },
  } as unknown as (typeof dueState.errorLog)[number]);
  await writeState(page, dueState);
  await page.reload();
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('rusty-due-count')).toHaveText('1 missed concept due today');
  await expect(page.getByTestId('rusty-card')).toContainText(level1.title);
  await page.getByTestId('rusty-check-trigger').click();

  // Rusty session: quiz → summary, tutor stays unlocked (review), +5 XP for the correct check.
  await expect(page.getByTestId('session-player')).toBeVisible();
  await expect(page.getByTestId('session-player')).toContainText('Rusty Check · spaced review');
  await expect(page.getByTestId('player-step')).toContainText('Step 1 of 2 · Active recall');
  await expect(page.getByTestId('quiz-progress')).toContainText('Rusty Check 1 of 1');
  await expect(page.getByTestId('player-lock-badge')).toHaveCount(0);
  // The missed question was "Q1" (wrong first) — find its original correct option by trying deterministically.
  const rustyQuestion = dueState.errorLog[0]!.question as unknown as { answerIndex: number };
  await answerCheck(page, rustyQuestion.answerIndex, 'sure', false);
  await page.getByTestId('quiz-next').click();
  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('3 min');
  const rustySummary = await page.getByTestId('session-summary').innerText();
  expect(rustySummary).toContain('1/1 correct');
  await page.getByTestId('summary-close').click();
  await expect(page.getByTestId('home')).toBeVisible();

  // Leitner promotion: box 1 → box 2, due in 2 days, XP +5, today's session stays completed.
  const state2 = await readState(page);
  expect(state2.errorLog[0]).toMatchObject({ box: 2, resolved: false, dueDate: shiftDays(today, 2) });
  expect(state2.progress.xp).toBe(expectedXp + 5);
  expect(state2.sessionLogs).toHaveLength(2);
  expect(state2.sessionLogs[1]).toMatchObject({ mode: 'rusty', xp: 5, minutes: 3, nodeId: level1.id, rustyChecks: 1 });
  expect(state2.schedule.sessions.find((session) => session.date === today)?.status).toBe('completed');
  await expect(page.getByTestId('rusty-card')).toContainText('Queue clear');

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 5. Chess Mode (beta)                                                    */
/* ====================================================================== */

test('chess mode: beta badge, five built-in positions, immediate rationale, remediation and summary', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  await completeOnboarding(page, { skill: 'Chess tactics', level: 'Know the basics' });

  await expect(page.getByTestId('domain-badge')).toHaveText('Chess Mode · Beta');
  await expect(page.getByTestId('track-badge')).toHaveText('Interactive Mastery');

  const state0 = await readState(page);
  const level1 = state0.tree!.branches[0]!.nodes[0]!;

  await openSessionAndLoadLesson(page);
  await expect(page.getByTestId('session-player')).toContainText('Chess Mode · Beta');
  await expect(page.getByTestId('session-player')).toContainText('Beta / Experimental');
  await expect(page.getByTestId('lesson-teach')).toContainText('DEMO FALLBACK LESSON');
  await advanceToExample(page);
  await expect(page.getByTestId('lesson-example')).toContainText('checks, captures and threats');
  await page.getByTestId('player-next').click();

  // Built-in checks: no network request, no error banner.
  await expect(page.getByTestId('quiz-runner')).toBeVisible();
  await expect(page.getByTestId('questions-error')).toHaveCount(0);
  await expect(page.getByTestId('player-step')).toContainText('Step 3 of 4 · Active recall');
  await expect(page.getByTestId('quiz-progress')).toContainText('Check 1 of 5');
  await expect(page.locator('.chess-diagram')).toContainText('8/5ppk/8/8/8/2Q5/5PPP/4R1K1');
  await expect(page.locator('[data-testid^="quiz-option-"]')).toHaveCount(4);
  await expect(page.getByTestId('session-player')).toContainText('♟ Chess positions');

  // Q1: wrong first with Sure → immediate rationale; the miss is queued for the retry pass (no inline retry).
  await answerCheck(page, 0, 'sure', true);
  const feedbackText = await page.getByTestId('feedback-box').innerText();
  expect(feedbackText).toContain('Not quite — added to the retry queue');
  expect(feedbackText).toContain('back rank');
  await expect(page.getByTestId('try-again')).toHaveCount(0);
  await page.getByTestId('quiz-next').click();

  // Q2–Q5: built-in positions all have option A as the answer.
  for (let question = 2; question <= 5; question += 1) {
    await expect(page.getByTestId('quiz-progress')).toContainText(`Check ${question} of 5`);
    await answerCheck(page, 0, 'sure', false);
    if (question === 5) expect(await page.getByTestId('quiz-next').innerText()).toContain('Start retry pass (1)');
    await page.getByTestId('quiz-next').click();
  }

  // Labeled retry pass for Q1: recovering it gives 50% credit instead of 0.
  await expect(page.getByTestId('quiz-runner')).toHaveAttribute('data-pass', 'retry');
  await expect(page.getByTestId('quiz-progress')).toContainText('Retry pass · 1 of 1');
  await expect(page.getByTestId('quiz-pass-badge')).toContainText('Retry pass');
  expect(await submitOption(page, 0, 'sure')).toBe(true);
  await expect(page.getByTestId('feedback-box')).toContainText('Recovered — fixed in the retry pass');
  await expect(page.getByTestId('quiz-next')).toContainText('See my summary');
  await page.getByTestId('quiz-next').click();

  // Mastery: (0.5 + 4 × 1.0) / 5 = 90% → Mastery Pass; XP = 20 + 9 = 29.
  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('mastery-pass')).toHaveAttribute('data-pass', 'true');
  await expect(page.getByTestId('summary-mastery')).toHaveText('0% → 90%');
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('20 min');
  await page.getByTestId('summary-close').click();

  const state1 = await readState(page);
  expect(state1.progress.xp).toBe(29);
  expect(state1.mastery[level1.id]).toMatchObject({ score: 90, bestScore: 90, attempts: 1 });
  expect(state1.progress.masteredSubdivisionIds).toContain(level1.id);
  // Q1 was recovered in the retry pass → no remaining miss is queued for Rusty Check.
  expect(state1.errorLog).toHaveLength(0);
  expect(state1.sessionLogs[0]).toMatchObject({ domain: 'chess', mode: 'lesson', xp: 29, mastered: true });

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 6. Gym / Strength Mode                                                  */
/* ====================================================================== */

test('gym mode: guided off-screen track, drill → check-in → summary, load/XP progression, Too Hard deload', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  const days = daysIncludingToday();
  await completeOnboarding(page, { skill: 'Strength training', level: 'New to it', days });

  await expect(page.getByTestId('domain-badge')).toHaveText('Gym / Strength Mode');
  await expect(page.getByTestId('track-badge')).toHaveText('Guided Schedule + Off-Screen Log');

  const state0 = await readState(page);
  const level1 = state0.tree!.branches[0]!.nodes[0]!;
  const today = localISO(new Date());
  const todayWeekday = weekdayIndex(today);

  // ----- Session 1: teach → example → drill → check-in (Completed) → summary -----
  await openSessionAndLoadLesson(page);
  await expect(page.getByTestId('session-player')).toContainText('Gym / Strength Mode');
  await expect(page.getByTestId('session-player')).toContainText('Guided Schedule + Off-Screen Log');
  await expect(page.getByTestId('lesson-teach')).toContainText('DEMO FALLBACK LESSON');
  await expect(page.getByTestId('player-step')).toContainText('Step 1 of 5 · Teach');

  await advanceToExample(page);
  await expect(page.getByTestId('player-step')).toContainText('Step 2 of 5 · Worked example');
  await expect(page.getByTestId('lesson-example')).toContainText('training example');
  // The guided track states plainly that the app never watches your form.
  await expect(page.getByTestId('lesson-example')).toContainText('never watches your form');
  await page.getByTestId('player-next').click();

  // Drill step: guided logging, never a quiz; tutor hard-locked on the active drill.
  await expect(page.getByTestId('drill-gym')).toBeVisible();
  await expect(page.getByTestId('quiz-runner')).toHaveCount(0);
  await expect(page.getByTestId('player-step')).toContainText('Step 3 of 5 · Drill');
  await expect(page.getByTestId('player-lock-badge')).toContainText('Locked during active quiz');
  await page.getByTestId('player-tutor-toggle').click();
  await expect(page.getByTestId('tutor-locked-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Back to the session' }).click();
  await expect(page.getByTestId('tutor-studio')).toHaveCount(0);

  await expect(page.getByTestId('drill-gym')).toContainText('never uses your camera');
  await expect(page.getByTestId('drill-gym-balance')).toBeVisible();
  await expect(page.getByTestId('drill-gym')).toContainText('20 kg → target 40 kg');
  const blocks = await page.locator('[data-testid^="set-block-"]').count();
  expect(blocks).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId('set-block-1')).toBeEnabled();
  await expect(page.getByTestId('set-block-2')).toBeDisabled();
  await page.getByTestId('set-block-1').click();
  await expect(page.getByTestId('set-block-1')).toContainText('Logged ✓');
  await expect(page.getByTestId('set-block-2')).toBeEnabled();
  await page.getByTestId('set-block-2').click();
  await expect(page.getByTestId('set-block-2')).toContainText('Logged ✓');

  // Rest timer.
  await expect(page.getByTestId('rest-timer')).toContainText('1:30 rest');
  await page.getByTestId('rest-toggle').click();
  await expect(page.getByTestId('rest-toggle')).toContainText('Pause rest');
  await page.getByTestId('rest-toggle').click();
  await expect(page.getByTestId('rest-toggle')).toContainText('Start rest');

  // Pocket card.
  await expect(page.getByTestId('gym-pocket-card')).toContainText('Pocket card');
  await expect(page.getByTestId('gym-pocket-card')).toContainText('Working load: 20 kg · next target 40 kg');

  // Drill exits to check-in (never a dead end).
  await expect(page.getByTestId('player-next')).toContainText('Continue to check-in');
  await page.getByTestId('player-next').click();
  await expect(page.getByTestId('checkin-step')).toBeVisible();
  await expect(page.getByTestId('player-step')).toContainText('Step 4 of 5 · Check-in');
  await expect(page.getByTestId('checkin-continue')).toBeDisabled();
  await expect(page.getByTestId('player-lock-badge')).toHaveCount(0);
  await page.getByTestId('checkin-Completed').click();
  await expect(page.getByTestId('checkin-Completed')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('checkin-continue').click();

  // Summary: Completed → mastery +40, +24 XP, load 20 → 21 kg; target stays 40 kg until the load reaches it.
  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('summary-mastery')).toHaveText('0% → 40%');
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('20 min');
  await expect(page.getByTestId('session-summary')).toContainText('21 kg');
  await expect(page.getByTestId('session-summary')).toContainText('2 sets logged · check-in Completed');
  await page.getByTestId('summary-close').click();
  await expect(page.getByTestId('home')).toBeVisible();

  await expect(page.getByTestId('xp-value')).toHaveCount(0);
  await expect(page.getByTestId('mastery-value')).toHaveText('0%');
  await expect(page.getByTestId('today-minutes')).toContainText('20 / 20 min');
  await expect(page.getByTestId(`week-pill-${todayWeekday}`)).toHaveAttribute('data-status', 'completed');
  const state1 = await readState(page);
  expect(state1.domains.gym).toEqual({ loadStart: 21, loadTarget: 40, deloads: 0 });
  expect(state1.mastery[level1.id]).toMatchObject({ score: 40, bestScore: 40 });
  expect(state1.progress.masteredSubdivisionIds).not.toContain(level1.id);
  expect(state1.sessionLogs[0]).toMatchObject({
    domain: 'gym',
    mode: 'lesson',
    checkIn: 'Completed',
    masteryBefore: 0,
    masteryAfter: 40,
    xp: 24,
    minutes: 20,
    mastered: false,
  });

  // ----- Session 2: check-in Too Hard → load −10% and deload next 3 sessions -----
  await openSessionAndLoadLesson(page);
  await advanceToExample(page);
  await page.getByTestId('player-next').click();
  await expect(page.getByTestId('drill-gym')).toBeVisible();
  await expect(page.getByTestId('drill-gym')).toContainText('21 kg → target 40 kg');
  await page.getByTestId('player-next').click();
  await expect(page.getByTestId('checkin-step')).toBeVisible();
  await page.getByTestId('checkin-Too Hard').click();
  await page.getByTestId('checkin-continue').click();

  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('session-summary')).toContainText('Deload scheduled');
  await expect(page.getByTestId('session-summary')).toContainText('19 kg');
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('20 min');
  await page.getByTestId('summary-close').click();
  await expect(page.getByTestId('home')).toBeVisible();

  const state2 = await readState(page);
  expect(state2.domains.gym).toEqual({ loadStart: 19, loadTarget: 40, deloads: 1 });
  expect(state2.progress.xp).toBe(34);
  expect(state2.mastery[level1.id]).toMatchObject({ bestScore: 40 });
  expect(state2.schedule.deloadCount).toBe(1);
  const deloaded = state2.schedule.sessions.filter((session) => session.intensity === 'deload');
  expect(deloaded).toHaveLength(3);
  for (const session of deloaded) {
    expect(session.date).not.toBe(today);
    expect(session.minutes).toBe(15);
  }
  expect(state2.sessionLogs[1]).toMatchObject({ checkIn: 'Too Hard', xp: 10, masteryAfter: 40, mastered: false });
  expect(state2.errorLog).toHaveLength(0);

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 7. Guitar / Instrument Mode                                             */
/* ====================================================================== */

test('guitar mode: recall + BPM ladder unlocks only after clean passes, metronome/timer, Completed raises BPM, Too Hard lowers it', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  const days = daysIncludingToday();
  await completeOnboarding(page, { skill: 'Guitar', level: 'New to it', days });

  await expect(page.getByTestId('domain-badge')).toHaveText('Guitar / Instrument Mode');
  await expect(page.getByTestId('track-badge')).toHaveText('Interactive Mastery');

  const state0 = await readState(page);
  const level1 = state0.tree!.branches[0]!.nodes[0]!;
  const today = localISO(new Date());

  // ----- Session 1: teach → example → drill → check-in Completed → summary -----
  await openSessionAndLoadLesson(page);
  await expect(page.getByTestId('session-player')).toContainText('Guitar / Instrument Mode');
  await expect(page.getByTestId('session-player')).toContainText('Interactive Mastery');
  await advanceToExample(page);
  await expect(page.getByTestId('lesson-example')).toContainText('metronome');
  await page.getByTestId('player-next').click();

  // Drill: recall checks load live → fail → Demo Fallback; tutor hard-locked.
  await expect(page.getByTestId('drill-guitar')).toBeVisible();
  await expect(page.getByTestId('player-step')).toContainText('Step 3 of 5 · Drill');
  await expect(page.getByTestId('player-lock-badge')).toContainText('Locked during active quiz');
  await expect(page.getByTestId('questions-error')).toBeVisible();
  await page.getByTestId('questions-error-fallback').click();
  await expect(page.getByTestId('quiz-runner')).toBeVisible();
  const recallTotal = await quizTotal(page);
  // Scaled to practice time (33% teach / 67% practice), floored at 3 checks for the 3 tiers.
  expect(recallTotal).toBeGreaterThanOrEqual(3);
  expect(recallTotal).toBeLessThanOrEqual(10);

  // Recall checks must finish before the tempo ladder unlocks.
  await expect(page.getByTestId('log-clean-pass')).toBeDisabled();
  await finishChecks(page, state0, { confidence: 'sure' });
  await expect(page.getByTestId('quiz-runner')).toHaveCount(0);
  await expect(page.getByTestId('recall-done')).toContainText('the tempo ladder is ready');

  // BPM ladder: 60 → 80 → 100. Only the next rung is ever 'ready'; the target stays locked until clean passes below it.
  await expect(page.getByTestId('bpm-ladder')).toContainText('current 60 → target 100');
  await expect(page.getByTestId('ladder-rung-60')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('ladder-rung-80')).toHaveAttribute('data-state', 'locked');
  await expect(page.getByTestId('ladder-rung-100')).toHaveAttribute('data-state', 'locked');
  await expect(page.getByTestId('log-clean-pass')).toContainText('Log clean pass at 60 BPM');

  await page.getByTestId('log-clean-pass').click();
  await expect(page.getByTestId('ladder-rung-60')).toHaveAttribute('data-state', 'clean');
  await expect(page.getByTestId('ladder-rung-80')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('ladder-rung-100')).toHaveAttribute('data-state', 'locked');
  await expect(page.getByTestId('log-clean-pass')).toContainText('Log clean pass at 80 BPM');

  await page.getByTestId('log-clean-pass').click();
  await expect(page.getByTestId('ladder-rung-60')).toHaveAttribute('data-state', 'clean'); // stays clean when raising tempo
  await expect(page.getByTestId('ladder-rung-80')).toHaveAttribute('data-state', 'clean');
  await expect(page.getByTestId('ladder-rung-100')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('log-clean-pass')).toContainText('Log clean pass at 100 BPM');

  await page.getByTestId('log-clean-pass').click();
  await expect(page.getByTestId('ladder-rung-60')).toHaveAttribute('data-state', 'clean');
  await expect(page.getByTestId('ladder-rung-80')).toHaveAttribute('data-state', 'clean');
  await expect(page.getByTestId('ladder-rung-100')).toHaveAttribute('data-state', 'clean');
  await expect(page.getByTestId('log-clean-pass')).toBeDisabled();
  await expect(page.getByTestId('log-clean-pass')).toContainText('Target tempo reached');

  // Metronome + interval timer + take note.
  await page.getByTestId('metronome-toggle').click();
  await expect(page.getByTestId('metronome-toggle')).toContainText('Metronome on · 100 BPM');
  await page.getByTestId('metronome-toggle').click();
  await expect(page.getByTestId('metronome-toggle')).toContainText('Metronome off · 100 BPM');
  await expect(page.getByTestId('interval-timer')).toContainText('1:00');
  await page.getByTestId('interval-toggle').click();
  await expect(page.getByTestId('interval-toggle')).toContainText('Pause');
  await page.getByTestId('interval-toggle').click();
  await expect(page.getByTestId('interval-toggle')).toContainText('Start');
  await page.getByTestId('take-note').fill('Take 3 at 100 BPM clean; chord change still rushed');

  // Check-in → Completed.
  await page.getByTestId('player-next').click();
  await expect(page.getByTestId('checkin-step')).toBeVisible();
  await expect(page.getByTestId('player-step')).toContainText('Step 4 of 5 · Check-in');
  await page.getByTestId('checkin-Completed').click();
  await page.getByTestId('checkin-continue').click();

  // Summary: tempo 63 BPM (60 + 5%), target stays 100, +24 XP, mastery +40.
  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('summary-mastery')).toHaveText('0% → 40%');
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('20 min');
  await expect(page.getByTestId('session-summary')).toContainText('Tempo');
  await expect(page.getByTestId('session-summary')).toContainText('63 BPM');
  await expect(page.getByTestId('session-summary')).toContainText('Target tempo passed cleanly');
  await page.getByTestId('summary-close').click();
  await expect(page.getByTestId('home')).toBeVisible();

  await expect(page.getByTestId('xp-value')).toHaveCount(0);
  await expect(page.getByTestId('mastery-value')).toHaveText('0%');
  await expect(page.getByTestId('today-minutes')).toContainText('20 / 20 min');
  const state1 = await readState(page);
  expect(state1.domains.guitar).toEqual({ bpmStart: 63, bpmTarget: 100, cleanPasses: 1 });
  expect(state1.mastery[level1.id]).toMatchObject({ score: 40, bestScore: 40 });
  expect(state1.progress.masteredSubdivisionIds).not.toContain(level1.id);
  expect(state1.sessionLogs[0]).toMatchObject({
    domain: 'guitar',
    checkIn: 'Completed',
    masteryAfter: 40,
    xp: 24,
    minutes: 20,
    mastered: false,
  });

  // ----- Session 2: check-in Too Hard → bpmStart −8 and next 3 sessions deloaded -----
  await openSessionAndLoadLesson(page);
  await advanceToExample(page);
  await page.getByTestId('player-next').click();
  await expect(page.getByTestId('drill-guitar')).toBeVisible();
  await expect(page.getByTestId('bpm-ladder')).toContainText('current 63 → target 100');
  await page.getByTestId('player-next').click(); // exit drill without needing another clean pass
  await expect(page.getByTestId('checkin-step')).toBeVisible();
  await page.getByTestId('checkin-Too Hard').click();
  await page.getByTestId('checkin-continue').click();

  await expect(page.getByTestId('session-summary')).toBeVisible();
  await expect(page.getByTestId('session-summary')).toContainText('Deload scheduled');
  await expect(page.getByTestId('session-summary')).toContainText('55 BPM');
  await expect(page.getByTestId('summary-xp')).toHaveCount(0);
  await expect(page.getByTestId('summary-minutes')).toHaveText('20 min');
  await page.getByTestId('summary-close').click();
  await expect(page.getByTestId('home')).toBeVisible();

  const state2 = await readState(page);
  expect(state2.domains.guitar).toEqual({ bpmStart: 55, bpmTarget: 100, cleanPasses: 1 });
  expect(state2.progress.xp).toBe(34);
  expect(state2.schedule.deloadCount).toBe(1);
  const deloaded = state2.schedule.sessions.filter((session) => session.intensity === 'deload');
  expect(deloaded).toHaveLength(3);
  for (const session of deloaded) {
    expect(session.date).not.toBe(today);
    expect(session.minutes).toBe(15);
  }
  expect(state2.sessionLogs[1]).toMatchObject({ checkIn: 'Too Hard', xp: 10, masteryAfter: 40, mastered: false });

  expect(errors).toEqual([]);
});

/* ====================================================================== */
/* 8. Tutor page, Settings, terrain slots, exports, resets                 */
/* ====================================================================== */

test('tutor studio, settings edit/regenerate/terrain/export/reset flows and route guards', async ({ page }) => {
  const errors = trackErrors(page);
  await mockLiveOutage(page);
  await completeOnboarding(page);

  // ----- Scoped AI Tutor page -----
  await navTo(page, 'AI Tutor');
  await expect(page.getByTestId('tutor-page')).toBeVisible();
  await expect(page.getByTestId('tutor-unlocked-badge')).toBeVisible();
  await page.getByTestId('tutor-input').fill('How do I practise this daily?');
  await page.getByTestId('tutor-ask').click();
  await expect(page.getByTestId('tutor-error')).toBeVisible();
  const tutorErrorText = await page.getByTestId('tutor-error').innerText();
  expect(tutorErrorText).not.toContain('{');
  await page.getByTestId('tutor-fallback').click();
  await expect(page.getByTestId('tutor-msg-assistant')).toContainText('DEMO FALLBACK');
  await expect(page.getByTestId('tutor-msg-assistant').locator('ol.tutor-steps li')).toHaveCount(3);
  await expect(page.getByTestId('tutor-msg-assistant')).toContainText('Check yourself:');

  // ----- Edit setup route + Cancel -----
  await page.goto('/setup?edit=1');
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await expect(page.getByTestId('onboarding')).toContainText('Refresh your study plan');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId('settings')).toBeVisible();

  // ----- Settings profile summary -----
  await expect(page.getByTestId('settings-profile')).toContainText('Python');
  await expect(page.getByTestId('settings-profile')).toContainText('DEMO FALLBACK');
  await expect(page.getByTestId('settings-profile')).toContainText('Full curriculum');
  await expect(page.getByTestId('settings-profile')).toContainText('drift.path.state.v3');
  await expect(page.getByTestId('settings-gate')).toHaveAttribute('data-status', 'feasible');

  // ----- Terrain: developer image-slot form is hidden from the main UI; default scenic terrain still loads -----
  await expect(page.getByTestId('settings-terrain')).toHaveCount(0);
  await expect(page.locator('[data-testid^="terrain-input-"]')).toHaveCount(0);
  await expect(page.getByTestId('terrain-save')).toHaveCount(0);
  await navTo(page, 'Learn');
  await expect(page.getByTestId('learn')).toBeVisible();
  await expect(page.locator('[data-biome-tier="0"] img.biome-terrain-img')).toHaveAttribute('src', /\/terrain\/biome-1\.webp$/);
  await expect(page.locator('img.biome-terrain-img')).toHaveCount(5);
  await expect
    .poll(async () =>
      page
        .locator('[data-biome-tier="0"] img.biome-terrain-img')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);

  // ----- Settings: refresh roadmap (live fails → explicit Demo Fallback) -----
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('settings')).toBeVisible();
  await page.getByTestId('regenerate-tree').click();
  await expect(page.getByTestId('regen-error')).toBeVisible();
  expect(await page.getByTestId('regen-error').innerText()).not.toContain('{');
  await page.getByTestId('regen-fallback').click();
  await expect(page.getByTestId('toast')).toContainText('Demo Fallback roadmap loaded');
  await expect(page.getByTestId('regen-error')).toHaveCount(0);
  const afterRegen = await readState(page);
  expect(afterRegen.treeMeta).toMatchObject({ source: 'fallback', cached: false });
  expect(afterRegen.progress.xp).toBe(0);
  // The regenerated roadmap scales to the saved profile's deadline + daily minutes (3 days/week here).
  const regenRange = expectedPlanRange(afterRegen.profile, localISO(new Date()));
  const regenLevels = await totalTreeNodes(afterRegen.tree);
  expect(regenLevels).toBeGreaterThanOrEqual(regenRange.min);
  expect(regenLevels).toBeLessThanOrEqual(regenRange.max);

  // ----- Export progress JSON (no credential fields) -----
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-data').click()]);
  expect(download.suggestedFilename()).toBe('learn-easy-python-progress.json');
  const exported = JSON.parse(await readFile(await download.path(), 'utf8')) as Record<string, unknown>;
  expect(exported).toMatchObject({
    app: 'Learn Easy',
    version: 3,
    learnerName: 'Pranav',
    totalLevels: await totalTreeNodes(afterRegen.tree),
    masteredLevels: 0,
    xp: 0,
    streak: 0,
    asOf: localISO(new Date()),
  });
  expect((exported.profile as { skill: string }).skill).toBe('Python');
  expect(Array.isArray(exported.sessionLogs)).toBe(true);
  expect(Array.isArray(exported.errorLog)).toBe(true);
  expect(typeof exported.exportedAt).toBe('string');
  const exportText = JSON.stringify(exported).toLowerCase();
  expect(exportText).not.toContain('apikey');
  expect(exportText).not.toContain('gemini');

  // ----- Reset progress (keeps roadmap/profile) -----
  await page.getByTestId('reset-progress').click();
  await expect(page.getByTestId('confirm-box')).toBeVisible();
  await page.getByTestId('confirm-reset').click();
  await expect(page.getByTestId('toast')).toContainText('Progress reset');
  expect((await readState(page)).progress.xp).toBe(0);

  // ----- Reset everything → wipes state, caches and returns to landing; guards hold -----
  await page.getByTestId('reset-everything').click();
  await expect(page.getByTestId('confirm-box')).toBeVisible();
  await page.getByTestId('confirm-reset').click();
  await expect(page.getByTestId('landing')).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)).toBeNull();

  await page.goto('/app');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('landing')).toBeVisible();
  await page.goto('/setup');
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await expect(page.getByTestId('onboarding-progress')).toContainText('Step 1 of 6');

  expect(errors).toEqual([]);
});
