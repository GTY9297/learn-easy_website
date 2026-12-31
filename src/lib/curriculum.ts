/* Drift.Path — curriculum scaling, dynamic budget + biome roadmap helpers
 * (pure/shared by the browser, the server routes and tests).
 *
 * One source of truth for how a learner's deadline, minutes per session,
 * active days per week and scope turn into a roadmap, plus the dynamic
 * questions/drill-block budget. The budget is computed server-side (and
 * mirrored client-side for validation) from timeline urgency and
 * activeDaysPerWeek — it is never hardcoded to 5.
 */

import type {
  LearningTree,
  LearningTreeBranch,
  LearningTreeNode,
  LearnNodeState,
  Level,
  NodeState,
  ScopeMode,
  TreeInput,
} from '../types';
import { CORE_SCOPE_RATIO, MAX_SESSION_MINUTES, MIN_SESSION_MINUTES, SCOPE_DEMAND_MINUTES } from './feasibility';
import {
  CAPSTONE_EVERY,
  budgetedHours,
  questionsForPractice,
  splitTeachPractice,
} from './sessionPlan';

export { MAX_SESSION_MINUTES, MIN_SESSION_MINUTES };

export const ROADMAP_MIN_LEVELS = 6;
/**
 * Bounded roadmap ceiling. Large enough to honour the 1:1 daily-quest floor
 * for plans like 4 days/week × 6 months (~104 active days) while still
 * keeping one tree request bounded (no 365-day single AI call).
 */
export const ROADMAP_MAX_LEVELS = 140;
export const ROADMAP_MIN_BRANCHES = 3;
export const ROADMAP_MAX_BRANCHES = 18;
export const ROADMAP_MIN_NODES_PER_BRANCH = 2;
export const ROADMAP_MAX_NODES_PER_BRANCH = 8;
export const LEVELS_PER_BIOME = 10;

/**
 * Dynamic checks/drill blocks per lesson are clamped to this range.
 * The floor is 3 so every session has Easy, Intermediate and Expert tiers.
 */
export const MIN_QUESTIONS_PER_LESSON = 3;
export const MAX_QUESTIONS_PER_LESSON = 10;

export type CurriculumDepth = 'concise' | 'standard' | 'deep';

export type PlanInput = Pick<TreeInput, 'deadline' | 'minutesPerSession'> &
  Partial<Pick<TreeInput, 'level' | 'activeDaysPerWeek' | 'scope'>>;

