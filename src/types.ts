/* Drift.Path — skill mastery platform domain types (Round 3).
 *
 * One vocabulary shared by the browser, the pure logic modules in src/lib and
 * the server routes in server/ai.ts. No mascot, no provider keys, no Node APIs.
 */

export const LEVELS = ['New to it', 'Know the basics', 'Comfortable', 'Advanced'] as const;
export type Level = (typeof LEVELS)[number];

export const GOALS = ['Build a habit', 'Finish a project', 'Level up at work', 'Learn for fun'] as const;
export type Goal = (typeof GOALS)[number];

export const DEADLINE_CHOICES = ['1 month', '6 months', '1 year', 'custom'] as const;
export type DeadlineChoice = (typeof DEADLINE_CHOICES)[number];

export interface Deadline {
  choice: DeadlineChoice;
  /** Target finish date (YYYY-MM-DD). Always present once resolved. */
  targetDate: string;
  /** Present when choice === 'custom' and the learner entered a number of months. */
  customMonths?: number;
}

export const TIME_OF_DAY = ['morning', 'afternoon', 'evening', 'anytime'] as const;
export type TimeOfDay = (typeof TIME_OF_DAY)[number];

export const ACTIVE_DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** full = the whole curriculum; core = trimmed essentials (55% of the demand). */
export const SCOPE_MODES = ['full', 'core'] as const;
export type ScopeMode = (typeof SCOPE_MODES)[number];

export interface Profile {
  skill: string;
  level: Level;
  goal: Goal;
  deadline: Deadline;
  /** Minutes for one focused session. */
  minutesPerSession: number;
  /** Time-of-day anchor that powers the implementation intention + .ics clock time. */
  timeOfDay: TimeOfDay;
  /** Selected weekdays, Monday = 0 … Sunday = 6. Never empty. */
  activeDays: number[];
  /** Convenience mirror of activeDays.length (1–7). */
  activeDaysPerWeek: number;
  scope: ScopeMode;
}

/* ---------- Skill domains, execution modes & tracks ---------- */

export const SKILL_DOMAINS = ['cognitive', 'chess', 'gym', 'guitar'] as const;
export type SkillDomain = (typeof SKILL_DOMAINS)[number];

export const TRACK_MODES = ['interactive', 'guided'] as const;
export type TrackMode = (typeof TRACK_MODES)[number];

export const TRACK_MODE_LABEL: Record<TrackMode, string> = {
  interactive: 'Interactive Mastery',
  guided: 'Guided Schedule + Off-Screen Log',
};

export const DOMAIN_LABEL: Record<SkillDomain, string> = {
  cognitive: 'Cognitive Mode',
  chess: 'Chess Mode · Beta',
  gym: 'Gym / Strength Mode',
  guitar: 'Guitar / Instrument Mode',
};

/* ---------- Learning Tree (AI-tailored, bounded) ---------- */

export interface LearningTreeNode {
  id: string;
  title: string;
}

export interface LearningTreeBranch {
  id: string;
  title: string;
  nodes: LearningTreeNode[];
}

export interface LearningTree {
  goal: string;
  learnerName: string;
  startingLevel: string;
  constraints: string[];
  /** Session budget the roadmap was scaled for (drives depth + quiz length). */
  minutesPerSession: number;
  branches: LearningTreeBranch[];
  prereqs: string[];
}

export interface TreeInput {
  skill: string;
  level: string;
  goal: string;
  /** Human-readable deadline passed to the generator, e.g. "6 months · by Jun 29, 2027". */
  deadline: string;
  constraints: string[];
  learnerName: string;
  /** Minutes per focused session (5–120). Scales depth, level count and quiz length. */
  minutesPerSession: number;
  /** Active days per week (1–7) used for the dynamic checks/drill budget. */
  activeDaysPerWeek: number;
  /** Full curriculum or trimmed core essentials. */
  scope: ScopeMode;
}

export const TREE_CONSTRAINTS = ['Skip basics', 'Exam cram', 'Project-first'] as const;
export type TreeConstraint = (typeof TREE_CONSTRAINTS)[number];

export type GenerationSource = 'ai' | 'fallback';

/** Real failure details surfaced to the learner instead of a silent fake success. */
export interface GenerationError {
  code: string;
  reason: string;
  status?: number;
}

