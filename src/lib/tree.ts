/* Drift.Path — Learning Tree (roadmap) engine.
 *
 * A roadmap is an ordered list of levels, grouped into branches (3–8) that
 * are rendered as 10-level illustrated biomes. The number of levels and the
 * lesson depth scale with the learner's deadline, minutes per session,
 * active days per week and scope:
 *   - 1 month  at 5 min/session, 2 days/week -> a 6-level single-biome sprint
 *   - 6 months at 20 min/session, 5 days/week -> ~40 levels across 4 biomes
 *   - 1 year   at 30 min/session, 7 days/week -> 64 levels, deep lessons
 *
 * This module owns:
 *   - strict validation of LLM-supplied tree JSON against the scaling plan
 *   - three deterministic fallback roadmaps (only used by an explicit Demo Fallback action)
 *   - a localStorage cache keyed by the full learner profile
 */

import type { LearningTree, LearningTreeBranch, LearningTreeNode, TreeInput } from '../types';
import { isMiniCapstoneLevel } from './sessionPlan';
import {
  ROADMAP_MAX_BRANCHES,
  ROADMAP_MAX_NODES_PER_BRANCH,
  ROADMAP_MIN_BRANCHES,
  ROADMAP_MIN_NODES_PER_BRANCH,
  distributeLevels,
  levelCountWithinPlan,
  normalizeActiveDaysPerWeek,
  normalizeMinutesPerSession,
  normalizeScope,
  roadmapPlan,
  type CurriculumDepth,
} from './curriculum';

export const TREE_CACHE_KEY = 'drift.path.tree.cache.v3';
export const TREE_BRANCH_MIN = ROADMAP_MIN_BRANCHES;
export const TREE_BRANCH_MAX = ROADMAP_MAX_BRANCHES;
export const TREE_NODES_MIN = ROADMAP_MIN_NODES_PER_BRANCH;
export const TREE_NODES_MAX = ROADMAP_MAX_NODES_PER_BRANCH;
export const ROADMAP_TOTAL_MIN = TREE_BRANCH_MIN * TREE_NODES_MIN;
export const ROADMAP_TOTAL_MAX = TREE_BRANCH_MAX * TREE_NODES_MAX;
const MAX_CACHE_ENTRIES = 12;

export const FALLBACK_CONSTRAINTS = ['Skip basics', 'Exam cram', 'Project-first'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function isSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{1,48}$/.test(value);
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug.length >= 2 ? slug : `topic-${slug || 'x'}`;
}

