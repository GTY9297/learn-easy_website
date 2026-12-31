/* Drift.Path — Session Player state machines + pure commit reducer.
 *
 * Steps per mode:
 *   cognitive / chess : teach → example → quiz → summary
 *   gym / guitar      : teach → example → drill → checkin → summary
 *
 * The AI Tutor is hard-locked while `step === 'quiz' || step === 'drill'`
 * (active recall / active drill) and unlocked on teach, example, summary,
 * checkin and review.
 */

import type {
  AppState,
  ErrorLogItem,
  QuizAttempt,
  QuizQuestion,
  SessionCommit,
  SessionStep,
  SkillDomain,
} from '../types';
import { todayISO } from './date';
import { applyRustyReview, isMasteredScore, masteryScoreFor, recordErrorItem, xpForLesson, xpForRustyChecks } from './mastery';
import { errorItemId, nextRustyItem } from './mastery';
import { logFocusedSession, minutesOn } from './progress';
import { deloadUpcomingSessions, markNextSessionSkipped, rescheduleMissedSessions } from './schedule';

export function sessionStepsFor(domain: SkillDomain): SessionStep[] {
  if (domain === 'gym' || domain === 'guitar') return ['teach', 'example', 'drill', 'checkin', 'summary'];
  return ['teach', 'example', 'quiz', 'summary'];
}

/** The AI Tutor is hard-locked during active quiz or active drill only. */
export function isTutorLocked(step: SessionStep | 'review' | null | undefined): boolean {
  return step === 'quiz' || step === 'drill';
}

export function nextStep(current: SessionStep, steps: SessionStep[]): SessionStep {
  const index = steps.indexOf(current);
  if (index < 0 || index >= steps.length - 1) return steps[steps.length - 1] ?? 'summary';
  return steps[index + 1]!;
}

export function stepProgressLabel(step: SessionStep, steps: SessionStep[]): string {
  const index = steps.indexOf(step);
  const label: Record<SessionStep, string> = {
    teach: 'Teach',
    example: 'Worked example',
    quiz: 'Active recall',
    drill: 'Drill',
    checkin: 'Check-in',
    summary: 'Summary',
  };
  return `Step ${Math.max(1, index + 1)} of ${steps.length} · ${label[step]}`;
}

/* ---------- Chess Mode (beta/experimental): five built-in positions ---------- */

export interface ChessPosition {
  id: string;
  prompt: string;
  diagram: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  hint: string;
}

/**
 * Built-in educational positions. They are simplified, clearly-labelled
 * tactical motifs — not engine-verified puzzle IDs. Chess Mode is beta.
 */