export interface TreeMeta {
  source: GenerationSource;
  cached: boolean;
  error?: GenerationError;
  warning?: string;
}

export type LearningTreeSource = GenerationSource;

/**
 * Result of a live tree request. Failures never carry a template tree:
 * the UI must surface the error with Retry, and only build a Demo Fallback
 * tree when the learner/judge explicitly chooses it.
 */
export type LearningTreeResult =
  | { ok: true; tree: LearningTree; cached: boolean; source: GenerationSource }
  | { ok: false; error: GenerationError };

/* ---------- Mastery questions ---------- */

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  /** One progressive hint per lesson (never reveals the answer directly). */
  hint: string;
}

export interface TopicQuizInput extends TreeInput {
  branchId: string;
  branchTitle: string;
  nodeId: string;
  nodeTitle: string;
}

export type QuestionSource = 'ai' | 'demo';

/** Result of a question request; failures carry no fallback questions. */
export type TopicQuestionsResult =
  | { ok: true; questions: QuizQuestion[]; cached: boolean; source: QuestionSource }
  | { ok: false; error: GenerationError };

/* ---------- Lesson + Tutor content (server validated) ---------- */

export interface LessonLink {
  title: string;
  url: string;
}

export interface LessonTeach {
  title: string;
  body: string;
  keyPoints: string[];
  links: LessonLink[];
}

export interface LessonExample {
  title: string;
  scenario: string;
  steps: string[];
  whyItWorks: string;
  commonMistake: string;
}

export interface LessonContent {
  nodeId: string;
  domain: SkillDomain;
  teach: LessonTeach;
  example: LessonExample;
  summary: string[];
}

export interface LessonInput extends TreeInput {
  branchId: string;
  branchTitle: string;
  nodeId: string;
  nodeTitle: string;
  domain: SkillDomain;
}

export type LessonSource = 'ai' | 'demo';

export type LessonResult =
  | { ok: true; lesson: LessonContent; cached: boolean; source: LessonSource }
  | { ok: false; error: GenerationError };

export interface TutorAnswer {
  answer: string;
  steps: string[];
  followUp: string;
  links: LessonLink[];
}

export const TUTOR_STEPS = ['teach', 'example', 'summary', 'checkin', 'review', 'general'] as const;
export type TutorStep = (typeof TUTOR_STEPS)[number];

export interface TutorInput {
  question: string;
  skill: string;
  level: string;
  nodeId: string;
  nodeTitle: string;
  step: TutorStep;
  domain: SkillDomain;
  /** Latest missed question or Rusty Check concept inside the current scope. */
  latestMistake?: string;
}

export type TutorSource = 'ai' | 'demo';

export type TutorResult =
  | { ok: true; answer: TutorAnswer; source: TutorSource }
  | { ok: false; error: GenerationError };

/* ---------- Schedule & timetable ---------- */

export type SessionStatus = 'scheduled' | 'completed' | 'partial' | 'missed' | 'skipped';
export type SessionIntensity = 'normal' | 'deload';

export interface StudySession {
  id: string;
  /** Local calendar date YYYY-MM-DD. */
  date: string;
  /** Monday = 0 … Sunday = 6. */
  weekday: number;
  /** Local clock time HH:MM (floating time in .ics). */
  startTime: string;
  minutes: number;
  focus: string;
  status: SessionStatus;
  intensity: SessionIntensity;
}

export interface ScheduleState {
  startDate: string;
  endDate: string;
  /** active weekday (0–6) -> split focus label. */
  weeklySplit: Record<number, string>;
  sessions: StudySession[];
  deloadCount: number;
  rescheduledMinutes: number;
  rescheduledSessions: number;
  lastRescheduledOn?: string;
}

/* ---------- Retention: mastery, confidence, error log ---------- */

export type Confidence = 'sure' | 'guess';

/** Adaptive session tiers: first third Easy, middle Intermediate, final Expert. */
export type QuestionTier = 'easy' | 'intermediate' | 'expert';
/** Main queue answers first; missed checks return in the separate retry pass. */
export type QuizPass = 'main' | 'retry';

