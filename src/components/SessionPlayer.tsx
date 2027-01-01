import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Dumbbell,
  ExternalLink,
  Flag,
  Lightbulb,
  Loader2,
  Lock,
  MessageCircle,
  Music,
  Play,
  RotateCcw,
  Square,
  Timer,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import {
  CHECK_INS,
  DOMAIN_LABEL,
  TRACK_MODE_LABEL,
  type ActiveSession,
  type AppState,
  type CheckInStatus,
  type Confidence,
  type GenerationError,
  type LessonContent,
  type LessonInput,
  type QuizAttempt,
  type QuizQuestion,
  type SessionCommit,
  type SessionStep,
  type SkillDomain,
  type TopicQuizInput,
} from '../types';
import { generateLessonContent, generateTopicQuestions } from '../lib/ai';
import { roadmapPlan } from '../lib/curriculum';
import { detectSkillDomain, gymBalanceReport, trackModeForDomain } from '../lib/domain';
import { masteryScoreFor, summarizeAttempts } from '../lib/mastery';
import {
  MASTERY_PASS_THRESHOLD,
  RETRY_PASS_CAP,
  TIER_LABEL,
  buildSessionBudget,
  isMiniCapstoneLevel,
  tierForQuestion,
} from '../lib/sessionPlan';
import { retryBannerCopy } from '../lib/status';
import { nextRustyItem } from '../lib/mastery';
import { treeInputFrom } from '../lib/input';
import {
  chessQuestions,
  isTutorLocked,
  nextStep,
  sessionStepsFor,
  stepProgressLabel,
  withRustyChecks,
  type CommitResult,
} from '../lib/session';
import { questionLoadingStages, proTips } from '../lib/tips';

import { TutorStudio, type TutorContext } from './TutorStudio';

interface SessionPlayerProps {
  state: AppState;
  session: ActiveSession;
  today: string;
  onClose: () => void;
  onFinish: (commit: SessionCommit) => CommitResult;
}

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface LessonLoadState {
  status: LoadStatus;
  lesson: LessonContent | null;
  error: GenerationError | null;
  source: 'ai' | 'demo' | null;
}

interface QuestionsLoadState {
  status: LoadStatus;
  questions: QuizQuestion[];
  error: GenerationError | null;
  source: 'ai' | 'demo' | 'builtin' | null;
}

const CHECKIN_COPY: Record<CheckInStatus, { label: string; detail: string; tone: string }> = {
  Completed: {
    label: 'Completed',
    detail: 'Finished every block on plan. Progresses load / tempo and counts as a full session.',
    tone: 'leaf',
  },
  Partial: {
    label: 'Partial',
    detail: 'Did some of it. Logs partial minutes and keeps the next session as planned.',
    tone: 'sky',
  },
  'Too Hard': {
    label: 'Too Hard',
    detail: 'Shifts a deload onto the next 3 sessions (−25% minutes; gym load −10%) instead of pushing through.',
    tone: 'amber',
  },
  Skipped: {
    label: 'Skipped',
    detail: 'Marks this session skipped and auto-reschedules the minutes onto upcoming sessions. Goals stay.',
    tone: 'coral',
  },
};

/* ---------- Error banner (shared shape across lesson/questions loaders) ---------- */

function LoadErrorBanner({
  error,
  onRetry,
  onFallback,
  testId,
}: {
  error: GenerationError;
  onRetry: () => void;
  onFallback: () => void;
  testId: string;
}) {
  const banner = retryBannerCopy(error);
  return (
    <div className="banner-error" role="alert" data-testid={testId}>
      <AlertTriangle size={20} aria-hidden="true" />
      <div>
        <strong>{banner.title}</strong>
        <p>{banner.detail}</p>
        <div className="banner-actions">
          <button type="button" className="btn-3d btn-primary btn-sm" data-testid={`${testId}-retry`} onClick={onRetry}>
            <RotateCcw size={14} aria-hidden="true" /> Retry live AI
          </button>
          <button type="button" className="btn-3d btn-void btn-sm" data-testid={`${testId}-fallback`} onClick={onFallback}>
            <Wand2 size={14} aria-hidden="true" /> Demo Fallback
          </button>
        </div>
        <code className="banner-code">{error.code}{error.status ? ` · HTTP ${error.status}` : ''}</code>
      </div>
    </div>
  );
}

/* ---------- Multiple-choice runner (quiz step + guitar recall) ---------- */

interface QuestionRunnerProps {
  questions: QuizQuestion[];
  hintUsed: boolean;
  hintQuestionId: string | null;
  onUseHint: (question: QuizQuestion) => void;
  onAttempt: (attempt: QuizAttempt) => void;
  onComplete: () => void;
  completeLabel: string;
  compact?: boolean;
}