export interface RoadmapPlan {
  months: number;
  weeks: number;
  minutesPerSession: number;
  activeDaysPerWeek: number;
  scope: ScopeMode;
  demandMinutes: number;
  availableMinutes: number;
  /** availableMinutes / demandMinutes — timeline urgency (lower = tighter). */
  ratio: number;
  targetLevels: number;
  minLevels: number;
  maxLevels: number;
  branchCount: number;
  /** Dynamic budget: checks per lesson (or drill blocks for physical modes). */
  questionsPerLesson: number;
  lessonMinutes: number;
  depth: CurriculumDepth;
  depthLabel: string;
  biomeCount: number;
  /** Active study days between today and the deadline at the chosen weekly pace. */
  totalActiveDays: number;
  /** 1:1 daily-quest floor: at least one distinct quest per active day (bounded). */
  questFloor: number;
  /** Total budgeted minutes across all quests (targetLevels × minutesPerSession). */
  budgetMinutes: number;
  /** Expected Ceiling: total budgeted hours for the plan. */
  budgetHours: number;
  /** Every Nth level is a mini-capstone checkpoint. */
  capstoneEvery: number;
  /** Number of periodic mini-capstone checkpoints in the roadmap. */
  capstoneCount: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeMinutesPerSession(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return 20;
  return clamp(Math.round(numeric), MIN_SESSION_MINUTES, MAX_SESSION_MINUTES);
}

/** Kept as a named alias for older callers/tests. */
export const normalizeDailyMinutes = normalizeMinutesPerSession;

export function normalizeActiveDaysPerWeek(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return 5;
  return clamp(Math.round(numeric), 1, 7);
}

export function normalizeScope(value: unknown): ScopeMode {
  return value === 'core' ? 'core' : 'full';
}

/**
 * Turn a free-form deadline label (preset, custom month count, or an exact
 * target date) into a month count. Presets resolve first; an explicit
 * "(target date YYYY-MM-DD)" suffix is the fallback for custom dates.
 */
export function parseDeadlineMonths(deadline: string, now: Date = new Date()): number {
  const text = (deadline || '').trim();
  const lower = text.toLowerCase();

  const years = /(\d+(?:\.\d+)?)\s*years?/.exec(lower);
  if (years) return clamp(parseFloat(years[1]!) * 12, 0.25, 36);
  const months = /(\d+(?:\.\d+)?)\s*months?/.exec(lower);
  if (months) return clamp(parseFloat(months[1]!), 0.25, 36);

  const target = /\(target date\s+(\d{4}-\d{2}-\d{2})\)/i.exec(text);
  if (target) {
    const targetDate = new Date(`${target[1]}T00:00:00`);
    if (!Number.isNaN(targetDate.getTime())) {
      const days = (targetDate.getTime() - now.getTime()) / 86_400_000;
      return clamp(Math.max(0.25, days) / 30.4375, 0.25, 36);
    }
  }
  return 1;
}

export function depthForMinutes(minutesPerSession: number): CurriculumDepth {
  const minutes = normalizeMinutesPerSession(minutesPerSession);
  if (minutes <= 10) return 'concise';
  if (minutes <= 20) return 'standard';
  return 'deep';
}

export function depthLabel(depth: CurriculumDepth): string {
  if (depth === 'concise') return 'Concise lessons + quick checks';
  if (depth === 'standard') return 'Steady explanations + applied checks';
  return 'Deep dives + practice tasks + richer checks';
}

/**
 * Dynamic per-lesson budget (2–6), derived from:
 *   - timeline urgency (available study minutes ÷ scope demand): tighter → more checks per session,
 *   - activeDaysPerWeek: 3 or fewer active days → +1 (fewer, denser sessions),
 *   - lesson depth: deep → +1, concise → −1.
 * Never hardcoded to 5. Server and client both call this exact function.
 */
/**
 * Scale the main question count to the graded-practice minutes (67% of the
 * session), then nudge it by timeline urgency, a sparse week (≤2 active days)
 * and lesson depth. Always clamped to [3, 10] so all three tiers exist.
 */
export function questionsPerLessonFor(
  ratio: number,
  activeDaysPerWeek: number,
  depth: CurriculumDepth,
  minutesPerSession = 20,
): number {
  const safeRatio = Number.isFinite(ratio) ? ratio : 1;
  const days = normalizeActiveDaysPerWeek(activeDaysPerWeek);
  let urgency = 0;
  if (safeRatio < 0.9) urgency = 1;
  else if (safeRatio >= 2.2) urgency = -1;
  const sparseWeek = days <= 2;
  const { practiceMinutes } = splitTeachPractice(minutesPerSession);
  return clamp(questionsForPractice(practiceMinutes, depth, urgency, sparseWeek), MIN_QUESTIONS_PER_LESSON, MAX_QUESTIONS_PER_LESSON);
}

/**
 * Scale the roadmap with the learner's real commitment.
 *   - 1 month at 5 min/session, 2 days/week → a 6-level single-biome sprint
 *   - 6 months at 20 min/session, 5 days/week → ~40 levels across 4 biomes
 *   - 1 year at 30 min/session, 7 days/week → 64 levels, deep lessons
 *   - "core" scope → 70% of the levels (core essentials)
 */
export function roadmapPlan(input: PlanInput, now: Date = new Date()): RoadmapPlan {
  const minutesPerSession = normalizeMinutesPerSession(input.minutesPerSession);
  const activeDaysPerWeek = normalizeActiveDaysPerWeek(input.activeDaysPerWeek);
  const scope = normalizeScope(input.scope);
  const level: Level =
    input.level && input.level in SCOPE_DEMAND_MINUTES ? (input.level as Level) : 'Know the basics';
  const months = parseDeadlineMonths(input.deadline, now);
  const weeks = months * 4.345;
  const demandBase = SCOPE_DEMAND_MINUTES[level] ?? SCOPE_DEMAND_MINUTES['Know the basics'];
  const demandMinutes = Math.round(demandBase * (scope === 'core' ? CORE_SCOPE_RATIO : 1));
  const totalDays = months * 30.4375;
  const availableSessions = (totalDays / 7) * activeDaysPerWeek;
  const availableMinutes = Math.round(availableSessions * minutesPerSession);
  const ratio = demandMinutes > 0 ? availableMinutes / demandMinutes : 0;

  const scopeFactor = scope === 'core' ? 0.7 : 1;
  // Seconds-free scaling: base density from commitment, then the 1:1 quest floor.
  const totalActiveDays = Math.max(1, Math.round(activeDaysPerWeek * weeks));
  const scaledLevels = Math.round(weeks * (0.35 + activeDaysPerWeek * minutesPerSession * 0.012) * scopeFactor);
  const questFloor = clamp(totalActiveDays, 1, ROADMAP_MAX_LEVELS);
  const targetLevels = clamp(Math.max(scaledLevels, questFloor), ROADMAP_MIN_LEVELS, ROADMAP_MAX_LEVELS);
  const tolerance = Math.max(2, Math.round(targetLevels * 0.15));
  const minLevels = Math.max(ROADMAP_MIN_LEVELS, targetLevels - tolerance);
  const maxLevels = Math.min(ROADMAP_MAX_LEVELS, targetLevels + tolerance);
  const branchCount = clamp(Math.round(targetLevels / 7), ROADMAP_MIN_BRANCHES, ROADMAP_MAX_BRANCHES);
  const depth = depthForMinutes(minutesPerSession);
  const questionsPerLesson = questionsPerLessonFor(ratio, activeDaysPerWeek, depth, minutesPerSession);
  const budgetMinutes = targetLevels * minutesPerSession;

  return {
    months,
    weeks,
    minutesPerSession,
    activeDaysPerWeek,
    scope,
    demandMinutes,
    availableMinutes,
    ratio: Math.round(ratio * 100) / 100,
    targetLevels,
    minLevels,
    maxLevels,
    branchCount,
    questionsPerLesson,
    lessonMinutes: minutesPerSession,
    depth,
    depthLabel: depthLabel(depth),
    biomeCount: Math.ceil(maxLevels / LEVELS_PER_BIOME),
    totalActiveDays,
    questFloor,
    budgetMinutes,
    budgetHours: budgetedHours(targetLevels, minutesPerSession),
    capstoneEvery: CAPSTONE_EVERY,
    capstoneCount: Math.floor(targetLevels / CAPSTONE_EVERY),
  };
}

/** Strict scaling gate used by the tree validator and fallback builder. */
export function levelCountWithinPlan(count: number, input: PlanInput, now: Date = new Date()): boolean {
  const plan = roadmapPlan(input, now);
  return count >= plan.minLevels && count <= plan.maxLevels;
}

/** Split `total` levels across `branches`, respecting the per-branch bounds. */
export function distributeLevels(total: number, branches: number): number[] {
  const count = clamp(branches, ROADMAP_MIN_BRANCHES, ROADMAP_MAX_BRANCHES);
  const safeTotal = clamp(total, count * ROADMAP_MIN_NODES_PER_BRANCH, count * ROADMAP_MAX_NODES_PER_BRANCH);
  const base = Math.floor(safeTotal / count);
  const remainder = safeTotal % count;
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
}

/* ---------- Illustrated biome progression (a new biome every 10 levels) ---------- */

export type BiomeMotif = 'garden' | 'workshop' | 'mountain' | 'citadel' | 'sky' | 'aurora' | 'frontier';

export interface Biome {
  tier: number;
  id: string;
  name: string;
  subtitle: string;
  tagline: string;
  levelRange: string;
  accent: string;
  accentDark: string;
  skyTop: string;
  skyBottom: string;
  ground: string;
  hill: string;
  path: string;
  motif: BiomeMotif;
}

interface BiomeSeed {
  id: string;
  name: string;
  subtitle: string;
  tagline: string;
  accent: string;
  accentDark: string;
  skyTop: string;
  skyBottom: string;
  ground: string;
  hill: string;
  path: string;
  motif: BiomeMotif;
}

const CORE_BIOMES: BiomeSeed[] = [
  {
    id: 'home-garden',
    name: 'Home Garden',
    subtitle: 'Cozy home, garden & schoolyard',
    tagline: 'First steps under the oak tree',
    accent: '#58CC02',
    accentDark: '#3F9400',
    skyTop: '#9EDCFF',
    skyBottom: '#FFF4D6',
    ground: '#7CCB52',
    hill: '#5AAE3B',
    path: '#D9A05B',
    motif: 'garden',
  },
  {
    id: 'workshop-town',
    name: 'Workshop Town',
    subtitle: 'Workshop & town courtyard',
    tagline: 'Build real things at the bench',
    accent: '#FF9600',
    accentDark: '#C96A00',
    skyTop: '#FFD39E',
    skyBottom: '#FFF6E4',
    ground: '#E3A45C',
    hill: '#C9853F',
    path: '#8B5E34',
    motif: 'workshop',
  },
  {
    id: 'lookout-peak',
    name: 'Lookout Peak',
    subtitle: 'Lookout & mountain sanctuary',
    tagline: 'Climb above the cloud line',
    accent: '#1CB0F6',
    accentDark: '#0B7FB5',
    skyTop: '#8FD4FF',
    skyBottom: '#EAF8FF',
    ground: '#7CA6C9',
    hill: '#557FAA',
    path: '#F0DDB6',
    motif: 'mountain',
  },
  {
    id: 'sky-citadel',
    name: 'Sky Citadel',
    subtitle: 'Citadel & sky canopy',
    tagline: 'Cross the floating towers',
    accent: '#A560FF',
    accentDark: '#7437D6',
    skyTop: '#BFAAFF',
    skyBottom: '#F7EDFF',
    ground: '#8A76D8',
    hill: '#6953B8',
    path: '#FFE6A7',
    motif: 'citadel',
  },
  {
    id: 'sky-canopy',
    name: 'Sky Canopy',
    subtitle: 'Cloud bridges & floating gardens',
    tagline: 'Walk among the upper stars',
    accent: '#FF6FB5',
    accentDark: '#C93784',
    skyTop: '#FFB7DB',
    skyBottom: '#FFF2F9',
    ground: '#F29AC8',
    hill: '#C6679F',
    path: '#FFF2BC',
    motif: 'sky',
  },
  {
    id: 'aurora-summit',
    name: 'Aurora Summit',
    subtitle: 'Starlight ridge & aurora terraces',
    tagline: 'Beyond the mapped horizon',
    accent: '#2DD4BF',
    accentDark: '#0E8F84',
    skyTop: '#8FE3EC',
    skyBottom: '#ECFFFB',
    ground: '#4BB7B0',
    hill: '#2A8B87',
    path: '#FDE68A',
    motif: 'aurora',
  },
];

const FRONTIER_PALETTES: Array<Pick<BiomeSeed, 'skyTop' | 'skyBottom' | 'ground' | 'hill' | 'path' | 'accent' | 'accentDark'>> = [
  { skyTop: '#FFC49B', skyBottom: '#FFF3E8', ground: '#E88E62', hill: '#BC6442', path: '#FFE7A8', accent: '#FF7043', accentDark: '#B8421C' },
  { skyTop: '#A8C7FF', skyBottom: '#EEF5FF', ground: '#6F8FE8', hill: '#4A67BA', path: '#FFE9B0', accent: '#4F7CFF', accentDark: '#294FC4' },
  { skyTop: '#C4F0B8', skyBottom: '#F4FFEA', ground: '#7CCB6B', hill: '#4D9A4C', path: '#F4D9A0', accent: '#2FA84F', accentDark: '#176B2F' },
];

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Biome for a 1-based level number. Levels 41+ add new biomes automatically. */
export function biomeForLevel(level: number): Biome {
  const safeLevel = Math.max(1, Math.floor(level));
  const tier = Math.floor((safeLevel - 1) / LEVELS_PER_BIOME);
  const start = tier * LEVELS_PER_BIOME + 1;
  const end = start + LEVELS_PER_BIOME - 1;
  const core = CORE_BIOMES[tier];
  if (core) {
    return { ...core, tier, levelRange: `Levels ${start}–${end}` };
  }
  const palette = FRONTIER_PALETTES[tier % FRONTIER_PALETTES.length]!;
  const frontierNumber = tier - CORE_BIOMES.length + 1;
  return {
    tier,
    id: `frontier-${tier + 1}`,
    name: `Frontier ${capitalize(String(frontierNumber))}`,
    subtitle: `A newly charted ${
      ['coral', 'sapphire', 'meadow'][tier % 3] ?? 'frontier'
    } horizon beyond the core biomes`,
    tagline: 'The map keeps growing past the edge',
    levelRange: `Levels ${start}–${end}`,
    motif: 'frontier',
    ...palette,
  };
}

/** Helper used by the map to render long level ranges compactly. */
export function biomeRangeLabel(biome: Biome, levelCount: number): string {
  const start = biome.tier * LEVELS_PER_BIOME + 1;
  const end = Math.min(start + LEVELS_PER_BIOME - 1, levelCount);
  return start === end ? `Level ${start}` : `Levels ${start}–${end}`;
}

/* ---------- Level flattening + states ---------- */

export interface RoadmapLevel {
  number: number;
  indexInBiome: number;
  node: LearningTreeNode;
  branch: LearningTreeBranch;
  biome: Biome;
}

/** Flatten a tree into ordered levels 1..N, each tagged with its biome. */
export function roadmapLevels(tree: LearningTree): RoadmapLevel[] {
  const levels: RoadmapLevel[] = [];
  let number = 0;
  for (const branch of tree.branches) {
    for (const node of branch.nodes) {
      number += 1;
      levels.push({
        number,
        indexInBiome: (number - 1) % LEVELS_PER_BIOME,
        node,
        branch,
        biome: biomeForLevel(number),
      });
    }
  }
  return levels;
}

/**
 * Sequential map states: mastered levels are completed, the first unmastered
 * level is the active/current one, and everything ahead is dormant/upcoming.
 */
export function buildLevelStateMap(levels: RoadmapLevel[], masteredIds: Iterable<string>): Record<string, NodeState> {
  const mastered = masteredIds instanceof Set ? masteredIds : new Set(masteredIds);
  const states: Record<string, NodeState> = {};
  let currentAssigned = false;
  for (const level of levels) {
    if (mastered.has(level.node.id)) {
      states[level.node.id] = 'completed';
    } else if (!currentAssigned) {
      states[level.node.id] = 'current';
      currentAssigned = true;
    } else {
      states[level.node.id] = 'upcoming';
    }
  }
  return states;
}

/** Map internal node states onto the Learn map's dormant | active | mastered vocabulary. */
export function learnStateFor(state: NodeState | undefined): LearnNodeState {
  if (state === 'completed') return 'mastered';
  if (state === 'current') return 'active';
  return 'dormant';
}

export interface RoadmapBiomeGroup {
  biome: Biome;
  levels: RoadmapLevel[];
}

/** Group levels into contiguous biome tiers (used by map + summaries). */
export function groupLevelsByBiome(levels: RoadmapLevel[]): RoadmapBiomeGroup[] {
  const groups: RoadmapBiomeGroup[] = [];
  for (const level of levels) {
    const last = groups[groups.length - 1];
    if (last && last.biome.tier === level.biome.tier) {
      last.levels.push(level);
    } else {
      groups.push({ biome: level.biome, levels: [level] });
    }
  }
  return groups;
}
