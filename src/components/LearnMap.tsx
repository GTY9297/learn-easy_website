import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Crosshair, Crown, Lock, Sparkles } from 'lucide-react';
import type { NodeState } from '../types';
import {
  biomeRangeLabel,
  groupLevelsByBiome,
  learnStateFor,
  type Biome,
  type RoadmapLevel,
} from '../lib/curriculum';
import { isMiniCapstoneLevel } from '../lib/sessionPlan';
import { terrainImageUrl } from '../lib/terrain';

interface BiomeMapProps {
  levels: RoadmapLevel[];
  stateMap: Record<string, NodeState>;
  mode: 'learn' | 'roadmap';
  onSelect?: (level: RoadmapLevel, state: NodeState) => void;
  terrainOverrides?: Record<number, string>;
  selectedNodeId?: string | null;
}

interface Point {
  x: number;
  y: number;
}

const STATE_LABEL: Record<string, string> = {
  completed: 'Mastered',
  current: 'Active',
  upcoming: 'Locked',
  locked: 'Locked',
};

function terrainStyle(biome: Biome): React.CSSProperties {
  return {
    background: `linear-gradient(180deg, ${biome.skyTop} 0%, ${biome.skyBottom} 58%, ${biome.ground} 58%, ${biome.hill} 100%)`,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function BiomeSection({
  biome,
  levels,
  stateMap,
  mode,
  onSelect,
  terrainOverrides,
  selectedNodeId,
}: {
  biome: Biome;
  /** Ordered top-to-bottom for display: the biome's final lesson at the top, Level 1-range start at the bottom. */
  levels: RoadmapLevel[];
  stateMap: Record<string, NodeState>;
  mode: 'learn' | 'roadmap';
  onSelect?: (level: RoadmapLevel, state: NodeState) => void;
  terrainOverrides: Record<number, string>;
  selectedNodeId?: string | null;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [paths, setPaths] = useState<Array<{ d: string; tone: 'mastered' | 'active' | 'dormant' }>>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [terrainBroken, setTerrainBroken] = useState(false);
  // Biomes / arcs are collapsible on the Learn climb (expanded by default).
  const [collapsed, setCollapsed] = useState(false);
  const imageUrl = terrainImageUrl(biome.tier, terrainOverrides);
  const firstLevel = Math.min(...levels.map((level) => level.number));
  const lastLevel = Math.max(...levels.map((level) => level.number));
  const rangeLabel = biomeRangeLabel(biome, lastLevel);
  const showTerrain = Boolean(imageUrl) && !terrainBroken;

  useEffect(() => {
    setTerrainBroken(false);
  }, [imageUrl]);

  const recompute = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const bodyRect = body.getBoundingClientRect();
    const points: Array<Point | null> = levels.map((_, index) => {
      const el = nodeRefs.current[index];
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left - bodyRect.left + rect.width / 2,
        y: rect.top - bodyRect.top + rect.height / 2,
      };
    });
    const nextPaths: Array<{ d: string; tone: 'mastered' | 'active' | 'dormant' }> = [];
    for (let index = 0; index < points.length - 1; index += 1) {
      const from = points[index];
      const to = points[index + 1];
      if (!from || !to) continue;
      const midY = (from.y + to.y) / 2;
      const d = `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${from.x.toFixed(1)} ${midY.toFixed(1)}, ${to.x.toFixed(1)} ${midY.toFixed(1)}, ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
      const a = stateMap[levels[index]!.node.id];
      const b = stateMap[levels[index + 1]!.node.id];
      const tone = a === 'completed' && b === 'completed' ? 'mastered' : a === 'current' || b === 'current' ? 'active' : 'dormant';
      nextPaths.push({ d, tone });
    }
    setPaths(nextPaths);
    setSize({ w: bodyRect.width, h: bodyRect.height });
  }, [levels, stateMap]);

  // Recompute after mount, data changes, and biome expand/collapse (the body remounts on expand).
  useLayoutEffect(() => {
    recompute();
  }, [recompute, collapsed]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', recompute);
      return () => window.removeEventListener('resize', recompute);
    }
    const observer = new ResizeObserver(() => recompute());
    observer.observe(body);
    window.addEventListener('resize', recompute);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', recompute);
    };
  }, [recompute]);

  return (
    <section
      className={`biome-card biome-motif-${biome.motif}`}
      data-testid={`biome-${biome.id}`}
      data-biome-tier={biome.tier}
      style={{ ['--biome-accent' as string]: biome.accent, ['--biome-accent-dark' as string]: biome.accentDark }}
    >
      <header className="biome-head" style={terrainStyle(biome)}>
        <span className="biome-scenery" aria-hidden="true">
          <span className="biome-hill biome-hill-a" />
          <span className="biome-hill biome-hill-b" />
        </span>
        <div className="biome-head-copy">
          <span className="biome-tier">Biome {biome.tier + 1}</span>
          <h3>{biome.name}</h3>
          <p>{biome.subtitle}</p>
        </div>
        <span className="biome-range" title={rangeLabel}>
          {rangeLabel}
        </span>
        {mode === 'learn' ? (
          <button
            type="button"
            className="biome-toggle"
            data-testid={`biome-toggle-${biome.tier}`}
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${biome.name} arc`}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            {collapsed ? 'Expand' : 'Collapse'}
          </button>
        ) : null}
      </header>

      {collapsed ? null : (
      <div className="biome-body" ref={bodyRef}>
        <div className="biome-body-bg" aria-hidden="true">
          {showTerrain ? (
            <img
              className="biome-terrain-img biome-body-art"
              src={imageUrl!}
              alt=""
              aria-hidden="true"
              width={640}
              height={360}
              decoding="async"
              onError={() => setTerrainBroken(true)}
            />
          ) : null}
          <span className="biome-body-scrim" />
        </div>
        <svg
          className="biome-connectors"
          width={size.w}
          height={size.h}
          viewBox={`0 0 ${size.w} ${size.h}`}
          aria-hidden="true"
        >
          {paths.map((path, index) => (
            <path key={index} d={path.d} className={`biome-connector is-${path.tone}`} />
          ))}
        </svg>

        <ol className="biome-nodes">
          {levels.map((level, index) => {
            const state = stateMap[level.node.id] ?? 'upcoming';
            const learnState = mode === 'learn' ? learnStateFor(state) : null;
            // Strict sequential locking: on the Learn map only the active frontier
            // (current) and mastered (completed) nodes are interactive buttons;
            // locked future nodes render as non-clickable elements. On the
            // fullscreen Roadmap every node opens the inspector drawer, where the
            // primary CTA and the launch guard decide whether a lesson can start.
            const locked = state === 'upcoming' || state === 'locked';
            const interactive = typeof onSelect === 'function' && (mode === 'learn' ? !locked : true);
            const isSelected = selectedNodeId === level.node.id;
            const capstone = isMiniCapstoneLevel(level.number);
            // The final lesson of each biome is its House / Checkpoint / Boss gate.
            const gate = level.number === lastLevel;
            const testId = mode === 'learn' ? `map-node-${level.node.id}` : `roadmap-node-${level.node.id}`;
            const content = (
              <>
                <span className={`map-node-bubble is-${state}`} aria-hidden="true">
                  {state === 'completed' ? (
                    <Check size={20} strokeWidth={3.2} />
                  ) : locked ? (
                    <Lock size={16} />
                  ) : gate ? (
                    <Crown size={20} strokeWidth={2.4} />
                  ) : (
                    level.number
                  )}
                </span>
                <span className="map-node-copy">
                  <span className="map-node-kicker">
                    Level {level.number} · {level.branch.title}
                    {gate ? <span className="map-node-gate-tag"> · Biome gate</span> : null}
                    {capstone ? <span className="map-node-capstone"> · Mini-capstone</span> : null}
                  </span>
                  <span className="map-node-title">{level.node.title}</span>
                </span>
                <span className={`map-node-chip is-${state}`}>
                  {learnState === 'active' ? <Sparkles size={12} aria-hidden="true" /> : null}
                  {locked ? <Lock size={10} aria-hidden="true" /> : null}
                  {STATE_LABEL[state] ?? 'Locked'}
                </span>
              </>
            );
            return (
              <li key={level.node.id} className={`map-node-row ${gate ? 'is-gate-row' : ''}`}>
                <div
                  className="map-node-anchor"
                  ref={(el) => {
                    nodeRefs.current[index] = el;
                  }}
                >
                  
                  {interactive ? (
                    <button
                      type="button"
                      className={`map-node is-${state} ${gate ? 'is-gate' : ''} ${isSelected ? 'is-selected' : ''}`}
                      data-testid={testId}
                      data-state={learnState ?? state}
                      data-level={level.number}
                      data-hierarchy={gate ? 'gate' : 'lesson'}
                      data-capstone={capstone ? 'true' : undefined}
                      aria-expanded={mode === 'roadmap' ? isSelected : undefined}
                      aria-label={`Level ${level.number}: ${level.node.title} — ${STATE_LABEL[state]}${gate ? ' (biome gate)' : ''}${state === 'completed' && mode === 'learn' ? ' (review)' : ''}`}
                      onClick={() => onSelect?.(level, state)}
                    >
                      {content}
                    </button>
                  ) : (
                    <div
                      className={`map-node is-${state} ${gate ? 'is-gate' : ''} ${mode === 'roadmap' ? 'is-readonly' : 'is-locked'} ${isSelected ? 'is-selected' : ''}`}
                      data-testid={testId}
                      data-state={learnState ?? state}
                      data-level={level.number}
                      data-hierarchy={gate ? 'gate' : 'lesson'}
                      data-capstone={capstone ? 'true' : undefined}
                      data-locked={mode === 'learn' && locked ? 'true' : undefined}
                      aria-readonly={mode === 'roadmap' ? 'true' : undefined}
                      aria-disabled={locked || mode === 'roadmap' ? 'true' : undefined}
                      aria-label={`Level ${level.number}: ${level.node.title} — ${STATE_LABEL[state]}${gate ? ' (biome gate)' : ''}${locked && mode === 'learn' ? ' (locked)' : ''}`}
                    >
                      {content}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <span className="biome-level-span" aria-hidden="true">
          ↑ Level {firstLevel} → {lastLevel}
        </span>
      </div>
      )}
    </section>
  );
}

export function BiomeMap({ levels, stateMap, mode, onSelect, terrainOverrides = {}, selectedNodeId = null }: BiomeMapProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const groups = useMemo(() => groupLevelsByBiome(levels), [levels]);
  // True bottom-to-top climb: the highest biome renders at the top of the
  // stack and Biome 1 at the bottom. Inside each biome the final lesson
  // renders at the top and the first lesson at the bottom.
  const orderedGroups = useMemo(() => [...groups].reverse(), [groups]);
  const activeLevel = useMemo(
    () => levels.find((level) => stateMap[level.node.id] === 'current') ?? null,
    [levels, stateMap],
  );
  const activeId = activeLevel?.node.id ?? null;

  const scrollToActive = useCallback((behavior: ScrollBehavior) => {
    const el = scrollRef.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>('.map-node.is-current');
    if (!target) {
      el.scrollTo({ top: el.scrollHeight, behavior });
      return;
    }
    const wrapRect = el.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const targetTop = el.scrollTop + (targetRect.top - wrapRect.top) - el.clientHeight * 0.62 + targetRect.height / 2;
    el.scrollTo({ top: Math.max(0, targetTop), behavior });
  }, []);

  // Auto-scroll to the active node on mount / when the frontier moves.
  // Instant (not smooth) so layout stays deterministic; reduced-motion safe.
  useLayoutEffect(() => {
    let cancelled = false;
    scrollToActive('auto');
    const raf = window.requestAnimationFrame(() => {
      if (!cancelled) scrollToActive('auto');
    });
    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) scrollToActive('auto');
      });
    }
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [mode, levels.length, activeId, scrollToActive]);

  return (
    <div
      className={`biome-map biome-map-${mode}`}
      data-testid={`biome-map-${mode}`}
      ref={scrollRef}
    >
      {mode === 'learn' || activeLevel ? (
        <div className="map-jump-row">
          <button
            type="button"
            className="map-jump-btn"
            data-testid={mode === 'learn' ? 'jump-to-active' : 'roadmap-jump-active'}
            onClick={() => scrollToActive(prefersReducedMotion() ? 'auto' : 'smooth')}
          >
            <Crosshair size={13} aria-hidden="true" />
            {activeLevel ? `Jump to active · Level ${activeLevel.number}` : 'Jump to start'}
          </button>
        </div>
      ) : null}
      <div className="biome-stack flex flex-col">
        {orderedGroups.map((group) => {
          // Within EVERY biome: final lesson at the top, Level 1 of the arc at the bottom.
          const ordered = [...group.levels].reverse();
          return (
            <BiomeSection
              key={group.biome.id}
              biome={group.biome}
              levels={ordered}
              stateMap={stateMap}
              mode={mode}
              onSelect={onSelect}
              terrainOverrides={terrainOverrides}
              selectedNodeId={selectedNodeId}
            />
          );
        })}
      </div>
    </div>
  );
}