function QuestionRunner({
  questions,
  hintUsed,
  hintQuestionId,
  onUseHint,
  onAttempt,
  onComplete,
  completeLabel,
  compact = false,
}: QuestionRunnerProps) {
  const [pass, setPass] = useState<'main' | 'retry'>('main');
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [confidence, setConfidence] = useState<Confidence | null>(null);
  const [phase, setPhase] = useState<'answer' | 'feedback'>('answer');
  const [retryQueue, setRetryQueue] = useState<QuizQuestion[]>([]);
  const [mainOutcomes, setMainOutcomes] = useState<Record<string, { confidence: Confidence; correct: boolean }>>({});
  const [recoveredIds, setRecoveredIds] = useState<Record<string, boolean>>({});
  const [queuedNow, setQueuedNow] = useState(false);
  const [supportHintId, setSupportHintId] = useState<string | null>(null);

  useEffect(() => {
    setPass('main');
    setIndex(0);
    setSelected(null);
    setConfidence(null);
    setPhase('answer');
    setRetryQueue([]);
    setMainOutcomes({});
    setRecoveredIds({});
    setQueuedNow(false);
  }, [questions]);

  const total = questions.length;
  const activeList = pass === 'main' ? questions : retryQueue;
  const question = activeList[Math.min(index, activeList.length - 1)];
  if (!question) return null;
  const isRusty = question.id.startsWith('rusty-');
  const isLast = index >= activeList.length - 1;
  const tier = pass === 'main' ? tierForQuestion(index, total) : null;
  const correctNow = phase === 'feedback' && selected === question.answerIndex;
  const wrongNow = phase === 'feedback' && selected !== question.answerIndex;
  const canCheck = phase === 'answer' && selected !== null && confidence !== null;

  // Live projection of the adaptive score while the retry pass is running.
  const mainAttempts: QuizAttempt[] = questions.map((item) => ({
    question: item,
    confidence: mainOutcomes[item.id]?.confidence ?? 'sure',
    firstTryCorrect: mainOutcomes[item.id]?.correct ?? false,
    pass: 'main',
  }));
  const retryRecovered: QuizAttempt[] = Object.entries(recoveredIds)
    .filter(([, ok]) => ok)
    .map(([id]) => ({
      question: questions.find((item) => item.id === id) ?? activeList[0]!,
      confidence: 'sure' as Confidence,
      firstTryCorrect: true,
      pass: 'retry' as const,
      recovered: true,
    }));
  const projectedScore = pass === 'retry' ? masteryScoreFor([...mainAttempts, ...retryRecovered]) : 0;
  const canEndEarly = pass === 'retry' && projectedScore >= MASTERY_PASS_THRESHOLD;

  const [promptMain, promptPosition] = question.prompt.split('\n\nPosition: ');

  function resetAnswer() {
    setSelected(null);
    setConfidence(null);
    setPhase('answer');
  }

  function handleCheck() {
    if (!canCheck) return;
    const correct = selected === question.answerIndex;
    if (pass === 'main') {
      onAttempt({
        question,
        confidence: confidence!,
        firstTryCorrect: correct,
        rusty: isRusty,
        ...(tier ? { tier } : {}),
        pass: 'main',
      });
      setMainOutcomes((current) => ({ ...current, [question.id]: { confidence: confidence!, correct } }));
      if (!correct) {
        // Wrong answers go to the retry queue and the queue advances right
        // away — the same check is never re-asked inline.
        const alreadyQueued = retryQueue.some((item) => item.id === question.id);
        const withinCap = retryQueue.length < RETRY_PASS_CAP;
        setQueuedNow(!alreadyQueued && withinCap);
        if (!alreadyQueued && withinCap) setRetryQueue((current) => [...current, question]);
      } else {
        setQueuedNow(false);
      }
    } else {
      onAttempt({
        question,
        confidence: confidence!,
        firstTryCorrect: correct,
        rusty: isRusty,
        pass: 'retry',
        recovered: correct,
      });
      if (correct) setRecoveredIds((current) => ({ ...current, [question.id]: true }));
    }
    setPhase('feedback');
  }

  function handleNext() {
    if (pass === 'main') {
      if (index < total - 1) {
        setIndex((value) => value + 1);
        resetAnswer();
        return;
      }
      if (retryQueue.length > 0) {
        setPass('retry');
        setIndex(0);
        resetAnswer();
        return;
      }
      onComplete();
      return;
    }
    if (index < retryQueue.length - 1) {
      setIndex((value) => value + 1);
      resetAnswer();
      return;
    }
    onComplete();
  }

  const showHint = hintQuestionId === question.id && hintUsed;

  return (
    <div className={`qrunner ${compact ? 'is-compact' : ''} ${pass === 'retry' ? 'is-retry-pass' : ''}`} data-testid="quiz-runner" data-pass={pass}>
      <div className="qrunner-top">
        <span className="qrunner-count" data-testid="quiz-progress">
          {pass === 'retry' ? `Retry pass · ${index + 1} of ${retryQueue.length}` : `${isRusty ? 'Rusty Check' : 'Check'} ${index + 1} of ${total}`}
        </span>
        {pass === 'main' && tier ? (
          <span className={`qrunner-tier is-${tier}`} data-testid="quiz-tier">{TIER_LABEL[tier]}</span>
        ) : (
          <span className="qrunner-pass" data-testid="quiz-pass-badge">Retry pass · fixing missed checks</span>
        )}
        <div className="qrunner-dots" aria-hidden="true">
          {activeList.map((_, dot) => (
            <span key={dot} className={dot < index ? 'is-done' : dot === index ? 'is-current' : ''} />
          ))}
        </div>
      </div>

      {canEndEarly ? (
        <div className="qrunner-early">
          <button type="button" className="btn-3d btn-sky btn-sm" data-testid="mastery-pass-early" onClick={onComplete}>
            End early · Mastery Pass {projectedScore}% unlocked
          </button>
        </div>
      ) : null}

      <div className="quest-asker" data-state={wrongNow ? 'support' : correctNow ? 'correct' : selected !== null ? 'attentive' : 'asking'}>
        
        <div className="quest-bubble" aria-live="polite">
          {wrongNow ? 'Take your time. We can revisit this.' : correctNow ? 'Nice work! Keep going.' : selected !== null ? 'Ready when you are.' : pass === 'retry' ? 'Let’s revisit this one.' : 'What do you think?'}
        </div>
      </div>
      <div className="qrunner-prompt">
        <h3>{promptMain}</h3>
        {promptPosition ? <pre className="chess-diagram">{promptPosition}</pre> : null}
      </div>

      <div className="qrunner-options" role="radiogroup" aria-label="Answer options">
        {question.options.map((option, optionIndex) => {
          const isSelected = selected === optionIndex;
          const isCorrect = phase === 'feedback' && optionIndex === question.answerIndex;
          const isWrong = phase === 'feedback' && isSelected && optionIndex !== question.answerIndex;
          return (
            <button
              key={optionIndex}
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`qoption ${isSelected ? 'is-selected' : ''} ${isCorrect ? 'is-correct' : ''} ${isWrong ? 'is-wrong' : ''}`}
              data-testid={`quiz-option-${optionIndex}`}
              disabled={phase === 'feedback'}
              onClick={() => setSelected(optionIndex)}
            >
              <span className="qoption-badge">{String.fromCharCode(65 + optionIndex)}</span>
              <span className="qoption-text">{option}</span>
              {isCorrect ? <Check size={18} strokeWidth={3} aria-hidden="true" /> : null}
              {isWrong ? <X size={18} strokeWidth={3} aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      {phase === 'answer' ? (
        <>
          <div className="qrunner-confidence" data-testid="confidence-row">
            <span>How sure are you?</span>
            <button
              type="button"
              className={`conf-btn sure ${confidence === 'sure' ? 'is-selected' : ''}`}
              data-testid="confidence-sure"
              aria-pressed={confidence === 'sure'}
              onClick={() => setConfidence('sure')}
            >
              <CheckCircle2 size={15} aria-hidden="true" /> Sure
            </button>
            <button
              type="button"
              className={`conf-btn guess ${confidence === 'guess' ? 'is-selected' : ''}`}
              data-testid="confidence-guess"
              aria-pressed={confidence === 'guess'}
              onClick={() => setConfidence('guess')}
            >
              <Circle size={15} aria-hidden="true" /> Guess
            </button>
            <span className="qrunner-weight">
              {confidence === 'sure' ? 'Correct = 100% credit' : confidence === 'guess' ? 'Correct = 65% credit' : 'Confidence weights mastery'}
            </span>
          </div>
          <div className="qrunner-actions">
            <button
              type="button"
              className="btn-3d btn-void btn-sm"
              data-testid="hint-btn"
              disabled={hintUsed}
              onClick={() => onUseHint(question)}
            >
              <Lightbulb size={15} aria-hidden="true" /> {hintUsed ? 'Hint used (1 per lesson)' : 'Need a hint? (1 per lesson)'}
            </button>
            <button
              type="button"
              className="btn-3d btn-primary"
              data-testid="check-answer"
              disabled={!canCheck}
              onClick={handleCheck}
            >
              Check answer
            </button>
          </div>
        </>
      ) : null}

      {showHint ? (
        <p className="hint-box" data-testid="hint-box">
          <Lightbulb size={15} aria-hidden="true" /> <strong>Hint:</strong> {question.hint}
        </p>
      ) : null}

      {phase === 'feedback' ? (
        <div className={`feedback-box ${correctNow ? 'is-correct' : 'is-wrong'}`} data-testid="feedback-box" data-correct={correctNow ? 'true' : 'false'}>
          <div className="feedback-head">
            {correctNow ? <CheckCircle2 size={20} aria-hidden="true" /> : <XCircle size={20} aria-hidden="true" />}
            <strong>
              {pass === 'retry'
                ? correctNow
                  ? 'Recovered — fixed in the retry pass'
                  : 'Still not right — this returns in your Rusty Checks'
                : correctNow
                  ? 'Correct!'
                  : queuedNow
                    ? 'Not quite — added to the retry queue'
                    : 'Not quite — queued for your Rusty Checks'}
            </strong>
          </div>
          <p>{question.explanation}</p>
          {wrongNow ? (
            <div className="quest-support-hint">
              <button type="button" className="btn-3d btn-void btn-sm" onClick={() => setSupportHintId(question.id)}>
                <Lightbulb size={15} aria-hidden="true" /> Show a hint
              </button>
              {supportHintId === question.id ? <p role="status">{question.hint}</p> : null}
            </div>
          ) : null}
          {wrongNow && pass === 'main' ? (
            <p className="feedback-note">
              {queuedNow
                ? `This check returns in the retry pass after the main queue (up to ${RETRY_PASS_CAP} missed checks). It is never re-asked inline. Misses left after the retry pass enter your Error-Log Rusty Queue.`
                : 'The retry pass is full, so this missed check enters your Error-Log Rusty Queue now.'}
            </p>
          ) : null}
          {wrongNow && pass === 'retry' ? (
            <p className="feedback-note">This missed check now enters your Error-Log Rusty Queue for a spaced Rusty Check.</p>
          ) : null}
          <div className="feedback-actions">
            <button type="button" className="btn-3d btn-primary next-btn" data-testid="quiz-next" onClick={handleNext}>
              {pass === 'main' && isLast
                ? retryQueue.length > 0
                  ? `Start retry pass (${retryQueue.length})`
                  : completeLabel
                : isLast
                  ? completeLabel
                  : 'Next ->'}{' '}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ---------- Guitar mode drill: recall + BPM ladder + metronome + interval timer ---------- */

function useMetronome(active: boolean, bpm: number, onBeat: () => void) {
  const audioRef = useRef<AudioContext | null>(null);
  const onBeatRef = useRef(onBeat);
  onBeatRef.current = onBeat;

  useEffect(() => {
    if (!active) return;
    const interval = window.setInterval(() => {
      onBeatRef.current();
      try {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        audioRef.current ??= new Ctor();
        const ctx = audioRef.current;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.value = 0.04;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.04);
      } catch {
        // Audio is an optional enhancement; the visual beat keeps working.
      }
    }, Math.max(150, Math.round(60_000 / Math.max(30, bpm))));
    return () => window.clearInterval(interval);
  }, [active, bpm]);

  useEffect(() => {
    return () => {
      try {
        void audioRef.current?.close();
      } catch {
        // ignore
      }
    };
  }, []);
}

function bpmLadder(start: number, target: number): number[] {
  const safeStart = Math.max(30, Math.round(start));
  const safeTarget = Math.max(safeStart + 8, Math.round(target));
  const mid = Math.round((safeStart + safeTarget) / 2 / 4) * 4;
  return [...new Set([safeStart, Math.max(safeStart + 4, Math.min(safeTarget - 4, mid)), safeTarget])].sort((a, b) => a - b);
}

function DrillGuitar({
  state,
  questionsState,
  hintUsed,
  hintQuestionId,
  onUseHint,
  onAttempt,
  onRetryQuestions,
  onFallbackQuestions,
  onTargetReached,
  onStartTimer,
  timerLabel,
  timerRunning,
  remaining,
  takeNote,
  onTakeNote,
}: {
  state: AppState;
  questionsState: QuestionsLoadState;
  hintUsed: boolean;
  hintQuestionId: string | null;
  onUseHint: (question: QuizQuestion) => void;
  onAttempt: (attempt: QuizAttempt) => void;
  onRetryQuestions: () => void;
  onFallbackQuestions: () => void;
  onTargetReached: (reached: boolean) => void;
  onStartTimer: () => void;
  timerLabel: string;
  timerRunning: boolean;
  remaining: number;
  takeNote: string;
  onTakeNote: (value: string) => void;
}) {
  const start = state.domains.guitar.bpmStart;
  const target = Math.max(start + 8, state.domains.guitar.bpmTarget);
  const ladder = useMemo(() => bpmLadder(start, target), [start, target]);
  const [cleanIndex, setCleanIndex] = useState(-1);
  const [recallDone, setRecallDone] = useState(false);
  const [beat, setBeat] = useState(false);
  const activeRung = Math.min(ladder.length - 1, cleanIndex + 1);
  const currentBpm = ladder[activeRung] ?? start;
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [intervalLeft, setIntervalLeft] = useState(60);
  const [intervalOn, setIntervalOn] = useState(false);

  useMetronome(metronomeOn, currentBpm, () => setBeat((value) => !value));

  useEffect(() => {
    if (!intervalOn) return;
    const timer = window.setInterval(() => {
      setIntervalLeft((value) => {
        if (value <= 1) {
          setIntervalOn(false);
          return 60;
        }
        return value - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [intervalOn]);

  function logCleanPass() {
    if (cleanIndex >= ladder.length - 1) return;
    const nextIndex = cleanIndex + 1;
    setCleanIndex(nextIndex);
    if (nextIndex === ladder.length - 1) onTargetReached(true);
  }

  const recallReady = recallDone || questionsState.status !== 'ready' || questionsState.questions.length === 0;

  return (
    <div className="drill drill-guitar" data-testid="drill-guitar">
      <div className="drill-block">
        <h3><Music size={18} aria-hidden="true" /> Chord-transition &amp; fretboard recall</h3>
        {questionsState.status === 'loading' || questionsState.status === 'idle' ? (
          <p className="loading-line" role="status"><Loader2 size={15} className="spin" aria-hidden="true" /> Writing recall checks…</p>
        ) : null}
        {questionsState.status === 'error' && questionsState.error ? (
          <LoadErrorBanner error={questionsState.error} onRetry={onRetryQuestions} onFallback={onFallbackQuestions} testId="questions-error" />
        ) : null}
        {questionsState.status === 'ready' && questionsState.questions.length > 0 && !recallDone ? (
          <QuestionRunner
            questions={questionsState.questions}
            hintUsed={hintUsed}
            hintQuestionId={hintQuestionId}
            onUseHint={onUseHint}
            onAttempt={onAttempt}
            onComplete={() => setRecallDone(true)}
            completeLabel="Open tempo ladder ->"
            compact
          />
        ) : null}
        {recallReady ? (
          <p className="stat-note" data-testid="recall-done">
            {recallDone ? 'Recall checks done — the tempo ladder is ready.' : 'No recall checks queued — go straight to the tempo ladder.'}
          </p>
        ) : null}
      </div>

      <div className={`drill-block ${recallReady ? '' : 'is-dimmed'}`} data-testid="bpm-ladder">
        <h3><Timer size={18} aria-hidden="true" /> BPM ladder · current {start} → target {target}</h3>
        <p className="stat-note">
          Clean completion at a rung unlocks the next one. The target tempo unlocks only after a clean pass at every rung below it.
        </p>
        <div className="ladder">
          {ladder.map((bpm, index) => {
            const stateName = index <= cleanIndex ? 'clean' : index === cleanIndex + 1 ? 'ready' : 'locked';
            const label = index === 0 ? 'Start' : index === ladder.length - 1 ? 'Target' : 'Build';
            return (
              <div key={bpm} className={`ladder-rung is-${stateName}`} data-testid={`ladder-rung-${bpm}`} data-state={stateName}>
                <span className="ladder-label">{label}</span>
                <strong>{bpm} BPM</strong>
                <span className="ladder-state">
                  {stateName === 'clean' ? (<><Check size={13} aria-hidden="true" /> Clean</>) : stateName === 'ready' ? 'Ready to attempt' : (<><Lock size={12} aria-hidden="true" /> Locked</>)}
                </span>
              </div>
            );
          })}
        </div>
        <div className="drill-controls">
          <button
            type="button"
            className="btn-3d btn-primary btn-sm"
            data-testid="log-clean-pass"
            disabled={!recallReady || cleanIndex >= ladder.length - 1}
            onClick={logCleanPass}
          >
            <Check size={15} aria-hidden="true" /> {cleanIndex >= ladder.length - 1 ? 'Target tempo reached' : `Log clean pass at ${ladder[activeRung] ?? start} BPM`}
          </button>
          <button
            type="button"
            className={`btn-3d btn-sm ${metronomeOn ? 'btn-danger' : 'btn-void'}`}
            data-testid="metronome-toggle"
            disabled={!recallReady}
            onClick={() => setMetronomeOn((value) => !value)}
          >
            {metronomeOn ? <Square size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />} Metronome {metronomeOn ? 'on' : 'off'} · {currentBpm} BPM
            <span className={`beat-dot ${metronomeOn && beat ? 'is-on' : ''}`} aria-hidden="true" />
          </button>
        </div>
        <div className="interval-timer" data-testid="interval-timer">
          <span>
            <strong>{Math.floor(intervalLeft / 60)}:{String(intervalLeft % 60).padStart(2, '0')}</strong> 60s focus interval
          </span>
          <button
            type="button"
            className="btn-3d btn-void btn-sm"
            data-testid="interval-toggle"
            onClick={() => {
              if (!intervalOn) setIntervalLeft(60);
              setIntervalOn((value) => !value);
            }}
          >
            {intervalOn ? 'Pause' : 'Start'} interval
          </button>
          <button type="button" className="btn-3d btn-ghost btn-sm" onClick={() => { setIntervalOn(false); setIntervalLeft(60); }}>
            Reset
          </button>
        </div>
      </div>

      <div className="drill-block">
        <h3><Flag size={18} aria-hidden="true" /> Take check-in</h3>
        <label className="field">
          <span>Log your best take (optional — recording note, tempo reached, what felt shaky)</span>
          <textarea
            className="input-field"
            rows={2}
            maxLength={280}
            data-testid="take-note"
            placeholder="e.g. Take 3 at 76 BPM clean; chord change still rushed"
            value={takeNote}
            onChange={(event) => onTakeNote(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn-3d btn-void btn-sm no-print"
          onClick={onStartTimer}
          disabled={timerRunning}
        >
          <Timer size={14} aria-hidden="true" /> {timerRunning ? `${timerLabel} running` : 'Start session timer'}
          {timerRunning ? <span className="sr-only">({remaining}s)</span> : null}
        </button>
      </div>
    </div>
  );
}

/* ---------- Gym mode drill: split balance + set blocks + rest timer + pocket card ---------- */

function DrillGym({
  state,
  today,
  blocks,
  setsLogged,
  onLogSet,
  restLeft,
  restRunning,
  onToggleRest,
  onResetRest,
}: {
  state: AppState;
  today: string;
  blocks: number;
  setsLogged: number;
  onLogSet: (count: number) => void;
  restLeft: number;
  restRunning: boolean;
  onToggleRest: () => void;
  onResetRest: () => void;
}) {
  const domain = 'gym' as const;
  const weekday = (new Date(today + 'T00:00:00').getDay() + 6) % 7;
  const scheduleToday = state.schedule.sessions.find((session) => session.date === today);
  const split = state.schedule.weeklySplit[weekday] ?? scheduleToday?.focus ?? 'Push';
  const balance = gymBalanceReport(state.schedule.weeklySplit, state.profile.activeDays);
  const load = state.domains.gym.loadStart;
  const target = Math.max(load, state.domains.gym.loadTarget);
  const reps = /core/i.test(split) ? '10–15' : /squat|hinge|legs|deadlift/i.test(split) ? '6–8' : '8–10';
  const pattern = /pull/i.test(split) ? 'Pull' : /squat|legs/i.test(split) ? 'Squat' : /hinge|deadlift/i.test(split) ? 'Hinge' : 'Push';
  void domain;

  return (
    <div className="drill drill-gym" data-testid="drill-gym">
      <div className="drill-block">
        <h3><Dumbbell size={18} aria-hidden="true" /> Today’s split: {split} · {pattern} pattern</h3>
        <p className="stat-note">
          Guided Schedule + Off-Screen Log — Learn Easy never uses your camera or claims form tracking. Perform the sets in your gym and log them here.
        </p>
        <div className={`balance-box ${balance.status === 'balanced' ? 'is-balanced' : 'is-warning'}`} data-testid="drill-gym-balance">
          <strong>{balance.status === 'balanced' ? 'Week is balanced' : 'Split needs balance'}</strong>
          <span className="balance-counts">
            Push {balance.counts.push} · Pull {balance.counts.pull} · Squat {balance.counts.squat} · Hinge {balance.counts.hinge} · Core {balance.counts.core}
          </span>
          {balance.warnings.map((warning) => <span key={warning} className="balance-warning">{warning}</span>)}
        </div>
      </div>

      <div className="drill-block" data-testid="set-blocks">
        <h3>Working sets · {load} kg → target {target} kg</h3>
        <p className="stat-note">
          Drill blocks today: <strong>{blocks}</strong> (dynamic from urgency × active days). Target {reps} reps at RPE 7–8, 90–120s rest.
        </p>
        <div className="set-grid">
          {Array.from({ length: blocks }, (_, index) => {
            const logged = index < setsLogged;
            const isNext = index === setsLogged;
            return (
              <button
                key={index}
                type="button"
                className={`set-block ${logged ? 'is-logged' : ''} ${isNext ? 'is-next' : ''}`}
                data-testid={`set-block-${index + 1}`}
                disabled={!isNext}
                onClick={() => onLogSet(index + 1)}
              >
                <span>Set {index + 1}</span>
                <strong>{load} kg × {reps}</strong>
                <small>{logged ? 'Logged ✓' : isNext ? 'Tap to log after your set' : 'Locked'}</small>
              </button>
            );
          })}
        </div>
        <div className="rest-timer" data-testid="rest-timer">
          <span className="rest-clock"><strong>{Math.floor(restLeft / 60)}:{String(restLeft % 60).padStart(2, '0')}</strong> rest</span>
          <button type="button" className="btn-3d btn-void btn-sm" data-testid="rest-toggle" onClick={onToggleRest}>
            {restRunning ? 'Pause' : 'Start'} rest
          </button>
          <button type="button" className="btn-3d btn-ghost btn-sm" onClick={onResetRest}>Reset 90s</button>
        </div>
      </div>

      <div className="drill-block pocket-mini" data-testid="gym-pocket-card">
        <h3>Pocket card</h3>
        <ul className="pocket-list">
          <li>Split today: {split} ({pattern})</li>
          <li>Working load: {load} kg · next target {target} kg</li>
          <li>Sets planned: {blocks} × {reps} reps · rest 90s</li>
          <li>Completed → load +5% next session · Too Hard → deload −10% and next 3 sessions −25% minutes</li>
        </ul>
      </div>
    </div>
  );
}

/* ---------- Main Session Player ---------- */

export function SessionPlayer({ state, session, today, onClose, onFinish }: SessionPlayerProps) {
  const { profile } = state;
  const domain: SkillDomain = detectSkillDomain(profile.skill);
  const track = trackModeForDomain(domain);
  const isRustySession = session.mode === 'rusty';
  const steps = useMemo<SessionStep[]>(
    () => (isRustySession ? ['quiz', 'summary'] : sessionStepsFor(domain)),
    [domain, isRustySession],
  );
  const [step, setStep] = useState<SessionStep>(steps[0] ?? 'teach');
  const [lessonState, setLessonState] = useState<LessonLoadState>({ status: 'idle', lesson: null, error: null, source: null });
  const [questionsState, setQuestionsState] = useState<QuestionsLoadState>({ status: 'idle', questions: [], error: null, source: null });
  const [attempts, setAttempts] = useState<QuizAttempt[]>([]);
  const [hintUsed, setHintUsed] = useState(false);
  const [hintQuestionId, setHintQuestionId] = useState<string | null>(null);
  const [checkIn, setCheckIn] = useState<CheckInStatus | null>(null);
  const [takeNote, setTakeNote] = useState('');
  const [setsLogged, setSetsLogged] = useState(0);
  const [targetReached, setTargetReached] = useState(false);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [tutorOpen, setTutorOpen] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);

  // Timers shared across drill + check-in
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [sessionTimerOn, setSessionTimerOn] = useState(false);
  const [restLeft, setRestLeft] = useState(90);
  const [restRunning, setRestRunning] = useState(false);
  const finalizedRef = useRef(false);

  const baseInput = useMemo(() => treeInputFrom(profile, state.learnerName, state.constraints), [profile, state.learnerName, state.constraints]);
  const lessonInput: LessonInput = useMemo(
    () => ({ ...baseInput, branchId: session.branchId, branchTitle: session.branchTitle, nodeId: session.nodeId, nodeTitle: session.nodeTitle, domain }),
    [baseInput, session.branchId, session.branchTitle, session.nodeId, session.nodeTitle, domain],
  );
  const quizInput: TopicQuizInput = lessonInput;
  const plan = useMemo(() => roadmapPlan(baseInput), [baseInput]);
  const drillBlocks = plan.questionsPerLesson;
  const budget = useMemo(
    () => buildSessionBudget(profile.minutesPerSession, plan.questionsPerLesson),
    [profile.minutesPerSession, plan.questionsPerLesson],
  );
  const capstone = !isRustySession && isMiniCapstoneLevel(session.number);

  const loadLesson = useCallback(
    async (mode: 'live' | 'retry' | 'fallback') => {
      if (isRustySession) return;
      setLessonState((current) => ({ ...current, status: 'loading', error: null }));
      const outcome = await generateLessonContent(lessonInput, {
        ...(mode === 'retry' ? { forceRefresh: true } : {}),
        ...(mode === 'fallback' ? { fallback: true, forceRefresh: true } : {}),
      });
      if (outcome.ok) {
        setLessonState({ status: 'ready', lesson: outcome.lesson, error: null, source: outcome.source });
      } else {
        setLessonState((current) => ({ ...current, status: 'error', error: outcome.error }));
      }
    },
    [lessonInput, isRustySession],
  );

  const loadQuestions = useCallback(
    async (mode: 'live' | 'retry' | 'fallback') => {
      if (isRustySession && mode === 'live') {
        const item = nextRustyItem(state.errorLog, today);
        if (!item) {
          setQuestionsState({ status: 'ready', questions: [], error: null, source: 'builtin' });
          return;
        }
        setQuestionsState({
          status: 'ready',
          questions: [{ ...item.question, id: `rusty-${item.question.id}` }],
          error: null,
          source: 'builtin',
        });
        return;
      }
      if (domain === 'gym' && !isRustySession) {
        setQuestionsState({ status: 'ready', questions: [], error: null, source: 'builtin' });
        return;
      }
      setQuestionsState((current) => ({ ...current, status: 'loading', error: null }));
      if (domain === 'chess' && !isRustySession) {
        const injected = withRustyChecks(chessQuestions(), state.errorLog, today);
        setQuestionsState({ status: 'ready', questions: injected.questions, error: null, source: 'builtin' });
        return;
      }
      const outcome = await generateTopicQuestions(quizInput, {
        ...(mode === 'retry' ? { forceRefresh: true } : {}),
        ...(mode === 'fallback' ? { fallback: true, forceRefresh: true } : {}),
      });
      if (outcome.ok) {
        const injected = withRustyChecks(outcome.questions, state.errorLog, today);
        setQuestionsState({ status: 'ready', questions: injected.questions, error: null, source: outcome.source });
      } else {
        setQuestionsState((current) => ({ ...current, status: 'error', error: outcome.error }));
      }
    },
    [domain, isRustySession, quizInput, state.errorLog, today],
  );

  // Initial load: lesson (not for rusty) and first questions for a rusty-only session.
  useEffect(() => {
    if (!isRustySession && lessonState.status === 'idle') void loadLesson('live');
    if (isRustySession && questionsState.status === 'idle') void loadQuestions('live');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Preload checks once the learner reaches quiz/drill (or as soon as the lesson is ready for quiz-first modes).
  useEffect(() => {
    if (questionsState.status !== 'idle') return;
    if (step === 'quiz' || step === 'drill') void loadQuestions('live');
  }, [step, questionsState.status, loadQuestions]);

  // Loading stage ticker + esc-to-close + timers.
  useEffect(() => {
    if (lessonState.status !== 'loading') return;
    const timer = window.setInterval(() => setStageIndex((value) => value + 1), 1500);
    return () => window.clearInterval(timer);
  }, [lessonState.status]);

  useEffect(() => {
    if (!sessionTimerOn) return;
    const timer = window.setInterval(() => setSessionSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [sessionTimerOn]);

  useEffect(() => {
    if (!restRunning) return;
    const timer = window.setInterval(() => {
      setRestLeft((value) => {
        if (value <= 1) {
          setRestRunning(false);
          return 0;
        }
        return value - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [restRunning]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !tutorOpen) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, tutorOpen]);

  const lesson = lessonState.lesson;
  const masteryBefore = state.mastery[session.nodeId]?.bestScore ?? 0;
  const tutorLocked = !isRustySession && isTutorLocked(step);
  // Scope the tutor to the latest mistake inside this lesson: a missed check
  // from this session first, then an open Rusty Check for this node.
  const latestMistake = useMemo(() => {
    const missed = [...attempts].reverse().find((attempt) => !attempt.firstTryCorrect && !attempt.rusty);
    if (missed) return missed.question.prompt.slice(0, 200);
    const fromLog = state.errorLog
      .filter((item) => item.nodeId === session.nodeId && !item.resolved)
      .sort((a, b) => (b.lastReviewedAt ?? b.createdAt).localeCompare(a.lastReviewedAt ?? a.createdAt) || b.lapses - a.lapses)[0];
    return fromLog ? fromLog.concept.slice(0, 200) : undefined;
  }, [attempts, state.errorLog, session.nodeId]);
  const tutorContext: TutorContext = {
    skill: profile.skill,
    level: profile.level,
    nodeId: session.nodeId,
    nodeTitle: session.nodeTitle,
    domain,
    step: step === 'quiz' || step === 'drill' ? 'review' : step === 'teach' ? 'teach' : step === 'example' ? 'example' : step === 'checkin' ? 'checkin' : step === 'summary' ? 'summary' : 'general',
    ...(latestMistake ? { latestMistake } : {}),
  };

  function advance() {
    const next = nextStep(step, steps);
    if (next === 'summary') {
      finalize();
      return;
    }
    setStep(next);
  }

  function finalize() {
    if (finalizedRef.current) return;
    finalizedRef.current = true;
    const minutes = isRustySession ? 3 : Math.max(1, Math.round(profile.minutesPerSession));
    const commit: SessionCommit = {
      session,
      domain,
      ...(checkIn ? { checkIn } : {}),
      attempts,
      masteryBefore,
      masteryAfter: masteryBefore,
      minutes,
      xp: 0,
      mastered: false,
      ...(takeNote.trim() ? { takeNote: takeNote.trim().slice(0, 280) } : {}),
      ...(domain === 'guitar' ? { targetReached } : {}),
      ...(domain === 'gym' ? { setsLogged } : {}),
    };
    const commitResult = onFinish(commit);
    setResult(commitResult);
    setStep('summary');
  }

  function handleAttempt(attempt: QuizAttempt) {
    setAttempts((current) => [...current, attempt]);
  }

  function useHint(question: QuizQuestion) {
    if (hintUsed) return;
    setHintUsed(true);
    setHintQuestionId(question.id);
  }

  /* ---------- Step body ---------- */

  let body: React.ReactNode = null;

  if (step === 'teach' || step === 'example') {
    if (lessonState.status === 'loading' || lessonState.status === 'idle') {
      const stages = questionLoadingStages(session.nodeTitle);
      const stage = stages[stageIndex % stages.length];
      const tips = proTips({ skill: profile.skill, goal: profile.goal, level: profile.level, deadline: profile.deadline.choice, topic: session.nodeTitle });
      body = (
        <div className="player-loading" data-testid="lesson-loading" role="status">
          
          <Loader2 size={26} className="spin" aria-hidden="true" />
          <h3>{step === 'teach' ? 'Writing your lesson…' : 'Loading your worked example…'}</h3>
          <p>{stage}</p>
          <p className="gen-tip"><Lightbulb size={14} aria-hidden="true" /> {tips[stageIndex % tips.length]}</p>
        </div>
      );
    } else if (lessonState.status === 'error' && lessonState.error) {
      body = (
        <LoadErrorBanner
          error={lessonState.error}
          onRetry={() => void loadLesson('retry')}
          onFallback={() => void loadLesson('fallback')}
          testId="lesson-error"
        />
      );
    } else if (lesson) {
      if (step === 'teach') {
        body = (
          <article className="lesson-card" data-testid="lesson-teach">
            {lessonState.source === 'demo' ? <span className="badge badge-amber">DEMO FALLBACK LESSON</span> : <span className="badge badge-leaf">LIVE AI LESSON</span>}
            {capstone ? (
              <p className="stat-note" data-testid="capstone-note">
                <strong>Mini-capstone checkpoint:</strong> this level combines the skills from the last few quests in one applied task.
              </p>
            ) : null}
            <h2>{lesson.teach.title}</h2>
            {lesson.teach.body.split(/\n+/).filter(Boolean).map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
            <h3>Key points</h3>
            <ul className="key-points">
              {lesson.teach.keyPoints.map((point) => (
                <li key={point}><Check size={15} aria-hidden="true" /> {point}</li>
              ))}
            </ul>
            {lesson.teach.links.length > 0 ? (
              <div className="lesson-links">
                <span>Allowlisted references:</span>
                {lesson.teach.links.map((link) => (
                  <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={13} aria-hidden="true" /> {link.title}
                  </a>
                ))}
              </div>
            ) : null}
            <div className="player-actions">
              <button type="button" className="btn-3d btn-primary" data-testid="player-next" onClick={advance}>
                Continue to worked example <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </article>
        );
      } else {
        body = (
          <article className="lesson-card" data-testid="lesson-example">
            <span className="eyebrow">Worked example</span>
            <h2>{lesson.example.title}</h2>
            <p className="example-scenario">{lesson.example.scenario}</p>
            <ol className="example-steps">
              {lesson.example.steps.map((exampleStep, index) => (
                <li key={index}><span className="step-num">{index + 1}</span><span>{exampleStep}</span></li>
              ))}
            </ol>
            <div className="example-cols">
              <div className="card-soft"><strong>Why it works</strong><p>{lesson.example.whyItWorks}</p></div>
              <div className="card-soft card-soft-warn"><strong>Common mistake</strong><p>{lesson.example.commonMistake}</p></div>
            </div>
            <div className="player-actions">
              <button type="button" className="btn-3d btn-primary" data-testid="player-next" onClick={advance}>
                {steps.includes('quiz') ? 'Start active recall' : 'Start the drill'} <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </article>
        );
      }
    }
  } else if (step === 'quiz') {
    if (questionsState.status === 'ready' && questionsState.questions.length === 0) {
      body = (
        <div className="lesson-card" data-testid="rusty-empty">
          <h2>Rusty queue is clear</h2>
          <p>No missed concepts are due today. Your next lesson will still check the queue at session start.</p>
          <div className="player-actions">
            <button type="button" className="btn-3d btn-primary" onClick={() => { finalize(); }}>Finish <ArrowRight size={16} aria-hidden="true" /></button>
          </div>
        </div>
      );
    } else if (questionsState.status === 'error' && questionsState.error) {
      body = (
        <LoadErrorBanner
          error={questionsState.error}
          onRetry={() => void loadQuestions('retry')}
          onFallback={() => void loadQuestions('fallback')}
          testId="questions-error"
        />
      );
    } else if (questionsState.status !== 'ready') {
      const stages = questionLoadingStages(session.nodeTitle, plan.questionsPerLesson);
      body = (
        <div className="player-loading" data-testid="questions-loading" role="status">
          
          <Loader2 size={26} className="spin" aria-hidden="true" />
          <h3>Preparing {plan.questionsPerLesson} checks…</h3>
          <p>{stages[stageIndex % stages.length]}</p>
        </div>
      );
    } else {
      body = (
        <>
          {questionsState.source === 'demo' ? <span className="badge badge-amber">DEMO FALLBACK CHECKS</span> : questionsState.source === 'builtin' ? <span className="badge badge-sky">{isRustySession ? 'RUSTY CHECK · SPACED REVIEW' : 'BUILT-IN CHECKS'}</span> : <span className="badge badge-leaf">LIVE AI CHECKS</span>}
          <QuestionRunner
            questions={questionsState.questions}
            hintUsed={hintUsed}
            hintQuestionId={hintQuestionId}
            onUseHint={useHint}
            onAttempt={handleAttempt}
            onComplete={advance}
            completeLabel={steps.includes('checkin') ? 'Continue to check-in ->' : 'See my summary ->'}
          />
        </>
      );
    }
  } else if (step === 'drill') {
    // The drill is always followed by the check-in step: keep an explicit exit
    // button so gym/guitar sessions can never dead-end on the drill screen.
    const drillFooter = (
      <div className="player-actions drill-actions">
        <button type="button" className="btn-3d btn-primary" data-testid="player-next" onClick={advance}>
          Continue to check-in <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    );
    if (domain === 'gym') {
      body = (
        <>
          <DrillGym
            state={state}
            today={today}
            blocks={Math.max(2, drillBlocks)}
            setsLogged={setsLogged}
            onLogSet={(count) => setSetsLogged(count)}
            restLeft={restLeft}
            restRunning={restRunning}
            onToggleRest={() => {
              if (restLeft === 0) setRestLeft(90);
              setRestRunning((value) => !value);
            }}
            onResetRest={() => { setRestRunning(false); setRestLeft(90); }}
          />
          {drillFooter}
        </>
      );
    } else {
      body = (
        <>
          <DrillGuitar
            state={state}
            questionsState={questionsState.status === 'idle' ? { ...questionsState, status: 'loading' } : questionsState}
            hintUsed={hintUsed}
            hintQuestionId={hintQuestionId}
            onUseHint={useHint}
            onAttempt={handleAttempt}
            onRetryQuestions={() => void loadQuestions('retry')}
            onFallbackQuestions={() => void loadQuestions('fallback')}
            onTargetReached={setTargetReached}
            onStartTimer={() => setSessionTimerOn(true)}
            timerLabel={sessionTimerOn ? 'Session timer' : 'Session timer'}
            timerRunning={sessionTimerOn}
            remaining={sessionSeconds}
            takeNote={takeNote}
            onTakeNote={setTakeNote}
          />
          {drillFooter}
        </>
      );
    }
  } else if (step === 'checkin') {
    body = (
      <div className="checkin" data-testid="checkin-step">
        <span className="eyebrow">Check-in</span>
        <h2>How did this session actually go?</h2>
        <p className="stat-note">
          Be honest — the schedule adapts. “Too Hard” shifts a deload onto your next 3 sessions; “Skipped” auto-reschedules the
          minutes onto upcoming sessions without deleting goals.
        </p>
        <div className="checkin-grid" role="radiogroup" aria-label="Session check-in">
          {CHECK_INS.map((option) => {
            const copy = CHECKIN_COPY[option];
            const selected = checkIn === option;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`checkin-option tone-${copy.tone} ${selected ? 'is-selected' : ''}`}
                data-testid={`checkin-${option}`}
                onClick={() => setCheckIn(option)}
              >
                <strong>{copy.label}</strong>
                <span>{copy.detail}</span>
              </button>
            );
          })}
        </div>
        <label className="field">
          <span>Anything to remember for next time? (optional)</span>
          <textarea
            className="input-field"
            rows={2}
            maxLength={280}
            data-testid="checkin-note"
            value={takeNote}
            onChange={(event) => setTakeNote(event.target.value)}
            placeholder="e.g. grip gave out on the last set"
          />
        </label>
        <div className="player-actions">
          <button
            type="button"
            className="btn-3d btn-primary"
            data-testid="checkin-continue"
            disabled={!checkIn}
            onClick={() => finalize()}
          >
            See my summary <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  } else if (step === 'summary') {
    const lessonAttempts = attempts.filter((attempt) => !attempt.rusty);
    const retryAttempts = lessonAttempts.filter((attempt) => attempt.pass === 'retry');
    const mainAttempts = lessonAttempts.filter((attempt) => attempt.pass !== 'retry');
    const rustyAttempts = attempts.filter((attempt) => attempt.rusty);
    const summaryStats = summarizeAttempts(lessonAttempts);
    const firstTryCorrect = result?.firstTryCorrect ?? mainAttempts.filter((attempt) => attempt.firstTryCorrect).length;
    const recoveredCorrect = result?.recoveredCorrect ?? retryAttempts.filter((attempt) => attempt.firstTryCorrect).length;
    const remainingMisses = result?.remainingMisses ?? Math.max(0, summaryStats.remediated - recoveredCorrect);
    body = (
      <div className="summary" data-testid="session-summary">
        
        <span className="eyebrow">Session summary</span>
        <h2>{result?.masteryPass ? 'Mastery Pass! ' : ''}{session.nodeTitle}</h2>
        <div className={`mastery-pass ${result?.masteryPass ? 'is-pass' : 'is-open'}`} data-testid="mastery-pass" data-pass={result?.masteryPass ? 'true' : 'false'}>
          <strong>
            {result?.masteryPass
              ? `Mastery Pass unlocked at ${result?.masteryAfter}% (target ${MASTERY_PASS_THRESHOLD}%)`
              : `Mastery Pass needs ${MASTERY_PASS_THRESHOLD}% — best score ${result?.masteryAfter ?? masteryBefore}% kept`}
          </strong>
          <span>
            {result?.masteryPass
              ? 'The day is credited. Remaining misses are queued for Rusty Checks. You can log off now — no filler tasks are required.'
              : 'Misses left after the retry pass are queued for Rusty Checks so they come back on schedule.'}
          </span>
        </div>
        <div className="summary-grid">
          <div className="summary-stat card-soft">
            <span>Mastery</span>
            <strong data-testid="summary-mastery">{result ? `${result.masteryBefore}% → ${result.masteryAfter}%` : `${masteryBefore}%`}</strong>
            <small>{result?.mastered ? `Mastery Pass threshold ${MASTERY_PASS_THRESHOLD}% reached — level mastered` : 'Best score is kept; revisit any time'}</small>
          </div>
          <div className="summary-stat card-soft">
            <span>Focused time</span>
            <strong data-testid="summary-minutes">{isRustySession ? 3 : Math.max(1, Math.round(profile.minutesPerSession))} min</strong>
            <small>{result?.masteryPass ? 'Mastery Pass unlocked · logged to your streak' : 'Logged to your streak and timetable'}</small>
          </div>
          <div className="summary-stat card-soft" data-testid="summary-first-try">
            <span>First try vs recovered</span>
            <strong>{firstTryCorrect}/{mainAttempts.length} first try · {recoveredCorrect} recovered</strong>
            <small>{remainingMisses} queued for Rusty Check · score = first-try credit + 50% per retry recovery</small>
          </div>
          <div className="summary-stat card-soft">
            <span>Confidence mix</span>
            <strong>{summaryStats.sure} Sure · {summaryStats.guess} Guess</strong>
            <small>{summaryStats.remediated} missed on first try · {recoveredCorrect} recovered in the retry pass</small>
          </div>
          {rustyAttempts.length > 0 ? (
            <div className="summary-stat card-soft">
              <span>Rusty Checks</span>
              <strong>{rustyAttempts.filter((attempt) => attempt.firstTryCorrect).length}/{rustyAttempts.length} correct</strong>
              <small>Leitner box promoted on each correct review</small>
            </div>
          ) : null}
          {domain === 'guitar' && result?.bpmAfter !== undefined ? (
            <div className="summary-stat card-soft">
              <span>Tempo</span>
              <strong>{result.bpmAfter} BPM</strong>
              <small>{targetReached ? 'Target tempo passed cleanly' : 'Current working tempo'}</small>
            </div>
          ) : null}
          {domain === 'gym' && result?.loadAfter !== undefined ? (
            <div className="summary-stat card-soft">
              <span>Working load</span>
              <strong>{result.loadAfter} kg</strong>
              <small>{setsLogged} set{setsLogged === 1 ? '' : 's'} logged · check-in {checkIn ?? '—'}</small>
            </div>
          ) : null}
        </div>

        {lesson ? (
          <div className="summary-takeaways" data-testid="proof-artifact">
            <h3>Proof-of-work artifact · put this on your card</h3>
            <ul>
              {lesson.summary.map((line) => <li key={line}><Check size={14} aria-hidden="true" /> {line}</li>)}
            </ul>
          </div>
        ) : null}
        {summaryStats.remediated > 0 ? (
          <p className="stat-note" data-testid="mistakes-summary">
            <strong>Mistakes fixed:</strong> {recoveredCorrect} recovered in the retry pass
            {remainingMisses > 0
              ? ` · ${remainingMisses} remaining miss${remainingMisses === 1 ? '' : 'es'} queued for your Error-Log spaced queue (Rusty Checks).`
              : '.'}
          </p>
        ) : null}
        {checkIn === 'Too Hard' ? (
          <p className="stat-note"><strong>Deload scheduled:</strong> next 3 sessions run at 75% minutes.</p>
        ) : null}
        {checkIn === 'Skipped' ? (
          <p className="stat-note"><strong>Auto-rescheduled:</strong> skipped minutes were redistributed onto upcoming sessions.</p>
        ) : null}
        <div className="player-actions">
          <button type="button" className="btn-3d btn-primary" data-testid="summary-close" onClick={onClose}>
            <Check size={16} aria-hidden="true" /> Finish &amp; close
          </button>
        </div>
      </div>
    );
  }

  const showLessonHeader = step === 'teach' || step === 'example' || step === 'quiz' || step === 'drill' || step === 'checkin';

  return (
    <div className="player-overlay" role="dialog" aria-modal="true" aria-label={`Session: ${session.nodeTitle}`} data-testid="session-player">
      <header className="player-header">
        <div className="player-header-copy">
          <span className="eyebrow">
            {isRustySession ? 'Rusty Check · spaced review' : `Level ${session.number} · ${session.branchTitle}`}
          </span>
          <h1>{session.nodeTitle}</h1>
          <div className="badge-row">
            <span className="badge badge-sky">{DOMAIN_LABEL[domain]}</span>
            {domain === 'chess' ? <span className="badge badge-amber">Beta / Experimental</span> : null}
            {capstone ? <span className="badge badge-grape" data-testid="capstone-badge">Mini-capstone checkpoint</span> : null}
            <span className={`badge ${track === 'guided' ? 'badge-amber' : 'badge-leaf'}`}>{TRACK_MODE_LABEL[track]}</span>
          </div>
        </div>
        <div className="player-header-actions">
          <button
            type="button"
            className={`btn-3d btn-sm ${tutorOpen ? 'btn-grape' : 'btn-void'} ${tutorLocked ? 'is-locked-btn' : ''}`}
            data-testid="player-tutor-toggle"
            aria-expanded={tutorOpen}
            onClick={() => setTutorOpen((value) => !value)}
          >
            {tutorLocked ? <Lock size={14} aria-hidden="true" /> : <MessageCircle size={14} aria-hidden="true" />}
            AI Tutor {tutorLocked ? '· Locked during active quiz' : ''}
          </button>
          <button type="button" className="dp-icon-btn" aria-label="Close session" data-testid="player-close" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="player-progress" aria-hidden="true">
          {steps.map((item) => (
            <span key={item} className={item === step ? 'is-current' : steps.indexOf(item) < steps.indexOf(step) ? 'is-done' : ''} />
          ))}
        </div>
      </header>

      <div className={`player-body ${tutorOpen ? 'has-tutor' : ''}`}>
        <section className="player-main">
          {showLessonHeader ? (
            <div className="player-stepbar">
              <span className="badge badge-soft" data-testid="player-step">{stepProgressLabel(step, steps)}</span>
              <span className="badge badge-soft" data-testid="session-budget">
                Budget {budget.minutes}m · {budget.percentTeach}% teach ({budget.teachMinutes}m) · {budget.percentPractice}% practice ({budget.practiceMinutes}m = warm-up {budget.warmUpMinutes}m + {budget.tiers.easy} Easy / {budget.tiers.intermediate} Intermediate / {budget.tiers.expert} Expert + proof {budget.proofMinutes}m)
              </span>
              {tutorLocked ? <span className="badge badge-lock" data-testid="player-lock-badge"><Lock size={11} aria-hidden="true" /> Locked during active quiz</span> : null}
              {!isRustySession && lessonState.status === 'ready' ? (
                <span className="player-tags">
                  {domain === 'chess' ? <span className="badge badge-amber">♟ Chess positions</span> : null}
                  <span className="badge badge-soft">{track === 'guided' ? 'Guided Schedule + Off-Screen Log' : 'Interactive Mastery'}</span>
                </span>
              ) : null}
            </div>
          ) : null}
          {body}
        </section>

        {tutorOpen ? (
          <aside className="player-tutor" aria-label="AI Tutor panel">
            <button type="button" className="player-tutor-close" aria-label="Close tutor panel" onClick={() => setTutorOpen(false)}>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
            <TutorStudio
              context={tutorContext}
              locked={tutorLocked}
              compact
              lessonSummary={lesson?.summary ?? []}
              onExitLock={() => setTutorOpen(false)}
            />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
