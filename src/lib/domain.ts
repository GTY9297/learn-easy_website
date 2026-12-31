/* Drift.Path — skill domain detection, execution modes and weekly split vocab. */

import type { Profile, SkillDomain, TimeOfDay, TrackMode } from '../types';

const DOMAIN_RULES: Array<{ domain: SkillDomain; pattern: RegExp }> = [
  {
    domain: 'chess',
    pattern: /\b(chess|tactics|openings?|endgames?|middlegame|checkmate|blitz|rapid)\b/i,
  },
  {
    domain: 'gym',
    pattern: /\b(gym|strength|strength training|workout|workouts|weight ?lifting|lifting|powerlifting|calisthenics|fitness|squat|bench press|deadlift|hypertrophy|bodybuilding)\b/i,
  },
  {
    domain: 'guitar',
    pattern: /\b(guitar|piano|bass|bass guitar|violin|ukulele|drums?|instrument|keyboards?|saxophone|flute|cello|mandolin|banjo)\b/i,
  },
];

/** Infer the execution mode from the learner's free-text skill. */
export function detectSkillDomain(skill: string): SkillDomain {
  const text = (skill || '').trim();
  if (!text) return 'cognitive';
  for (const rule of DOMAIN_RULES) {
    if (rule.pattern.test(text)) return rule.domain;
  }
  return 'cognitive';
}

/**
 * Track badge. Gym/strength is scheduled, guided practice whose lifts happen
 * off-screen (the app never claims camera or form tracking); everything else
 * runs as interactive mastery inside the Session Player.
 */
export function trackModeForDomain(domain: SkillDomain): TrackMode {
  return domain === 'gym' ? 'guided' : 'interactive';
}

export function trackModeForSkill(skill: string): TrackMode {
  return trackModeForDomain(detectSkillDomain(skill));
}

export function isBetaDomain(domain: SkillDomain): boolean {
  return domain === 'chess';
}

export const TIME_OF_DAY_OPTIONS: ReadonlyArray<{
  id: TimeOfDay;
  label: string;
  clock: string;
  anchor: string;
  blurb: string;
}> = [
  {
    id: 'morning',
    label: 'Morning',
    clock: '07:30',
    anchor: 'I finish my morning coffee',
    blurb: 'Before the day gets noisy',
  },
  {
    id: 'afternoon',
    label: 'Afternoon',
    clock: '13:00',
    anchor: 'I finish lunch',
    blurb: 'A mid-day reset',
  },
  {
    id: 'evening',
    label: 'Evening',
    clock: '19:00',
    anchor: 'I finish dinner',
    blurb: 'Wind-down focus block',
  },
  {
    id: 'anytime',
    label: 'Anytime',
    clock: '18:00',
    anchor: 'I sit down at my desk',
    blurb: 'Flexible — calendar defaults to 6 pm',
  },
];

export function timeOfDayOption(timeOfDay: TimeOfDay) {
  return TIME_OF_DAY_OPTIONS.find((option) => option.id === timeOfDay) ?? TIME_OF_DAY_OPTIONS[2]!;
}

export function startTimeForTimeOfDay(timeOfDay: TimeOfDay): string {
  return timeOfDayOption(timeOfDay).clock;
}

/** "After I finish dinner, I will practise Python for 20 minutes on Mon, Wed, Fri." */
export function implementationIntention(
  profile: Pick<Profile, 'skill' | 'timeOfDay' | 'minutesPerSession' | 'activeDays'>,
  dayLabels: readonly string[],
): string {
  const days = profile.activeDays
    .map((day) => dayLabels[day])
    .filter(Boolean)
    .join(', ');
  const anchor = timeOfDayOption(profile.timeOfDay).anchor;
  return `After ${anchor}, I will practise ${profile.skill} for ${profile.minutesPerSession} minutes${days ? ` on ${days}` : ''}.`;
}

/** Weekly split labels offered per domain, in the order they appear in the builder. */
export const SPLIT_LABELS: Record<SkillDomain, readonly string[]> = {
  cognitive: ['Learn', 'Practice', 'Recall', 'Build', 'Review'],
  chess: ['Tactics', 'Openings', 'Endgames', 'Strategy', 'Review'],
  gym: ['Push', 'Pull', 'Squat', 'Hinge', 'Core'],
  guitar: ['Technique', 'Repertoire', 'Theory', 'Ear training', 'Improvisation'],
};