export const CHESS_POSITIONS: ChessPosition[] = [
  {
    id: 'chess-back-rank',
    prompt: 'White to move. Black’s back rank is weak and the rook on d8 is tied to defence. What is the strongest move?',
    diagram: '8/5ppk/8/8/8/2Q5/5PPP/4R1K1 w — White: Kg1 Qc3 Re1, pawns f2 g2 h2 · Black: Kh7, pawns f7 g7',
    options: ['Re8! — invade the back rank with check threat', 'Qc2 — retreat the queen to safety', 'h4 — gain space on the kingside', 'Re3 — defend the third rank'],
    answerIndex: 0,
    explanation: 'Re8 leaps onto the weak back rank: Black has no piece able to challenge the rook, and Qc7/Qc8 ideas follow. Retreating or making a quiet pawn move lets Black consolidate.',
    hint: 'Look at which side’s first rank has no defenders at all.',
  },
  {
    id: 'chess-fork',
    prompt: 'White to move. Black’s king and queen are loose on the g-file and d8. Which move creates a double attack?',
    diagram: '3q2k1/5ppp/8/8/4N3/8/5PPP/6K1 w — White: Kg1 Ne4, pawns f2 g2 h2 · Black: Kg8 Qd8, pawns f7 g7 h7',
    options: ['Nf6+ — check the king and attack the queen next', 'Nd6 — centralise the knight quietly', 'Nc3 — bring the knight to the queenside', 'Kg2 — improve the king first'],
    answerIndex: 0,
    explanation: 'Nf6+ forces the king to move, and the knight then eyes d7/f7/e8 squares around the loose queen; the forcing check seizes the initiative while quiet moves let Black coordinate.',
    hint: 'Find the check that also attacks a loose piece.',
  },
  {
    id: 'chess-pin',
    prompt: 'White to move. Both sides have castled short and the f-pawn is the weakest point. Which move activates the queen toward the kingside?',
    diagram: '3q3k/5ppp/8/8/8/5N2/5PPP/3Q2K1 w — White: Kg1 Qd1 Nf3, pawns f2 g2 h2 · Black: Kh8 Qd8, pawns f7 g7 h7',
    options: ['Qd6 — active queen, eyeing the f-pawn and seventh rank', 'Qxd8+ — trade queens immediately', 'Kg2 — wait and see', 'h3 — create luft'],
    answerIndex: 0,
    explanation: 'With queens still on, Qd6 activates the queen toward the weakened kingside and eyes the seventh rank; a premature trade lets Black breathe.',
    hint: 'Ask which move makes your most valuable piece more active without giving anything away.',
  },
  {
    id: 'chess-opposition',
    prompt: 'King-and-pawn endgame: White king on e5, pawn on e4; Black king on e7; White to move. Which move takes the opposition?',
    diagram: '8/4k3/8/4K3/4P3/8/8/8 w — White: Ke5, pawn e4 · Black: Ke7',
    options: ['Kd5 — step around to outflank', 'e5 — push the pawn immediately', 'Kf4 — retreat toward the centre', 'Kf5 — mirror the black king'],
    answerIndex: 0,
    explanation: 'Kd5 sidesteps to outflank: if Black mirrors with …Kd7, then e5 wins the opposition and the pawn advances. Pushing e5 too early lets Black hold the draw.',
    hint: 'In king-and-pawn endings, going straight forward is rarely the way — step sideways.',
  },
  {
    id: 'chess-mate-net',
    prompt: 'White to move. The black king is boxed in on h8 by its own pawns. Which move delivers checkmate?',
    diagram: '7k/6pp/8/8/8/8/5PPP/R5K1 w — White: Kg1 Ra1, pawns f2 g2 h2 · Black: Kh8, pawns g7 h7',
    options: ['Ra8# — mate on the back rank', 'Ra7 — capture the seventh rank slowly', 'Kg2 — improve the king', 'h4 — create space'],
    answerIndex: 0,
    explanation: 'Ra8 is check along the eighth rank. The king cannot move to g8 (covered by the rook) and g7/h7 are blocked by its own pawns — checkmate.',
    hint: 'The king has no escape squares because of its own pawns — deliver check on the rank behind it.',
  },
];

export function chessQuestions(count = CHESS_POSITIONS.length): QuizQuestion[] {
  const take = Math.max(1, Math.min(CHESS_POSITIONS.length, Math.round(count)));
  return CHESS_POSITIONS.slice(0, take).map((position) => ({
    id: position.id,
    prompt: `${position.prompt}\n\nPosition: ${position.diagram}`,
    options: position.options,
    answerIndex: position.answerIndex,
    explanation: position.explanation,
    hint: position.hint,
  }));
}

/* ---------- Rusty Check injection ---------- */

/**
 * Prepend due Rusty Checks (Leitner spaced queue) to a lesson's checks and
 * keep the original list intact after them. Due items are deduplicated.
 */
export function withRustyChecks(
  questions: QuizQuestion[],
  errorLog: ErrorLogItem[],
  today: string,
  maxRusty = 2,
): { questions: QuizQuestion[]; rustyIds: string[] } {
  const due = errorLog
    .filter((item) => !item.resolved && item.dueDate <= today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.box - b.box || a.id.localeCompare(b.id))
    .slice(0, maxRusty);
  const rustyIds = due.map((item) => item.id);
  const seen = new Set(due.map((item) => item.question.id));
  const injected = due.map((item) => ({ ...item.question, id: `rusty-${item.question.id}` }));
  const rest = questions.filter((q) => !seen.has(q.id));
  return { questions: [...injected, ...rest], rustyIds };
}

