/* Drift.Path — strict sequential progression guard (pure).
 *
 * Only two kinds of lesson nodes may ever be launched:
 *   - the single active frontier node (the first unmastered level), as a lesson
 *   - a completed / mastered node, as a spaced review
 * Everything ahead of the frontier is locked: handlers refuse to open the
 * Session Player and the Learn map renders locked nodes without a button.
 */

import type { ActiveSession, AppState, NodeState } from '../types';
import { buildLevelStateMap, roadmapLevels, type RoadmapLevel } from './curriculum';

export type LaunchCheck =
  | { allowed: true; mode: 'lesson' | 'review'; nodeId: string }
  | { allowed: false; reason: string; nodeId: string };

function levelsFor(state: AppState): RoadmapLevel[] {
  return state.tree ? roadmapLevels(state.tree) : [];
}

export function levelStateMapFor(state: AppState): Record<string, NodeState> {
  return buildLevelStateMap(levelsFor(state), state.progress.masteredSubdivisionIds);
}

/** The single frontier lesson: the first unmastered level, or null when all are mastered. */
export function frontierLevelFor(state: AppState): RoadmapLevel | null {
  const levels = levelsFor(state);
  const map = buildLevelStateMap(levels, state.progress.masteredSubdivisionIds);
  return levels.find((level) => map[level.node.id] === 'current') ?? null;
}

export function frontierNodeIdFor(state: AppState): string | null {
  return frontierLevelFor(state)?.node.id ?? null;
}

/** Decide whether a node can be launched, and in which mode. */
export function launchCheckForNode(state: AppState, nodeId: string): LaunchCheck {
  const levels = levelsFor(state);
  const map = buildLevelStateMap(levels, state.progress.masteredSubdivisionIds);
  const level = levels.find((entry) => entry.node.id === nodeId);
  if (!level) {
    return { allowed: false, nodeId, reason: 'That lesson is not part of your current roadmap.' };
  }
  const nodeState = map[nodeId] ?? 'upcoming';
  if (nodeState === 'current') return { allowed: true, mode: 'lesson', nodeId };
  if (nodeState === 'completed') return { allowed: true, mode: 'review', nodeId };
  const frontier = levels.find((entry) => map[entry.node.id] === 'current');
  const target = frontier
    ? `Finish Level ${frontier.number} (${frontier.node.title}) first.`
    : 'This lesson is locked.';
  return {
    allowed: false,
    nodeId,
    reason: `Level ${level.number} is locked. ${target} Then this quest unlocks in order.`,
  };
}

export function canLaunchNode(state: AppState, nodeId: string): boolean {
  return launchCheckForNode(state, nodeId).allowed;
}

/**
 * Re-check a pending session before it is loaded or committed.
 * Frontier lessons open as 'lesson', mastered nodes as 'review'; rusty checks
 * are spaced reviews and always allowed.
 */
export function activeSessionAllowed(state: AppState, session: ActiveSession): boolean {
  if (session.mode === 'rusty') return true;
  const check = launchCheckForNode(state, session.nodeId);
  if (!check.allowed) return false;
  if (session.mode === 'lesson') return check.mode === 'lesson';
  return check.mode === 'review';
}

/** Sessions are capped at this many in the daily quest list (kept for callers). */
export function isNodeStateLocked(nodeState: NodeState | undefined): boolean {
  return nodeState !== 'current' && nodeState !== 'completed';
}
