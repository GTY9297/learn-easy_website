import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Lock,
  PlayCircle,
  RefreshCw,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import type { AppState, NodeState } from '../types';
import {
  buildLevelStateMap,
  groupLevelsByBiome,
  roadmapLevels,
  roadmapPlan,
  type RoadmapLevel,
} from '../lib/curriculum';
import { treeInputFrom } from '../lib/input';
import { MASTERY_THRESHOLD } from '../lib/mastery';
import { BiomeMap } from './LearnMap';
import { Pippin, type PippinPose } from './Pippin';

interface RoadmapProps {
  state: AppState;
  today: string;
  terrainOverrides: Record<number, string>;
  /** Launch guard (`launchCheckForNode`) lives in App; locked nodes stay disabled here too. */
  onLaunch: (level: RoadmapLevel) => void;
  onExit: () => void;
}

type VisualState = 'mastered' | 'active' | 'retry' | 'locked';

const VISUAL_META: Record<VisualState, { label: string; pose: PippinPose; kicker: string }> = {
  mastered: { label: 'Mastered', pose: 'happy', kicker: 'Mastery Pass earned' },
  active: { label: 'Active', pose: 'thinking', kicker: 'Next up on the climb' },
  retry: { label: 'Retry Queue', pose: 'confused', kicker: 'Needs a revisit' },
  locked: { label: 'Locked', pose: 'idle', kicker: 'Further up the trail' },
};

/**
 * Roadmap — fullscreen interactive climb. A minimal floating bar carries the
 * exit control, overall mastery and progress sheet; the map canvas fills the
 * viewport; selecting any node slides in the inspector drawer where Pippin
 * reflects the node state (Active, Mastered >=72%, Retry Queue, Locked) and a
 * single primary CTA launches the lesson through the App's launch guard.
 */