function titleCase(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function normalizeTreeInput(input: TreeInput): TreeInput {
  const constraints: string[] = [];
  for (const raw of input.constraints) {
    const value = cleanText(raw, 40);
    if (value && !constraints.some((c) => c.toLowerCase() === value.toLowerCase())) {
      constraints.push(value);
    }
    if (constraints.length === 2) break;
  }
  return {
    skill: cleanText(input.skill, 60) || 'Python',
    level: cleanText(input.level, 40) || 'New to it',
    goal: cleanText(input.goal, 60) || 'Build a habit',
    deadline: cleanText(input.deadline, 90) || '1 month',
    constraints,
    learnerName: cleanText(input.learnerName, 24) || 'Learner',
    minutesPerSession: normalizeMinutesPerSession(input.minutesPerSession),
    activeDaysPerWeek: normalizeActiveDaysPerWeek(input.activeDaysPerWeek),
    scope: normalizeScope(input.scope),
  };
}

/**
 * Cache key for the full learner profile: (name, skill, level, goal, deadline,
 * minutes per session, active days per week, scope, constraints). Constraint
 * order and letter case do not affect the key.
 */
export function treeCacheKey(input: TreeInput): string {
  const normalized = normalizeTreeInput(input);
  const constraints = normalized.constraints
    .map((c) => c.toLowerCase())
    .sort()
    .join('+');
  return [
    normalized.learnerName.toLowerCase(),
    normalized.skill.toLowerCase(),
    normalized.level.toLowerCase(),
    normalized.goal.toLowerCase(),
    normalized.deadline.toLowerCase(),
    `${normalized.minutesPerSession}m`,
    `${normalized.activeDaysPerWeek}d`,
    normalized.scope,
    constraints,
  ].join('|');
}

/* ---------- Validation ---------- */

function parseTreeShape(raw: unknown, identity?: TreeInput): LearningTree | null {
  if (!isRecord(raw)) return null;

  // Strict schema presence: every top-level key must exist with the right type.
  if (
    typeof raw.goal !== 'string' ||
    typeof raw.learnerName !== 'string' ||
    typeof raw.startingLevel !== 'string' ||
    !Array.isArray(raw.constraints) ||
    !Array.isArray(raw.prereqs) ||
    !Array.isArray(raw.branches)
  ) {
    return null;
  }

  const constraintsRaw = raw.constraints;
  if (!constraintsRaw.every((c) => typeof c === 'string')) return null;
  if (constraintsRaw.length > 2) return null;
  if (!raw.prereqs.every((p) => typeof p === 'string')) return null;

  if (raw.branches.length < TREE_BRANCH_MIN || raw.branches.length > TREE_BRANCH_MAX) {
    return null;
  }

  const branchIds = new Set<string>();
  const nodeIds = new Set<string>();
  const branches: LearningTreeBranch[] = [];
  let totalNodes = 0;

  for (const branch of raw.branches) {
    if (!isRecord(branch)) return null;
    const branchId = branch.id;
    const branchTitle = cleanText(branch.title, 60);
    if (!isSlug(branchId) || branchIds.has(branchId) || !branchTitle) return null;
    branchIds.add(branchId);

    if (
      !Array.isArray(branch.nodes) ||
      branch.nodes.length < TREE_NODES_MIN ||
      branch.nodes.length > TREE_NODES_MAX
    ) {
      return null;
    }

    const nodes: LearningTreeNode[] = [];
    for (const node of branch.nodes) {
      if (!isRecord(node)) return null;
      const nodeId = node.id;
      const nodeTitle = cleanText(node.title, 70);
      if (!isSlug(nodeId) || nodeIds.has(nodeId) || !nodeTitle) return null;
      nodeIds.add(nodeId);
      nodes.push({ id: nodeId, title: nodeTitle });
    }
    totalNodes += nodes.length;
    branches.push({ id: branchId, title: branchTitle, nodes });
  }

  if (identity) {
    // Live output must scale to the learner's deadline + daily minutes.
    if (!levelCountWithinPlan(totalNodes, identity)) return null;
  } else if (totalNodes < ROADMAP_TOTAL_MIN || totalNodes > ROADMAP_TOTAL_MAX) {
    return null;
  }

  const normalized = identity ? normalizeTreeInput(identity) : null;
  const goal = cleanText(raw.goal, 140) || normalized?.goal || 'Your learning goal';
  const fallbackName = normalized?.learnerName ?? 'Learner';
  const fallbackLevel = normalized?.level ?? 'New to it';
  const fallbackConstraints = normalized?.constraints ?? [];
  const storedMinutes =
    typeof raw.minutesPerSession === 'number' || typeof raw.minutesPerSession === 'string'
      ? normalizeMinutesPerSession(raw.minutesPerSession)
      : typeof raw.dailyMinutes === 'number' || typeof raw.dailyMinutes === 'string'
        ? normalizeMinutesPerSession(raw.dailyMinutes)
        : 20;

  return {
    goal,
    learnerName: normalized ? fallbackName : cleanText(raw.learnerName, 24) || fallbackName,
    startingLevel: normalized ? fallbackLevel : cleanText(raw.startingLevel, 40) || fallbackLevel,
    constraints: normalized
      ? fallbackConstraints
      : constraintsRaw.map((c) => cleanText(c, 40)).filter(Boolean).slice(0, 2),
    minutesPerSession: normalized ? normalized.minutesPerSession : storedMinutes,
    branches,
    prereqs: raw.prereqs
      .map((p) => cleanText(p, 80))
      .filter(Boolean)
      .slice(0, 5),
  };
}

/**
 * Strictly validate LLM tree JSON against the requested inputs. Identity fields
 * (learner name, starting level, constraints, daily minutes) always come from
 * the learner's inputs, never from model prose. The number of levels must fall
 * inside the roadmap range computed from deadline + daily minutes.
 */
export function validateLearningTree(raw: unknown, input: TreeInput): LearningTree | null {
  return parseTreeShape(raw, input);
}

/** Lenient shape check used when rehydrating previously validated cache/state entries. */
export function sanitizeStoredTree(raw: unknown): LearningTree | null {
  return parseTreeShape(raw);
}

/* ---------- Deterministic fallback roadmaps (3 distinct variants) ---------- */

interface FallbackContext {
  skill: string;
  level: string;
  goal: string;
  deadlineLabel: string;
  minutesPerSession: number;
  depth: CurriculumDepth;
}

interface BranchBlueprint {
  key: string;
  title: (ctx: FallbackContext) => string;
  nodes: Array<(ctx: FallbackContext) => string>;
}

function hasConstraint(input: TreeInput, constraint: string): boolean {
  return input.constraints.some((c) => c.toLowerCase() === constraint.toLowerCase());
}

/** Which of the three deterministic templates fits this learner best. */
export function fallbackVariantIndex(input: TreeInput): number {
  const normalized = normalizeTreeInput(input);
  if (hasConstraint(normalized, 'Exam cram')) return 2;
  if (hasConstraint(normalized, 'Project-first')) return 1;
  if (hasConstraint(normalized, 'Skip basics')) return 0;
  return hashString(treeCacheKey(normalized)) % 3;
}

const BLUEPRINTS: Record<string, BranchBlueprint> = {
  foundations: {
    key: 'core-moves',
    title: (ctx) => {
      if (ctx.level === 'New to it') return `First steps in ${ctx.skill}`;
      if (ctx.level === 'Comfortable') return `Sharpen your ${ctx.skill} instincts`;
      if (ctx.level === 'Advanced') return `Advanced ${ctx.skill} edge cases`;
      return `Core ${ctx.skill} moves`;
    },
    nodes: [
      (c) => `Map what ${c.skill} is for`,
      (c) => `See the ${c.skill} mental model`,
      () => 'Trace a worked example',
      (c) => `Spot the common ${c.skill} bug`,
      () => 'Name the core vocabulary',
      () => 'Explain one idea out loud',
      () => 'Try a guided rep from memory',
      () => 'Quick check: sort what you know',
    ],
  },
  toolkit: {
    key: 'toolkit',
    title: (ctx) => `Build your ${ctx.skill} toolkit`,
    nodes: [
      (c) => `Set up a clean ${c.skill} workspace`,
      (c) => `Learn the daily ${c.skill} moves`,
      () => 'Practise the core pattern',
      (c) => `Read ${c.skill} examples like a pro`,
      (c) => `Keep a one-page ${c.skill} cheat sheet`,
      () => 'Break a problem into steps',
      () => 'Compare two solution paths',
      () => 'Quick check: pick the right tool',
    ],
  },
  projectSpine: {
    key: 'project-spine',
    title: (ctx) => {
      if (ctx.goal === 'Level up at work') return 'Work-ready playbook';
      if (ctx.goal === 'Build a habit') return 'Daily practice loop';
      if (ctx.goal === 'Learn for fun') return 'Playful first wins';
      return 'Project spine: goal to demo';
    },
    nodes: [
      () => 'Define the finish line',
      () => 'Sketch the smallest demo',
      () => 'Build the first working slice',
      () => 'Connect the core pieces',
      () => 'Handle the happy path',
      () => 'Test one real scenario',
      () => 'Polish the rough seam',
      () => 'Show a first result',
    ],
  },
  workshop: {
    key: 'practice-workshop',
    title: (ctx) => `Hands-on ${ctx.skill} workshop`,
    nodes: [
      () => 'Warm up with a 5-minute drill',
      () => 'Repeat the core pattern twice',
      () => 'Solve a fresh exercise',
      () => 'Fix one real mistake',
      () => 'Rebuild it without notes',
      () => 'Time a short sprint',
      () => 'Mix two ideas in one task',
      () => 'Quick check: teach the step',
    ],
  },
  edgeLab: {
    key: 'stretch-lab',
    title: () => 'Edge-case lab',
    nodes: [
      () => 'Find the hidden assumption',
      () => 'Test the boundary case',
      () => 'Debug a broken example',
      () => 'Compare two near-misses',
      () => 'Improve a slow solution',
      () => 'Handle an unexpected input',
      () => 'Explain trade-offs simply',
      () => 'Stretch challenge: combine ideas',
    ],
  },
  realWorld: {
    key: 'real-world-build',
    title: (ctx) => {
      if (ctx.goal === 'Level up at work') return `At-work ${ctx.skill} scenarios`;
      if (ctx.goal === 'Build a habit') return 'Real-life practice reps';
      if (ctx.goal === 'Learn for fun') return 'Make something delightful';
      return 'Real-world build';
    },
    nodes: [
      () => 'Pick a real problem to solve',
      () => 'Plan a tiny deliverable',
      (c) => `Use ${c.skill} end to end`,
      () => 'Ask for feedback on a draft',
      () => 'Review with a checklist',
      () => 'Ship a small improvement',
      () => 'Document what you learned',
      () => 'Share the result',
    ],
  },
  examRound: {
    key: 'exam-round',
    title: (ctx) => (ctx.depth === 'deep' ? 'Exam-style review round' : 'Mock round & review'),
    nodes: [
      () => 'Build a one-page cheat sheet',
      () => 'List the three must-know patterns',
      () => 'Spot the classic traps',
      () => 'Warm-up: five quick reps',
      () => 'Mixed set under time',
      () => 'Review every miss',
      () => 'Full timed run-through',
      () => 'Confidence check',
    ],
  },
  mastery: {
    key: 'teach-back',
    title: () => 'Teach it back & keep going',
    nodes: [
      () => 'Explain the big picture in 3 lines',
      () => 'Teach one idea to a friend',
      (c) => `Connect ${c.skill} to your goal`,
      () => 'Pick your next stretch rep',
      () => 'Write a short retro',
      () => 'Plan a weekly review',
      () => 'Try a stretch challenge',
      (c) => `Capstone: ${c.goal} with ${c.skill}`,
    ],
  },
};

const VARIANT_ORDER: string[][] = [
  ['foundations', 'toolkit', 'projectSpine', 'workshop', 'edgeLab', 'realWorld', 'examRound', 'mastery'],
  ['projectSpine', 'toolkit', 'foundations', 'workshop', 'realWorld', 'edgeLab', 'mastery', 'examRound'],
  ['examRound', 'toolkit', 'foundations', 'workshop', 'edgeLab', 'realWorld', 'mastery', 'projectSpine'],
];

function lessonTitle(
  base: string,
  depth: CurriculumDepth,
  index: number,
  count: number,
): string {
  let title = base;
  if (depth === 'deep') {
    if (index === 0 && !/^(deep dive|capstone)/i.test(base)) {
      title = `Deep dive: ${base}`;
    } else if ((index === 1 || index === count - 2) && !/^(practice task|capstone)/i.test(base)) {
      title = `Practice task: ${base}`;
    }
  } else if (depth === 'concise' && index === count - 1 && !/^quick check/i.test(base)) {
    title = `Quick check: ${base}`;
  }
  return title.replace(/\s+/g, ' ').trim().slice(0, 70);
}

function buildFallbackTree(input: TreeInput, variant: number): LearningTree {
  const normalized = normalizeTreeInput(input);
  const plan = roadmapPlan(normalized);
  const skill = titleCase(normalized.skill);
  const deadlineLabel = normalized.deadline.replace(/\s*\(target date [^)]*\)\s*$/i, '').trim();
  const ctx: FallbackContext = {
    skill,
    level: normalized.level,
    goal: normalized.goal,
    deadlineLabel,
    minutesPerSession: normalized.minutesPerSession,
    depth: plan.depth,
  };

  const order = VARIANT_ORDER[variant % VARIANT_ORDER.length]!;
  // Repeat the blueprint cycle when the 1:1 quest floor needs more than 8 branches.
  const keys = Array.from({ length: plan.branchCount }, (_, index) => order[index % order.length]!);
  // Make sure all three variants keep unique branch ids even when a key is reused.
  const counts = distributeLevels(plan.targetLevels, keys.length);
  const usedBranchIds = new Set<string>();
  const usedNodeIds = new Set<string>();
  const prereqs: string[] = [];

  const makeBranch = (blueprint: BranchBlueprint, nodeCount: number, overrideTitle?: string): LearningTreeBranch => {
    let branchId = slugify(blueprint.key);
    let suffix = 2;
    while (usedBranchIds.has(branchId)) {
      branchId = `${slugify(blueprint.key).slice(0, 40)}-${suffix}`;
      suffix += 1;
    }
    usedBranchIds.add(branchId);

    const baseTitle = overrideTitle ?? blueprint.title(ctx);
    const branchTitle = baseTitle.replace(/\s+/g, ' ').trim().slice(0, 60);
    const nodes: LearningTreeNode[] = Array.from({ length: nodeCount }, (_, nodeIndex) => {
      const template = blueprint.nodes[nodeIndex % blueprint.nodes.length]!;
      const title = lessonTitle(template(ctx), plan.depth, nodeIndex, nodeCount);
      const baseId = `${branchId}-${slugify(title)}`.slice(0, 48).replace(/-+$/g, '');
      let nodeId = baseId;
      let nodeSuffix = nodeIndex + 1;
      while (usedNodeIds.has(nodeId) || !isSlug(nodeId)) {
        nodeId = `${baseId.slice(0, 44)}-${nodeSuffix}`;
        nodeSuffix += 1;
      }
      usedNodeIds.add(nodeId);
      return { id: nodeId, title };
    });
    return { id: branchId, title: branchTitle, nodes };
  };

  let branches: LearningTreeBranch[] = keys.map((key, index) => {
    const blueprint = BLUEPRINTS[key]!;
    const cycle = Math.floor(index / order.length);
    const cycleTitle = cycle > 0 ? `${blueprint.title(ctx)} · Stage ${cycle + 1}` : undefined;
    return makeBranch(blueprint, counts[index] ?? 2, cycleTitle);
  });

  // ---------- Constraint tailoring (preserves level counts) ----------
  const replaceBranch = (index: number, key: string, title: string) => {
    const current = branches[index];
    if (!current) return;
    const replacement = makeBranch(BLUEPRINTS[key]!, current.nodes.length, title);
    branches = branches.map((branch, i) => (i === index ? replacement : branch));
  };

  if (hasConstraint(normalized, 'Skip basics')) {
    const target = variant === 1 ? 1 : variant === 2 ? 2 : 0;
    replaceBranch(target, 'foundations', variant === 1 ? 'Fast-forward the build' : 'Fast-forward core');
    prereqs.push('Basics skipped by request — we start at the interesting part');
  }

  if (hasConstraint(normalized, 'Project-first')) {
    const target = variant === 1 ? 0 : variant === 2 ? 7 : 2;
    const existing = branches[target];
    const title =
      variant === 1
        ? 'Project-first spine'
        : variant === 2
          ? 'Project-first build'
          : `Project-first ${normalized.skill} build`;
    if (existing) {
      const replacement = makeBranch(BLUEPRINTS.projectSpine!, existing.nodes.length, title);
      branches = branches.map((branch, i) => (i === target ? replacement : branch));
    }
    prereqs.push('One small deliverable you can finish this week');
  }

  if (hasConstraint(normalized, 'Exam cram')) {
    const target = variant === 2 ? 0 : variant === 1 ? 7 : 6;
    replaceBranch(target, 'examRound', variant === 2 ? 'Exam cram map' : 'Exam-style review round');
    prereqs.push('Exam date on the calendar');
  }

  if (variant === 2 && !hasConstraint(normalized, 'Exam cram')) {
    // The exam-style variant always leads with a high-yield map.
    replaceBranch(0, 'examRound', 'Exam cram map');
  }

  // Periodic mini-capstone checkpoints every 5th level (never flat trivia lists).
  let checkpointNumber = 0;
  branches = branches.map((branch) => ({
    ...branch,
    nodes: branch.nodes.map((node) => {
      checkpointNumber += 1;
      if (!isMiniCapstoneLevel(checkpointNumber) || /capstone/i.test(node.title)) return node;
      return { ...node, title: `Mini-capstone: ${node.title}`.slice(0, 70) };
    }),
  }));

  const depthPrereq =
    plan.depth === 'concise'
      ? `A ${normalized.minutesPerSession}-minute session block for concise lessons + quick checks`
      : plan.depth === 'deep'
        ? `A ${normalized.minutesPerSession}-minute session block for deep dives + practice tasks`
        : `A ${normalized.minutesPerSession}-minute session block for steady lessons + checks`;
  const allPrereqs = [
    depthPrereq,
    ...prereqs,
    `${normalized.activeDaysPerWeek} active day${normalized.activeDaysPerWeek === 1 ? '' : 's'} per week${normalized.scope === 'core' ? ' · core essentials scope' : ''}`,
  ].slice(0, 5);

  const goalText = `${normalized.goal} in ${skill} · ${deadlineLabel} · ${normalized.minutesPerSession} min/session`;
  return {
    goal: goalText.slice(0, 140),
    learnerName: normalized.learnerName,
    startingLevel: normalized.level,
    constraints: normalized.constraints,
    minutesPerSession: normalized.minutesPerSession,
    branches,
    prereqs: allPrereqs.map((p) => p.slice(0, 80)),
  };
}