/** Fetch one due Rusty Check for the Home dashboard trigger. */
export function pickRustyCheck(errorLog: ErrorLogItem[], today: string): ErrorLogItem | null {
  return nextRustyItem(errorLog, today);
}

/* ---------- Pure session commit ---------- */

export interface CommitResult {
  state: AppState;
  masteryBefore: number;
  masteryAfter: number;
  mastered: boolean;
  xp: number;
  /** Score >= 72%: day credited, misses queued for Rusty Checks. */
  masteryPass: boolean;
  /** Main-queue checks answered correctly on the first try. */
  firstTryCorrect: number;
  /** First-try misses recovered during the retry pass. */
  recoveredCorrect: number;
  /** First-try misses that were not recovered (queued for Rusty Checks). */
  remainingMisses: number;
  /** Newly mastered node id, when the lesson crossed the mastery threshold. */
  newlyMasteredNodeId?: string;
  bpmAfter?: number;
  loadAfter?: number;
}

function bumpGymLoad(load: number, target: number): number {
  if (load <= 0) return load;
  const next = Math.round(load * 1.05);
  return Math.min(Math.max(next, load + 1), Math.max(target * 3, load + 1));
}

function dropGymLoad(load: number): number {
  return Math.max(5, Math.round(load * 0.9));
}

/**
 * Commit a finished session: mastery (confidence-weighted best-of), progress
 * minutes/XP/streak, Leitner error log updates, weekly schedule status,
 * deload handling on Too Hard, and domain load/BPM progression.
 */
