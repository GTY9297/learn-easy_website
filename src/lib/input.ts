/* Drift.Path — single source of truth for turning saved profile data into
 * generator input, so trees, quizzes, lessons and tutor calls share the exact
 * same cache-key inputs. */

import type { Profile, TreeInput } from '../types';
import { normalizeActiveDaysPerWeek, normalizeMinutesPerSession, normalizeScope } from './curriculum';
import { deadlineInput } from './deadline';

export const MAX_CONSTRAINTS = 2;

export function cleanConstraints(constraints: string[]): string[] {
  const result: string[] = [];
  for (const raw of constraints) {
    const value = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (value && !result.some((c) => c.toLowerCase() === value.toLowerCase())) result.push(value);
    if (result.length === MAX_CONSTRAINTS) break;
  }
  return result;
}

export function treeInputFrom(profile: Profile, learnerName: string, constraints: string[]): TreeInput {
  return {
    skill: profile.skill,
    level: profile.level,
    goal: profile.goal,
    deadline: deadlineInput(profile.deadline),
    constraints: cleanConstraints(constraints),
    learnerName: learnerName.trim() || 'Learner',
    minutesPerSession: normalizeMinutesPerSession(profile.minutesPerSession),
    activeDaysPerWeek: normalizeActiveDaysPerWeek(profile.activeDaysPerWeek),
    scope: normalizeScope(profile.scope),
  };
}