export function Roadmap({ state, today, terrainOverrides, onLaunch, onExit }: RoadmapProps) {
  const levels = useMemo(() => (state.tree ? roadmapLevels(state.tree) : []), [state.tree]);
  const masteredIds = state.progress.masteredSubdivisionIds;
  const stateMap = useMemo(() => buildLevelStateMap(levels, masteredIds), [levels, masteredIds]);
  const masteredCount = levels.filter((level) => stateMap[level.node.id] === 'completed').length;
  const overallPct = levels.length > 0 ? Math.round((masteredCount / levels.length) * 100) : 0;
  const groups = useMemo(() => groupLevelsByBiome(levels), [levels]);
  const activeLevel = levels.find((level) => stateMap[level.node.id] === 'current') ?? null;
  const plan = useMemo(
    () => roadmapPlan(treeInputFrom(state.profile, state.learnerName, state.constraints)),
    [state.profile, state.learnerName, state.constraints],
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [progressOpen, setProgressOpen] = useState(false);
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);

  const selected = useMemo(() => {
    if (!selectedId) return null;
    const level = levels.find((entry) => entry.node.id === selectedId);
    if (!level) return null;
    const raw: NodeState = stateMap[level.node.id] ?? 'upcoming';
    const bestScore = state.mastery[level.node.id]?.bestScore ?? (raw === 'completed' ? 100 : 0);
    const openErrors = state.errorLog.filter((item) => item.nodeId === level.node.id && !item.resolved);
    const dueErrors = openErrors.filter((item) => item.dueDate <= today);
    let visual: VisualState;
    if (raw === 'completed' && bestScore >= MASTERY_THRESHOLD) visual = 'mastered';
    else if (raw === 'completed') visual = 'retry';
    else if (dueErrors.length > 0) visual = 'retry';
    else if (raw === 'current') visual = 'active';
    else visual = 'locked';
    return {
      level,
      raw,
      bestScore,
      openErrors,
      dueErrors,
      visual,
      locked: raw === 'upcoming' || raw === 'locked',
    };
  }, [selectedId, levels, stateMap, state.mastery, state.errorLog, today]);

  const handleSelect = useCallback(
    (level: RoadmapLevel) => {
      setProgressOpen(false);
      // Clicking the already-selected node collapses the inspector again.
      if (selectedId === level.node.id) {
        setSelectedId(null);
        return;
      }
      setSelectedId(level.node.id);
      // Keep the inspected node in view as the drawer slides in (instant, reduced-motion safe).
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>('.biome-map-roadmap .map-node.is-selected')
          ?.scrollIntoView({ block: 'center', inline: 'nearest' });
      });
    },
    [selectedId],
  );

  const closeDrawer = useCallback(() => setSelectedId(null), []);

  useEffect(() => {
    if (!selectedId && !progressOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (selectedId) setSelectedId(null);
      else setProgressOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, progressOpen]);

  // Move focus into the inspector when a node is selected so keyboard and
  // screen-reader users land on the drawer instead of the map behind it.
  useEffect(() => {
    if (!selectedId) return;
    const raf = window.requestAnimationFrame(() => drawerCloseRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(raf);
  }, [selectedId]);

  const meta = selected ? VISUAL_META[selected.visual] : null;

  const statusCopy = !selected
    ? ''
    : selected.visual === 'mastered'
      ? `Mastered at ${selected.bestScore}% — above the ${MASTERY_THRESHOLD}% threshold. Revisit any time to keep it fresh.`
      : selected.visual === 'active'
        ? `Next up on the climb. Score ${MASTERY_THRESHOLD}% or more to master this level and unlock the next.`
        : selected.visual === 'retry'
          ? selected.dueErrors.length > 0
            ? `${selected.dueErrors.length} concept${selected.dueErrors.length === 1 ? '' : 's'} due today from this level. They come back at the start of the next session.`
            : `Best score ${selected.bestScore}% is below the ${MASTERY_THRESHOLD}% mastery threshold — retake the lesson.`
          : activeLevel
            ? `Locked. Finish Level ${activeLevel.number} to unlock this level.`
            : 'Locked. Complete the earlier levels to unlock this one.';

  const launchLabel = !selected
    ? ''
    : selected.locked
      ? 'Locked'
      : selected.raw === 'completed'
        ? `Review Level ${selected.level.number}`
        : `Start Level ${selected.level.number} lesson`;

  return (
    <main className="roadmap-screen" data-testid="roadmap">
      <h1 className="sr-only">{state.profile.skill} roadmap</h1>

      <header className="roadmap-bar">
        <div className="roadmap-bar-left">
          <button
            type="button"
            className="dp-icon-btn roadmap-exit"
            data-testid="roadmap-exit"
            aria-label="Exit roadmap"
            title="Exit to Home"
            onClick={onExit}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <div className="roadmap-bar-title">
            <span className="eyebrow">Interactive roadmap</span>
            <strong>
              {state.profile.skill}
              {levels.length > 0
                ? activeLevel
                  ? ` · Level ${activeLevel.number} of ${levels.length}`
                  : ` · ${masteredCount} of ${levels.length} mastered`
                : ''}
            </strong>
          </div>
        </div>

        <div className="roadmap-bar-right">
          <span className="roadmap-pill roadmap-pill-mastery" title="Overall mastery">
            <Trophy size={13} aria-hidden="true" />
            <span data-testid="overall-mastery">{overallPct}%</span>
          </span>
          <span
            className="roadmap-pill roadmap-pill-ceiling"
            data-testid="roadmap-ceiling-badge"
            title={`Expected Ceiling: ${plan.budgetHours} budgeted hours`}
          >
            Ceiling {plan.budgetHours}h
          </span>
          <button
            type="button"
            className={`btn-3d btn-sm roadmap-progress-btn ${progressOpen ? 'btn-ghost' : 'btn-void'}`}
            data-testid="roadmap-progress-toggle"
            aria-expanded={progressOpen}
            aria-controls="roadmap-progress-panel"
            onClick={() => setProgressOpen((value) => !value)}
          >
            <BarChart3 size={15} aria-hidden="true" />
            <span className="roadmap-progress-label">Progress</span>
          </button>
        </div>

        {progressOpen ? (
          <section
            id="roadmap-progress-panel"
            className="roadmap-progress-panel"
            data-testid="roadmap-summary"
            aria-label="Roadmap progress"
          >
            <div className="roadmap-overall">
              <div className="roadmap-overall-copy">
                <span className="eyebrow">
                  <Trophy size={13} aria-hidden="true" /> Overall mastery
                </span>
                <strong>{overallPct}%</strong>
                <span className="stat-note">
                  {masteredCount} of {levels.length} levels mastered
                  {activeLevel ? ` · active: Level ${activeLevel.number}` : ''}
                </span>
              </div>
              <div
                className="progress-track progress-track-lg"
                role="progressbar"
                aria-valuenow={overallPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Overall mastery"
              >
                <span
                  className="is-leaf"
                  style={{ transform: `scaleX(${Math.min(100, Math.max(0, overallPct)) / 100})` }}
                />
              </div>
            </div>

            <div className="roadmap-ceiling card-soft" data-testid="expected-ceiling">
              <span className="eyebrow">Expected Ceiling</span>
              <strong>{plan.budgetHours} budgeted hours</strong>
              <span className="stat-note">
                {plan.targetLevels} daily quests · {plan.minutesPerSession} min · {plan.capstoneCount} checkpoints
              </span>
            </div>

            {groups.length > 0 ? (
              <div className="biome-bars" data-testid="biome-bars">
                {groups.map((group) => {
                  const done = group.levels.filter((level) => stateMap[level.node.id] === 'completed').length;
                  const total = group.levels.length;
                  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                  return (
                    <div key={group.biome.id} className="biome-bar-row" data-testid={`biome-bar-${group.biome.id}`}>
                      <span className="biome-bar-name" style={{ color: group.biome.accent }}>
                        {group.biome.name}
                      </span>
                      <div
                        className="progress-track"
                        role="progressbar"
                        aria-valuenow={pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${group.biome.name} mastery`}
                      >
                        <span
                          style={{
                            transform: `scaleX(${Math.min(100, Math.max(0, pct)) / 100})`,
                            background: group.biome.accent,
                          }}
                        />
                      </div>
                      <span className="biome-bar-count">
                        {done}/{total} · {pct}%
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        ) : null}
      </header>

      <div className={`roadmap-canvas ${selected ? 'has-drawer' : ''}`}>
        {levels.length > 0 ? (
          <BiomeMap
            levels={levels}
            stateMap={stateMap}
            mode="roadmap"
            terrainOverrides={terrainOverrides}
            onSelect={handleSelect}
            selectedNodeId={selectedId}
          />
        ) : (
          <section className="card-3d empty-card roadmap-empty">
            <h2>No roadmap yet</h2>
            <p className="stat-note">Generate a roadmap from setup to see your climb here.</p>
          </section>
        )}

        {selected && meta ? (
          <aside
            key={selected.level.node.id}
            className={`roadmap-drawer roadmap-drawer-${selected.visual}`}
            role="dialog"
            aria-label={`Level ${selected.level.number} inspector`}
            data-testid="roadmap-drawer"
            data-state={selected.visual}
          >
            <header className="roadmap-drawer-head">
              <div className="roadmap-drawer-title">
                <span className="eyebrow" style={{ color: selected.level.biome.accent }}>
                  Level {selected.level.number} · Biome {selected.level.biome.tier + 1}
                </span>
                <h2>{selected.level.node.title}</h2>
                <p className="roadmap-drawer-sub">
                  {selected.level.branch.title} · {selected.level.biome.name}
                </p>
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                className="dp-icon-btn"
                data-testid="roadmap-drawer-close"
                aria-label="Close level details"
                onClick={closeDrawer}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            <div
              className={`roadmap-pippin roadmap-pippin-${selected.visual}`}
              data-testid="roadmap-pippin"
              data-pose={meta.pose}
              data-state={selected.visual}
            >
              <Pippin pose={meta.pose} size={120} label={`Pippin is ${meta.label.toLowerCase()}`} />
              <div className="roadmap-pippin-copy">
                <span className={`roadmap-state-chip is-${selected.visual}`}>
                  {selected.visual === 'mastered' ? (
                    <CheckCircle2 size={13} aria-hidden="true" />
                  ) : selected.visual === 'locked' ? (
                    <Lock size={13} aria-hidden="true" />
                  ) : selected.visual === 'retry' ? (
                    <RefreshCw size={13} aria-hidden="true" />
                  ) : (
                    <Sparkles size={13} aria-hidden="true" />
                  )}
                  {meta.label}
                </span>
                <strong>{meta.kicker}</strong>
                <p>{statusCopy}</p>
              </div>
            </div>

            <dl className="roadmap-facts">
              <div>
                <dt>Best score</dt>
                <dd data-testid="roadmap-best-score">{selected.bestScore}%</dd>
              </div>
              <div>
                <dt>Mastery at</dt>
                <dd>{MASTERY_THRESHOLD}%+</dd>
              </div>
              <div>
                <dt>Rusty due</dt>
                <dd>{selected.dueErrors.length}</dd>
              </div>
            </dl>

            {selected.dueErrors.length > 0 ? (
              <div className="roadmap-retry-list" data-testid="roadmap-retry-list">
                <span className="eyebrow">
                  <RefreshCw size={12} aria-hidden="true" /> Retry Queue due today
                </span>
                <ul>
                  {selected.dueErrors.slice(0, 3).map((item) => (
                    <li key={item.id}>{item.concept}</li>
                  ))}
                </ul>
                {selected.dueErrors.length > 3 ? <small>+{selected.dueErrors.length - 3} more</small> : null}
              </div>
            ) : selected.openErrors.length > 0 ? (
              <p className="stat-note">
                {selected.openErrors.length} rusty check{selected.openErrors.length === 1 ? '' : 's'} scheduled from this
                level.
              </p>
            ) : null}

            <div className="roadmap-drawer-cta">
              <button
                type="button"
                className={`btn-3d roadmap-launch-btn ${selected.locked ? 'btn-void' : 'btn-primary'}`}
                data-testid="roadmap-launch"
                disabled={selected.locked}
                onClick={() => onLaunch(selected.level)}
              >
                {selected.locked ? (
                  <Lock size={16} aria-hidden="true" />
                ) : selected.raw === 'completed' ? (
                  <RefreshCw size={16} aria-hidden="true" />
                ) : (
                  <PlayCircle size={17} aria-hidden="true" />
                )}
                {launchLabel}
                {selected.locked ? null : <ArrowRight size={16} aria-hidden="true" />}
              </button>
              <span className="roadmap-cta-note">
                {selected.locked
                  ? activeLevel
                    ? `Finish Level ${activeLevel.number} to unlock.`
                    : 'Complete earlier levels to unlock.'
                  : selected.raw === 'completed'
                    ? `Spaced review keeps mastery at ${MASTERY_THRESHOLD}%+.`
                    : `Score ${MASTERY_THRESHOLD}%+ to master this level; misses go to the Retry Queue.`}
              </span>
            </div>
          </aside>
        ) : null}
      </div>
    </main>
  );
}