export interface MasteryRecord {
  nodeId: string;
  score: number;
  bestScore: number;
  attempts: number;
  lastDate: string;
  /** Cumulative count of first-try correct main-queue answers. */
  firstTryCorrect?: number;
  /** Cumulative count of main-queue misses recovered in the retry pass. */
  recoveredCorrect?: number;
}

export const LEITNER_MAX_BOX = 5;

export interface ErrorLogItem {
  id: string;
  nodeId: string;
  lessonTitle: string;
  concept: string;
  /** The original question, reused for the Rusty Check. */
  question: QuizQuestion;
  box: number;
  dueDate: string;
  createdAt: string;
  lastReviewedAt?: string;
  resolved: boolean;
  lapses: number;
}

export interface SessionLogEntry {
  id: string;
  date: string;
  nodeId: string;
  nodeTitle: string;
  domain: SkillDomain;
  mode: 'lesson' | 'rusty' | 'review';
  masteryBefore: number;
  masteryAfter: number;
  minutes: number;
  xp: number;
  mastered: boolean;
  checkIn?: CheckInStatus;
  rustyChecks: number;
  mistakesFixed: string[];
  /** Main-queue checks answered correctly on the first try. */
  firstTryCorrect?: number;
  /** Main-queue misses fixed during the retry pass. */
  recoveredCorrect?: number;
  /** Score >= 72% unlocked the Mastery Pass for this session. */
  masteryPass?: boolean;
}

/* ---------- Progress & domain state ---------- */

export interface Progress {
  /** Mastered level ids (kept in the legacy subdivision field name). */
  masteredSubdivisionIds: string[];
  xp: number;
  streak: number;
  lastActiveDate?: string;
  /** Focused minutes logged per YYYY-MM-DD. */
  activityLog: Record<string, number>;
}

export interface DomainState {
  gym: { loadStart: number; loadTarget: number; deloads: number };
  guitar: { bpmStart: number; bpmTarget: number; cleanPasses: number };
}

export const CHECK_INS = ['Completed', 'Partial', 'Too Hard', 'Skipped'] as const;
export type CheckInStatus = (typeof CHECK_INS)[number];

export interface AppState {
  version: 3;
  profile: Profile;
  learnerName: string;
  constraints: string[];
  tree: LearningTree | null;
  treeMeta: TreeMeta | null;
  progress: Progress;
  schedule: ScheduleState;
  mastery: Record<string, MasteryRecord>;
  errorLog: ErrorLogItem[];
  sessionLogs: SessionLogEntry[];
  domains: DomainState;
}

/* ---------- Session Player ---------- */

/** The Session Player is a state machine with exactly these six steps. */
export type SessionStep = 'teach' | 'example' | 'quiz' | 'summary' | 'drill' | 'checkin';

export interface ActiveSession {
  nodeId: string;
  nodeTitle: string;
  branchId: string;
  branchTitle: string;
  number: number;
  mode: 'lesson' | 'rusty' | 'review';
}

export interface QuizAttempt {
  question: QuizQuestion;
  confidence: Confidence;
  firstTryCorrect: boolean;
  /** True when this was the injected Rusty Check rather than a lesson check. */
  rusty?: boolean;
  /** Difficulty tier of a main-queue question (first / middle / final third). */
  tier?: QuestionTier;
  /** 'main' = first pass; 'retry' = end-of-lesson pass for missed checks. */
  pass?: QuizPass;
  /** Retry-pass answers only: true when the missed item was recovered. */
  recovered?: boolean;
}

export interface SessionCommit {
  session: ActiveSession;
  domain: SkillDomain;
  checkIn?: CheckInStatus;
  attempts: QuizAttempt[];
  masteryBefore: number;
  masteryAfter: number;
  minutes: number;
  xp: number;
  mastered: boolean;
  takeNote?: string;
  /** Guitar: the target tempo was passed cleanly during the drill. */
  targetReached?: boolean;
  /** Gym: the drill logged every working set. */
  setsLogged?: number;
}

/* ---------- Routing ---------- */

export type RoutePath = '/' | '/setup' | '/app' | '/timetable' | '/roadmap' | '/learn' | '/tutor' | '/settings';

export type NodeState = 'completed' | 'current' | 'upcoming' | 'locked';

/** Learn map vocabulary (dormant | active | mastered), mapped from NodeState. */
export type LearnNodeState = 'dormant' | 'active' | 'mastered';
