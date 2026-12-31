import { useMemo } from 'react';
import { Map as MapIcon, PlayCircle } from 'lucide-react';
import { DOMAIN_LABEL, TRACK_MODE_LABEL, type AppState } from '../types';
import { buildLevelStateMap, learnStateFor, roadmapLevels, roadmapPlan, type RoadmapLevel } from '../lib/curriculum';
import { detectSkillDomain, trackModeForDomain } from '../lib/domain';
import { treeInputFrom } from '../lib/input';
import { BiomeMap } from './LearnMap';

interface LearnProps {
  state: AppState;
  terrainOverrides: Record<number, string>;
  onSelect: (level: RoadmapLevel) => void;
}

/**
 * Learn — the interactive bottom-to-top climb across the five illustrated
 * biomes. Selecting a level launches the full-screen Session Player; sessions
 * are never launched inside a cramped drawer.
 */
export function Learn({ state, terrainOverrides, onSelect }: LearnProps) {
  const levels = useMemo(() => (state.tree ? roadmapLevels(state.tree) : []), [state.tree]);
  const stateMap = useMemo(
    () => buildLevelStateMap(levels, state.progress.masteredSubdivisionIds),
    [levels, state.progress.masteredSubdivisionIds],
  );
  const mastered = levels.filter((level) => stateMap[level.node.id] === 'completed').length;
  const active = levels.find((level) => stateMap[level.node.id] === 'current') ?? null;
  const domain = detectSkillDomain(state.profile.skill);
  const track = trackModeForDomain(domain);
  const plan = useMemo(
    () => roadmapPlan(treeInputFrom(state.profile, state.learnerName, state.constraints)),
    [state.profile, state.learnerName, state.constraints],
  );

  return (
    <main className="page learn" data-testid="learn">
      <section className="page-head">
        <div>
          <span className="eyebrow"><PlayCircle size={13} aria-hidden="true" /> Learn · interactive climb</span>
          <h1>Climb from Level 1 to Level {levels.length}</h1>
          <p className="page-sub">
            {mastered} of {levels.length} levels mastered. Level 1 starts at the bottom and the trail climbs one biome at a
            time. Only the active level opens as a lesson; mastered levels open for review; future levels stay locked until you reach them.
          </p>
          <div className="badge-row">
            <span className="badge badge-sky">{DOMAIN_LABEL[domain]}</span>
            <span className={`badge ${track === 'guided' ? 'badge-amber' : 'badge-leaf'}`}>{TRACK_MODE_LABEL[track]}</span>
            <span className="badge badge-amber" data-testid="learn-ceiling" title="Expected Ceiling from total budgeted session hours">
              Expected Ceiling: {plan.budgetHours} budgeted hours
            </span>
            {active ? (
              <span className="badge badge-soft" data-testid="learn-current">
                Active: Level {active.number} · {active.node.title}
              </span>
            ) : (
              <span className="badge badge-leaf">All levels mastered</span>
            )}
          </div>
        </div>
      </section>

      {levels.length > 0 ? (
        <BiomeMap
          levels={levels}
          stateMap={stateMap}
          mode="learn"
          terrainOverrides={terrainOverrides}
          onSelect={(level) => onSelect(level)}
        />
      ) : (
        <section className="card-3d empty-card">
          <h2><MapIcon size={18} aria-hidden="true" /> No roadmap yet</h2>
          <p className="stat-note">Generate a roadmap from setup to start climbing.</p>
        </section>
      )}
      <p className="learn-state-legend" aria-label="Map node states">
        <span className="legend-chip is-dormant">Dormant — locked until you reach it</span>
        <span className="legend-chip is-active">Active — next up (opens as a lesson)</span>
        <span className="legend-chip is-mastered">Mastered — proven (opens for review)</span>
        <span className="legend-note">Current node: {active ? learnStateFor(stateMap[active.node.id]) : 'none'}</span>
      </p>
    </main>
  );
}