/** All three deterministic fallback roadmaps for an input, in stable order. */
export function buildFallbackTrees(input: TreeInput): LearningTree[] {
  const normalized = normalizeTreeInput(input);
  return [0, 1, 2].map((variant) => buildFallbackTree(normalized, variant));
}

/** The deterministic fallback roadmap selected for this input. */
export function fallbackTreeFor(input: TreeInput): LearningTree {
  const normalized = normalizeTreeInput(input);
  const trees = buildFallbackTrees(normalized);
  return trees[fallbackVariantIndex(normalized)] ?? trees[0];
}

/* ---------- localStorage cache (keyed by full learner profile) ---------- */

interface TreeCacheEntry {
  tree: LearningTree;
  savedAt: string;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readTreeCache(): Record<string, TreeCacheEntry> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(TREE_CACHE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const result: Record<string, TreeCacheEntry> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!isRecord(value)) continue;
      const tree = sanitizeStoredTree(value.tree);
      if (!tree) continue;
      result[key] = { tree, savedAt: typeof value.savedAt === 'string' ? value.savedAt : '' };
    }
    return result;
  } catch {
    return {};
  }
}

export function readCachedTree(input: TreeInput): { tree: LearningTree; savedAt: string; key: string } | null {
  const key = treeCacheKey(input);
  const entry = readTreeCache()[key];
  if (!entry) return null;
  // Identity is always taken from the current inputs so a renamed learner,
  // changed minutes or re-ordered constraints still personalize the cached
  // structure correctly.
  const normalized = normalizeTreeInput(input);
  return {
    key,
    savedAt: entry.savedAt,
    tree: {
      ...entry.tree,
      learnerName: normalized.learnerName,
      startingLevel: normalized.level,
      constraints: normalized.constraints,
      minutesPerSession: normalized.minutesPerSession,
    },
  };
}