/** Deterministically spread split labels across the learner's active weekdays. */
export function defaultWeeklySplit(domain: SkillDomain, activeDays: number[]): Record<number, string> {
  const labels = SPLIT_LABELS[domain];
  const split: Record<number, string> = {};
  activeDays.forEach((day, index) => {
    split[day] = labels[index % labels.length]!;
  });
  return split;
}

/* ---------- Gym split balance (push / pull / squat / hinge) ---------- */

export type GymPattern = 'push' | 'pull' | 'squat' | 'hinge' | 'core';

export function gymPatternForLabel(label: string): GymPattern | null {
  const lower = label.toLowerCase();
  if (lower.includes('push')) return 'push';
  if (lower.includes('pull')) return 'pull';
  if (lower.includes('squat') || lower.includes('legs')) return 'squat';
  if (lower.includes('hinge') || lower.includes('deadlift')) return 'hinge';
  if (lower.includes('core')) return 'core';
  return null;
}

/* ---------- Gym split generator templates ---------- */

export type GymSplitTemplateId = 'full-body' | 'upper-lower' | 'ppl';

export interface GymSplitTemplate {
  id: GymSplitTemplateId;
  label: string;
  blurb: string;
  /** Pattern labels assigned to active days in order, repeating as needed. */
  cycle: readonly string[];
}

export const GYM_SPLIT_TEMPLATES: readonly GymSplitTemplate[] = [
  {
    id: 'full-body',
    label: 'Full-Body',
    blurb: 'Squat · Push · Hinge · Pull · Core',
    cycle: ['Squat', 'Push', 'Hinge', 'Pull', 'Core'],
  },
  {
    id: 'upper-lower',
    label: 'Upper / Lower',
    blurb: 'Push + Pull alternate with Squat + Hinge',
    cycle: ['Push', 'Squat', 'Pull', 'Hinge', 'Core'],
  },
  {
    id: 'ppl',
    label: 'Push / Pull / Legs',
    blurb: 'Push · Pull · Squat/Hinge rotation',
    cycle: ['Push', 'Pull', 'Squat', 'Hinge'],
  },
];

/** Fill the selected Mon–Sun days from a gym split template. */
export function gymSplitForTemplate(id: GymSplitTemplateId, activeDays: number[]): Record<number, string> {
  const template = GYM_SPLIT_TEMPLATES.find((item) => item.id === id) ?? GYM_SPLIT_TEMPLATES[0]!;
  const days = [...new Set(activeDays)]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((a, b) => a - b);
  const split: Record<number, string> = {};
  days.forEach((day, index) => {
    split[day] = template.cycle[index % template.cycle.length]!;
  });
  return split;
}

export interface GymBalanceReport {
  counts: Record<GymPattern, number>;
  totalPatternDays: number;
  status: 'balanced' | 'needs-balance';
  warnings: string[];
}

/**
 * Balance check for a gym week: push and pull should be within one day of each
 * other, and hinge/squat days should appear once the week has 3+ sessions.
 */
export function gymBalanceReport(
  weeklySplit: Record<number, string>,
  activeDays: number[],
): GymBalanceReport {
  const counts: Record<GymPattern, number> = { push: 0, pull: 0, squat: 0, hinge: 0, core: 0 };
  for (const day of activeDays) {
    const pattern = gymPatternForLabel(weeklySplit[day] ?? '');
    if (pattern) counts[pattern] += 1;
  }
  const totalPatternDays = counts.push + counts.pull + counts.squat + counts.hinge + counts.core;
  const warnings: string[] = [];
  if (counts.push - counts.pull > 1) {
    warnings.push('Push volume outweighs pull — add a Pull day to protect your shoulders.');
  }
  if (counts.pull - counts.push > 1) {
    warnings.push('Pull volume outweighs push — add a Push day for balanced pressing.');
  }
  if (activeDays.length >= 4 && counts.hinge === 0) {
    warnings.push('No Hinge day yet — add one for posterior-chain strength.');
  }
  if (activeDays.length >= 4 && counts.squat === 0) {
    warnings.push('No Squat day yet — add one for knee and hip strength.');
  }
  if (activeDays.length === 3 && counts.hinge + counts.squat === 0) {
    warnings.push('No Squat or Hinge day yet — add one leg pattern for lower-body strength.');
  }
  return {
    counts,
    totalPatternDays,
    status: warnings.length === 0 ? 'balanced' : 'needs-balance',
    warnings,
  };
}
