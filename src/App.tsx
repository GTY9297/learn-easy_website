import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ACTIVE_DAY_LABELS,
  type ActiveSession,
  type AppState,
  type LearningTree,
  type RoutePath,
  type ScheduleState,
  type SessionCommit,
  type TreeMeta,
} from './types';
import { clearQuestionCache } from './lib/ai';
import { buildLevelStateMap, roadmapLevels, type RoadmapLevel } from './lib/curriculum';
import { todayISO } from './lib/date';
import { defaultWeeklySplit, detectSkillDomain, implementationIntention } from './lib/domain';
import { dueErrorItems } from './lib/mastery';
import { createInitialProgress } from './lib/progress';
import { launchCheckForNode } from './lib/progression';
import { buildProofCard, proofCardExport } from './lib/proof';
import { isEditSetup, resolveRoute, routeTitle } from './lib/router';
import { createScheduleState } from './lib/schedule';
import { commitSessionState, type CommitResult } from './lib/session';
import {
  clearAppState,
  copyText,
  createInitialDomainState,
  downloadJson,
  loadAppState,
  safeFilename,
  saveAppState,
} from './lib/storage';
import { readTerrainOverrides } from './lib/terrain';
import { clearTreeCache } from './lib/tree';
import { AppHeader } from './components/AppHeader';
import { Home } from './components/Home';
import { Landing } from './components/Landing';
import { Learn } from './components/Learn';
import { Onboarding, type OnboardingResult } from './components/Onboarding';
import { Roadmap } from './components/Roadmap';
import { SessionPlayer } from './components/SessionPlayer';
import { SettingsPage } from './components/SettingsPage';
import { Timetable } from './components/Timetable';
import { TutorStudio, type TutorContext } from './components/TutorStudio';

interface LocationState {
  pathname: string;
  search: string;
}

interface ToastState {
  message: string;
  tone: 'info' | 'success' | 'error';
}

function readLocation(): LocationState {
  if (typeof window === 'undefined') return { pathname: '/', search: '' };
  return { pathname: window.location.pathname, search: window.location.search };
}

/** Build the starting state (v3) for a freshly generated plan. */
function createStateForResult(result: OnboardingResult, today: string): AppState {
  const { profile } = result;
  const domain = detectSkillDomain(profile.skill);
  const schedule = createScheduleState({
    startDate: today,
    deadlineDate: profile.deadline.targetDate,
    minutesPerSession: profile.minutesPerSession,
    activeDays: profile.activeDays,
    weeklySplit: defaultWeeklySplit(domain, profile.activeDays),
    timeOfDay: profile.timeOfDay,
    domain,
  });
  return {
    version: 3,
    profile,
    learnerName: result.learnerName.trim().slice(0, 24) || 'Learner',
    constraints: result.constraints.slice(0, 2),
    tree: result.tree,
    treeMeta: result.treeMeta,
    progress: createInitialProgress(),
    schedule,
    mastery: {},
    errorLog: [],
    sessionLogs: [],
    domains: createInitialDomainState(),
  };
}

/** Fresh timetable for the current profile, preserving custom weekly split labels when asked. */
function freshScheduleFor(state: AppState, today: string, keepSplit: boolean): ScheduleState {
  const { profile } = state;
  const domain = detectSkillDomain(profile.skill);
  return createScheduleState({
    startDate: today,
    deadlineDate: profile.deadline.targetDate,
    minutesPerSession: profile.minutesPerSession,
    activeDays: profile.activeDays,
    weeklySplit: keepSplit ? state.schedule.weeklySplit : defaultWeeklySplit(domain, profile.activeDays),
    timeOfDay: profile.timeOfDay,
    domain,
  });
}