export function commitSessionState(state: AppState, commit: SessionCommit, today: string = todayISO()): CommitResult {
  const { session, domain, attempts, checkIn } = commit;
  const masteryBefore = state.mastery[session.nodeId]?.bestScore ?? 0;

  const lessonAttempts = attempts.filter((attempt) => !attempt.rusty && attempt.pass !== 'retry');
  const retryLessonAttempts = attempts.filter((attempt) => !attempt.rusty && attempt.pass === 'retry');
  const rustyAttempts = attempts.filter((attempt) => attempt.rusty);

  // --- Retry pass: a main-queue miss recovered in the end-of-lesson retry
  // pass is fixed in-session; only the misses that stay wrong are queued for
  // Rusty Checks (never re-ask a wrong answer inline in the main queue).
  const recoveredIds = new Set(
    retryLessonAttempts.filter((attempt) => attempt.firstTryCorrect).map((attempt) => attempt.question.id),
  );
  const mainWrong = lessonAttempts.filter((attempt) => !attempt.firstTryCorrect);
  const recoveredAttempts = mainWrong.filter((attempt) => recoveredIds.has(attempt.question.id));
  const remainingMisses = mainWrong.filter((attempt) => !recoveredIds.has(attempt.question.id));
  const firstTryCorrectCount = lessonAttempts.length - mainWrong.length;
  const recoveredCorrectCount = recoveredAttempts.length;

  // --- Error log: record remaining misses, apply Rusty Check reviews once per item.
  let errorLog = state.errorLog;
  for (const attempt of remainingMisses) {
    errorLog = recordErrorItem(errorLog, {
      nodeId: session.nodeId,
      lessonTitle: session.nodeTitle,
      question: attempt.question,
      today,
    });
  }
  let rustyCorrect = 0;
  const rustyByQuestion = new Map<string, QuizAttempt[]>();
  for (const attempt of rustyAttempts) {
    const key = attempt.question.id.replace(/^rusty-/, '');
    const list = rustyByQuestion.get(key) ?? [];
    list.push(attempt);
    rustyByQuestion.set(key, list);
  }
  for (const [itemId, list] of rustyByQuestion) {
    const target = errorLog.find((item) => item.id === itemId || item.question.id === itemId);
    if (!target) continue;
    // A rusty item can get one main attempt and one retry attempt; the last
    // answer (the retry when present) decides whether it was recalled.
    const effectiveCorrect = list[list.length - 1]!.firstTryCorrect;
    const result = applyRustyReview(errorLog, target.id, effectiveCorrect, today);
    errorLog = result.errorLog;
    if (effectiveCorrect) rustyCorrect += 1;
  }
  const rustyReviewedCount = rustyByQuestion.size;

  // --- Mastery score: adaptive main-queue score (confidence-weighted first
  // tries + 0.5 credit for retry-recovered misses). Guided modes (gym /
  // guitar) grow mastery from the learner's own check-in instead: Completed
  // +40, Partial +20, Too Hard / Skipped +0.
  let score: number;
  if (domain === 'gym' || domain === 'guitar') {
    const checkInGain = commit.checkIn === 'Completed' ? 40 : commit.checkIn === 'Partial' ? 20 : 0;
    score = Math.min(100, masteryBefore + checkInGain);
  } else {
    score =
      lessonAttempts.length > 0 || retryLessonAttempts.length > 0
        ? masteryScoreFor([...lessonAttempts, ...retryLessonAttempts])
        : Math.max(masteryBefore, commit.masteryAfter || 0);
  }
  const masteryAfter = Math.max(masteryBefore, score);
  const mastered = isMasteredScore(masteryAfter);
  const masteryPass = mastered;
  const newlyMastered = mastered && !state.progress.masteredSubdivisionIds.includes(session.nodeId);

  // Guided modes have no quiz attempts: their check-in-derived mastery is the
  // performance score that drives lesson XP.
  const xpScore = domain === 'gym' || domain === 'guitar' ? masteryAfter : score;
  const xp =
    (session.mode === 'rusty' ? 0 : session.mode === 'review' ? 10 : xpForLesson(xpScore, commit.checkIn)) +
    xpForRustyChecks(rustyCorrect);

  // --- Progress: minutes, XP, streak, mastered node.
  const minutes = Math.max(1, Math.round(commit.minutes || state.profile.minutesPerSession));
  const progress = logFocusedSession(state.progress, {
    today,
    minutes,
    xp,
    ...(newlyMastered ? { masteredNodeId: session.nodeId } : {}),
  });

  // --- Schedule: mark today's session, handle Too Hard deload / Skipped reschedule.
  // Review sessions replay a mastered level and never rewrite today's
  // schedule; only the frontier lesson credits the day (Mastery Pass).
  let schedule = state.schedule;
  const todayIndex =
    session.mode === 'rusty' || session.mode === 'review'
      ? -1
      : schedule.sessions.findIndex((s) => s.date === today && (s.status === 'scheduled' || s.status === 'partial'));
  if (todayIndex >= 0) {
    const guided = domain === 'gym' || domain === 'guitar';
    const status =
      checkIn === 'Skipped'
        ? 'skipped'
        : checkIn === 'Partial'
          ? 'partial'
          : guided || masteryPass
            ? 'completed'
            : 'partial';
    const sessions = [...schedule.sessions];
    sessions[todayIndex] = { ...sessions[todayIndex]!, status };
    schedule = { ...schedule, sessions };
  }
  if (checkIn === 'Too Hard') {
    schedule = deloadUpcomingSessions(schedule, today, 3).schedule;
  }
  if (checkIn === 'Skipped') {
    const skipped = markNextSessionSkipped(schedule, today);
    schedule = skipped.schedule;
    schedule = rescheduleMissedSessions(schedule, today).schedule;
  }

  // --- Domains: load / BPM progression & deload.
  const domains = {
    gym: { ...state.domains.gym },
    guitar: { ...state.domains.guitar },
  };
  let bpmAfter: number | undefined;
  let loadAfter: number | undefined;
  if (domain === 'gym') {
    if (checkIn === 'Completed') {
      // Progressive overload: +5% load (at least +1 kg) and keep the target at least 5 kg ahead.
      domains.gym.loadStart = bumpGymLoad(domains.gym.loadStart, domains.gym.loadTarget);
      domains.gym.loadTarget = Math.max(domains.gym.loadTarget, domains.gym.loadStart + 5);
    } else if (checkIn === 'Too Hard') {
      domains.gym.loadStart = dropGymLoad(domains.gym.loadStart);
      domains.gym.deloads += 1;
    }
    domains.gym.loadTarget = Math.max(domains.gym.loadTarget, domains.gym.loadStart);
    loadAfter = domains.gym.loadStart;
  }
  if (domain === 'guitar') {
    if (checkIn === 'Completed') {
      domains.guitar.cleanPasses += 1;
      // Climb the BPM ladder one step at a time; only raise the target once the current one is reached.
      const step = Math.max(2, Math.round(domains.guitar.bpmStart * 0.05));
      domains.guitar.bpmStart = Math.min(240, domains.guitar.bpmStart + step);
      if (domains.guitar.bpmStart >= domains.guitar.bpmTarget) {
        domains.guitar.bpmTarget = Math.min(260, domains.guitar.bpmTarget + 8);
      }
    } else if (checkIn === 'Too Hard') {
      domains.guitar.bpmStart = Math.max(30, domains.guitar.bpmStart - 8);
    }
    bpmAfter = domains.guitar.bpmStart;
  }

  // --- Mastery record: keeps best score + first-try vs recovered counts.
  const previous = state.mastery[session.nodeId];
  const mastery = {
    ...state.mastery,
    [session.nodeId]: {
      nodeId: session.nodeId,
      score,
      bestScore: masteryAfter,
      attempts: (previous?.attempts ?? 0) + 1,
      lastDate: today,
      firstTryCorrect: (previous?.firstTryCorrect ?? 0) + firstTryCorrectCount,
      recoveredCorrect: (previous?.recoveredCorrect ?? 0) + recoveredCorrectCount,
    },
  };

  const mistakesFixed = recoveredAttempts.map((attempt) => attempt.question.prompt.slice(0, 100));

  const logEntry = {
    id: `log-${session.nodeId}-${today}-${state.sessionLogs.length + 1}`,
    date: today,
    nodeId: session.nodeId,
    nodeTitle: session.nodeTitle,
    domain,
    mode: session.mode,
    masteryBefore,
    masteryAfter,
    minutes,
    xp,
    mastered,
    ...(checkIn ? { checkIn } : {}),
    rustyChecks: rustyReviewedCount,
    mistakesFixed,
    firstTryCorrect: firstTryCorrectCount,
    recoveredCorrect: recoveredCorrectCount,
    masteryPass,
  };

  return {
    state: {
      ...state,
      progress,
      schedule,
      mastery,
      errorLog,
      domains,
      sessionLogs: [...state.sessionLogs, logEntry] as AppState['sessionLogs'],
    },
    masteryBefore,
    masteryAfter,
    mastered,
    xp,
    masteryPass,
    firstTryCorrect: firstTryCorrectCount,
    recoveredCorrect: recoveredCorrectCount,
    remainingMisses: remainingMisses.length,
    ...(newlyMastered ? { newlyMasteredNodeId: session.nodeId } : {}),
    ...(bpmAfter !== undefined ? { bpmAfter } : {}),
    ...(loadAfter !== undefined ? { loadAfter } : {}),
  };
}

/** Today's done-vs-goal summary used by Home. */
export function todayBudget(state: AppState, today: string): { done: number; goal: number; remaining: number; percent: number } {
  const done = minutesOn(state.progress, today);
  const goal = state.profile.minutesPerSession;
  return { done, goal, remaining: Math.max(0, goal - done), percent: goal > 0 ? Math.min(100, Math.round((done / goal) * 100)) : 0 };
}

/** Build a Rusty Check quiz attempt from the Home trigger without launching a full lesson. */
export function rustyAttemptFrom(errorLog: ErrorLogItem[], itemId: string, confidence: 'sure' | 'guess', firstTryCorrect: boolean): { errorLog: ErrorLogItem[]; attempt: QuizAttempt } | null {
  const item = errorLog.find((entry) => entry.id === itemId);
  if (!item) return null;
  return {
    errorLog,
    attempt: { question: item.question, confidence, firstTryCorrect, rusty: true },
  };
}

export function errorItemFor(errorLog: ErrorLogItem[], nodeId: string, questionId: string): ErrorLogItem | undefined {
  return errorLog.find((item) => item.id === errorItemId(nodeId, questionId));
}