export function writeCachedTree(input: TreeInput, tree: LearningTree): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const cache = readTreeCache();
    const key = treeCacheKey(input);
    cache[key] = { tree, savedAt: new Date().toISOString() };
    const keys = Object.keys(cache);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (cache[a]?.savedAt ?? '').localeCompare(cache[b]?.savedAt ?? ''))
        .slice(0, keys.length - MAX_CACHE_ENTRIES)
        .forEach((staleKey) => {
          delete cache[staleKey];
        });
    }
    storage.setItem(TREE_CACHE_KEY, JSON.stringify(cache));
    return true;
  } catch {
    return false;
  }
}

export function clearTreeCache(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(TREE_CACHE_KEY);
  } catch {
    // Storage can be disabled or full; clearing the cache is best-effort.
  }
}

/** Flatten every level node in tree order. */
export function listTreeNodes(tree: LearningTree): Array<{ node: LearningTreeNode; branch: LearningTreeBranch }> {
  const items: Array<{ node: LearningTreeNode; branch: LearningTreeBranch }> = [];
  for (const branch of tree.branches) {
    for (const node of branch.nodes) items.push({ node, branch });
  }
  return items;
}

/** Total level count, used for progress display and tests. */
export function countTreeNodes(tree: LearningTree): number {
  return tree.branches.reduce((sum, branch) => sum + branch.nodes.length, 0);
}