export default function App() {
  const [appState, setAppState] = useState<AppState | null>(() => loadAppState());
  const [location, setLocation] = useState<LocationState>(() => readLocation());
  const [toast, setToast] = useState<ToastState | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [terrainOverrides] = useState<Record<number, string>>(() => readTerrainOverrides());
  const [intentionCopied, setIntentionCopied] = useState(false);
  const [proofCopied, setProofCopied] = useState(false);

  const stateRef = useRef<AppState | null>(appState);
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const today = todayISO();
  const route = resolveRoute(location.pathname);
  const editingSetup = isEditSetup(location.pathname, location.search);

  const applyState = useCallback((next: AppState | null) => {
    stateRef.current = next;
    setAppState(next);
  }, []);

  const navigate = useCallback((to: string, replace = false) => {
    if (typeof window === 'undefined') return;
    const url = new URL(to, window.location.origin);
    const next = `${url.pathname}${url.search}`;
    if (replace) window.history.replaceState({}, '', next);
    else window.history.pushState({}, '', next);
    setLocation({ pathname: url.pathname, search: url.search });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const onPopState = () => setLocation(readLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    document.title = routeTitle(route);
  }, [route]);

  useEffect(() => {
    if (appState) saveAppState(appState);
  }, [appState]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Route guards. "/" and "/setup" are reachable without state; workspace
  // routes require a saved plan, and "/setup" without ?edit=1 redirects home.
  useEffect(() => {
    if (!appState) {
      if (route === '/setup') {
        if (location.pathname !== '/setup') navigate('/setup', true);
        return;
      }
      if (location.pathname !== '/') navigate('/', true);
      return;
    }
    if (route === '/setup' && !editingSetup) {
      navigate('/app', true);
      return;
    }
    const canonical = resolveRoute(location.pathname);
    const clean = canonical === '/' ? '/' : canonical;
    if (location.pathname !== clean) {
      navigate(`${clean}${location.search}`, true);
    }
  }, [appState, editingSetup, location.pathname, location.search, navigate, route]);

  const notify = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 5200);
  }, []);

  /* ---------- Onboarding ---------- */

  const handleOnboardingComplete = (result: OnboardingResult) => {
    const next = createStateForResult(result, todayISO());
    applyState(next);
    setActiveSession(null);
    navigate('/app');
    if (result.treeMeta.source === 'ai') {
      notify(
        result.treeMeta.cached
          ? `Cached AI roadmap loaded for ${result.profile.skill}.`
          : `Your ${result.profile.skill} roadmap is ready — built live for your schedule.`,
        'success',
      );
    } else {
      notify(`Demo Fallback roadmap loaded for ${result.profile.skill} — clearly labelled everywhere it appears.`, 'info');
    }
  };

  /* ---------- Session launching ---------- */

  // Strict sequential locking: only the single active frontier lesson opens as
  // a lesson; mastered levels open as spaced reviews; everything ahead is locked
  // at the handler level, so no session load and no player navigation happens.
  const launchLevel = useCallback(
    (level: RoadmapLevel) => {
      const current = stateRef.current;
      if (!current) return;
      const check = launchCheckForNode(current, level.node.id);
      if (!check.allowed) {
        notify(check.reason, 'info');
        return;
      }
      setActiveSession({
        nodeId: level.node.id,
        nodeTitle: level.node.title,
        branchId: level.branch.id,
        branchTitle: level.branch.title,
        number: level.number,
        mode: check.mode,
      });
    },
    [notify],
  );

  const launchNodeById = useCallback(
    (nodeId: string) => {
      const current = stateRef.current;
      if (!current?.tree) return;
      const level = roadmapLevels(current.tree).find((entry) => entry.node.id === nodeId);
      if (level) launchLevel(level);
    },
    [launchLevel],
  );

  const handleStartRusty = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    const item = dueErrorItems(current.errorLog, todayISO())[0];
    if (!item) {
      notify('Rusty queue is clear — nothing is due today.', 'info');
      return;
    }
    setActiveSession({
      nodeId: item.nodeId,
      nodeTitle: item.lessonTitle || 'Rusty Check',
      branchId: 'spaced-review',
      branchTitle: 'Spaced review',
      number: 0,
      mode: 'rusty',
    });
  }, [notify]);

  const handleFinish = useCallback(
    (commit: SessionCommit): CommitResult => {
      const current = stateRef.current;
      if (!current) {
        throw new Error('No active plan to commit this session into.');
      }
      // Final guard: a lesson commit must belong to the current frontier node
      // (reviews must belong to a mastered node). Rusty Checks are exempt.
      const masteryBefore = current.mastery[commit.session.nodeId]?.bestScore ?? 0;
      if (commit.session.mode !== 'rusty') {
        const check = launchCheckForNode(current, commit.session.nodeId);
        const wrongMode =
          !check.allowed ||
          (commit.session.mode === 'lesson' && check.mode !== 'lesson') ||
          (commit.session.mode === 'review' && check.mode !== 'review');
        if (wrongMode) {
          notify('That lesson is locked. Finish the active frontier lesson first.', 'info');
          return {
            state: current,
            masteryBefore,
            masteryAfter: masteryBefore,
            mastered: false,
            xp: 0,
            masteryPass: false,
            firstTryCorrect: 0,
            recoveredCorrect: 0,
            remainingMisses: 0,
          };
        }
      }
      const result = commitSessionState(current, commit, todayISO());
      applyState(result.state);
      const checkIn = commit.checkIn ? ` · ${commit.checkIn}` : '';
      const pass = result.masteryPass ? ' · Mastery Pass' : '';
      notify(
        `Session logged${checkIn}${pass}${result.mastered ? ' · level mastered!' : ''}`,
        result.masteryPass ? 'success' : 'info',
      );
      return result;
    },
    [applyState, notify],
  );

  /* ---------- Timetable / scheduler ---------- */

  const handleScheduleChange = useCallback(
    (schedule: ScheduleState, message?: string) => {
      const current = stateRef.current;
      if (!current) return;
      applyState({ ...current, schedule });
      if (message) notify(message, 'success');
    },
    [applyState, notify],
  );

  const flashCopied = useCallback((setter: (value: boolean) => void) => {
    setter(true);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setter(false), 2200);
  }, []);

  const handleCopyIntention = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    const text = implementationIntention(current.profile, ACTIVE_DAY_LABELS);
    void copyText(text).then((ok) => {
      if (ok) flashCopied(setIntentionCopied);
      notify(ok ? 'Implementation intention copied.' : 'Clipboard unavailable — select and copy the sentence manually.', ok ? 'success' : 'info');
    });
  }, [flashCopied, notify]);

  /* ---------- Proof-of-work ---------- */

  const handleCopyProof = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    const card = buildProofCard(current, todayISO());
    void copyText(card.text).then((ok) => {
      if (ok) flashCopied(setProofCopied);
      notify(ok ? 'Proof-of-Work card copied.' : 'Clipboard unavailable — export the card instead.', ok ? 'success' : 'info');
    });
  }, [flashCopied, notify]);

  const handleExportProof = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    const card = buildProofCard(current, todayISO());
    const filename = `justlearn-proof-${safeFilename(current.profile.skill)}-${card.periodEnd}.json`;
    downloadJson(filename, proofCardExport(card));
    notify(`Downloaded ${filename}.`, 'success');
  }, [notify]);

  /* ---------- Settings ---------- */

  const handleRegeneratedTree = useCallback(
    (tree: LearningTree, meta: TreeMeta) => {
      const current = stateRef.current;
      if (!current) return;
      applyState({
        ...current,
        tree,
        treeMeta: meta,
        progress: createInitialProgress(),
        mastery: {},
        errorLog: [],
        sessionLogs: [],
        domains: createInitialDomainState(),
      });
      setActiveSession(null);
    },
    [applyState],
  );

  const handleResetProgress = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    applyState({
      ...current,
      progress: createInitialProgress(),
      mastery: {},
      errorLog: [],
      sessionLogs: [],
      domains: createInitialDomainState(),
      schedule: freshScheduleFor(current, todayISO(), true),
    });
    setActiveSession(null);
    notify('Progress reset. Your roadmap, profile and timetable are still here.', 'success');
  }, [applyState, notify]);

  const handleResetEverything = useCallback(() => {
    clearAppState();
    clearTreeCache();
    clearQuestionCache();
    applyState(null);
    setActiveSession(null);
    navigate('/', true);
  }, [applyState, navigate]);

  const go = useCallback((to: RoutePath) => navigate(to), [navigate]);

  /* ---------- Render ---------- */

  let page: ReactNode;

  if (!appState) {
    if (route === '/setup') {
      page = <Onboarding initial={null} editing={false} onComplete={handleOnboardingComplete} />;
    } else {
      page = <Landing hasState={false} onNavigate={go} />;
    }
  } else if (route === '/') {
    page = <Landing hasState onNavigate={go} />;
  } else if (route === '/setup') {
    page = editingSetup ? (
      <Onboarding
        initial={appState}
        editing
        onComplete={handleOnboardingComplete}
        onCancel={() => navigate('/settings')}
      />
    ) : null;
  } else {
    const domain = detectSkillDomain(appState.profile.skill);
    const levels = appState.tree ? roadmapLevels(appState.tree) : [];
    const stateMap = buildLevelStateMap(levels, appState.progress.masteredSubdivisionIds);
    const currentLevel = levels.find((level) => stateMap[level.node.id] === 'current') ?? null;

    let section: ReactNode = null;
    if (route === '/app') {
      section = (
        <Home
          state={appState}
          today={today}
          onNavigate={go}
          onResume={launchNodeById}
          onStartRusty={handleStartRusty}
          onCopyProof={handleCopyProof}
          onExportProof={handleExportProof}
          proofCopied={proofCopied}
        />
      );
    } else if (route === '/timetable') {
      section = (
        <Timetable
          state={appState}
          today={today}
          onScheduleChange={handleScheduleChange}
          onCopyIntention={handleCopyIntention}
          intentionCopied={intentionCopied}
          notify={notify}
        />
      );
    } else if (route === '/roadmap') {
      section = (
        <Roadmap
          state={appState}
          today={today}
          terrainOverrides={terrainOverrides}
          onLaunch={launchLevel}
          onExit={() => navigate('/app')}
        />
      );
    } else if (route === '/learn') {
      section = <Learn state={appState} terrainOverrides={terrainOverrides} onSelect={launchLevel} />;
    } else if (route === '/tutor') {
      // Scope the doubt studio to the current node: its open mistake first,
      // then the newest open mistake anywhere, then the last fixed mistake.
      const openMistakes = [...appState.errorLog]
        .filter((item) => !item.resolved)
        .sort((a, b) => (b.lastReviewedAt ?? b.createdAt).localeCompare(a.lastReviewedAt ?? a.createdAt));
      const scopedMistake =
        openMistakes.find((item) => item.nodeId === currentLevel?.node.id)?.concept ??
        openMistakes[0]?.concept ??
        [...appState.sessionLogs].reverse().flatMap((log) => log.mistakesFixed)[0];
      const tutorContext: TutorContext = {
        skill: appState.profile.skill,
        level: appState.profile.level,
        nodeId: currentLevel?.node.id ?? 'overview',
        nodeTitle: currentLevel?.node.title ?? appState.profile.skill,
        domain,
        step: 'general',
        ...(scopedMistake ? { latestMistake: scopedMistake.slice(0, 240) } : {}),
      };
      section = (
        <main className="page tutor-page" data-testid="tutor-page">
          <section className="page-head">
            <div>
              <span className="eyebrow">AI Tutor · scoped doubt studio</span>
              <h1>Ask about what you are learning right now</h1>
              <p className="page-sub">
                The tutor stays scoped to your current lesson. During a session it hard-locks while you answer quiz checks or
                log an active drill, then unlocks on Teach, Example, Summary and review.
              </p>
            </div>
          </section>
          <TutorStudio context={tutorContext} locked={false} />
        </main>
      );
    } else if (route === '/settings') {
      section = (
        <SettingsPage
          state={appState}
          today={today}
          onBack={() => navigate('/app')}
          onEditSetup={() => navigate('/setup?edit=1')}
          onRegenerateTree={handleRegeneratedTree}
          onResetProgress={handleResetProgress}
          onResetEverything={handleResetEverything}
          notify={notify}
        />
      );
    } else {
      section = null;
    }

    page = (
      <div className="dp-workspace">
        <AppHeader route={route} hasState onNavigate={go} />
        {section}
      </div>
    );
  }

  return (
    <div className="dp-root" data-route={route}>
      {!appState && route !== '/setup' ? <AppHeader route={route} hasState={false} onNavigate={go} /> : null}
      {appState && route === '/' ? <AppHeader route={route} hasState onNavigate={go} /> : null}
      {page}

      {appState && activeSession ? (
        <SessionPlayer
          key={`${activeSession.mode}-${activeSession.nodeId}`}
          state={appState}
          session={activeSession}
          today={today}
          onClose={() => setActiveSession(null)}
          onFinish={handleFinish}
        />
      ) : null}

      {toast ? (
        <div className={`dp-toast tone-${toast.tone} no-print`} role="status" aria-live="polite" data-testid="toast" data-tone={toast.tone}>
          {toast.message}
        </div>
      ) : null}
    </div>
  );
}
