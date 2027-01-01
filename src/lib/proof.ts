/* Drift.Path — Proof-of-Work artifact card (copyable / exportable JSON + text). */

import type { AppState } from '../types';
import { addDaysISO, formatShortDate } from './date';
import { openErrorCount } from './mastery';

/** Starting working load (kg) and tempo (BPM) for new learners. */
export const GYM_BASELINE_LOAD = 20;
export const GUITAR_BASELINE_BPM = 60;

export interface ProofConcept {
  nodeId: string;
  title: string;
  before: number;
  after: number;
  mastered: boolean;
  date: string;
}

export interface ProofCard {
  title: string;
  learnerName: string;
  skill: string;
  periodStart: string;
  periodEnd: string;
  concepts: ProofConcept[];
  minutes: number;
  sessions: number;
  gymLoad: { start: number; current: number; target: number; delta: number };
  guitarBpm: { start: number; current: number; target: number; delta: number };
  mistakesFixed: string[];
  openRustyChecks: number;
  text: string;
}

/**
 * Summarize the last `days` (default 7) into a shareable proof-of-work card:
 * concepts studied with before/after mastery, minutes, BPM/load deltas, and
 * the mistakes that were fixed.
 */
export function buildProofCard(state: AppState, today: string, days = 7): ProofCard {
  const periodStart = addDaysISO(today, -(days - 1));
  const logs = state.sessionLogs.filter((entry) => entry.date >= periodStart && entry.date <= today);

  const seen = new Set<string>();
  const concepts: ProofConcept[] = [];
  for (const log of [...logs].reverse()) {
    if (seen.has(log.nodeId)) continue;
    seen.add(log.nodeId);
    concepts.push({
      nodeId: log.nodeId,
      title: log.nodeTitle,
      before: log.masteryBefore,
      after: log.masteryAfter,
      mastered: log.mastered,
      date: log.date,
    });
    if (concepts.length >= 6) break;
  }

  const minutes = logs.reduce((sum, log) => sum + log.minutes, 0);
  const mistakes = new Set<string>();
  for (const log of logs) {
    for (const mistake of log.mistakesFixed) mistakes.add(mistake);
  }
  const mistakesFixed = [...mistakes].slice(0, 6);

  const gym = state.domains.gym;
  const guitar = state.domains.guitar;

  const card: Omit<ProofCard, 'text'> = {
    title: `Proof of Work — ${state.profile.skill}`,
    learnerName: state.learnerName,
    skill: state.profile.skill,
    periodStart,
    periodEnd: today,
    concepts,
    minutes,
    sessions: logs.length,
    gymLoad: {
      start: GYM_BASELINE_LOAD,
      current: gym.loadStart,
      target: gym.loadTarget,
      delta: gym.loadStart - GYM_BASELINE_LOAD,
    },
    guitarBpm: {
      start: GUITAR_BASELINE_BPM,
      current: guitar.bpmStart,
      target: guitar.bpmTarget,
      delta: guitar.bpmStart - GUITAR_BASELINE_BPM,
    },
    mistakesFixed,
    openRustyChecks: openErrorCount(state.errorLog),
  };

  const lines: string[] = [];
  lines.push(`${card.title}`);
  lines.push(`${card.learnerName} · ${formatShortDate(periodStart)} – ${formatShortDate(today)}`);
  lines.push(`Sessions: ${card.sessions} · Focused minutes: ${card.minutes}`);
  if (concepts.length > 0) {
    lines.push('');
    lines.push('Concepts mastered / practised:');
    for (const concept of concepts) {
      lines.push(`- ${concept.title}: ${concept.before}% → ${concept.after}%${concept.mastered ? ' (mastered)' : ''}`);
    }
  }
  if (state.profile.skill && logs.length > 0) {
    lines.push('');
    lines.push(`Gym load: ${card.gymLoad.current} kg current · target ${card.gymLoad.target} kg · deloads ${gym.deloads}`);
    lines.push(`Instrument tempo: ${card.guitarBpm.current} BPM current · target ${card.guitarBpm.target} BPM · clean passes ${guitar.cleanPasses}`);
  }
  if (mistakesFixed.length > 0) {
    lines.push('');
    lines.push('Mistakes fixed this period:');
    for (const mistake of mistakesFixed) lines.push(`- ${mistake}`);
  }
  lines.push('');
  lines.push(`Open Rusty Checks waiting: ${card.openRustyChecks}`);

  return { ...card, text: lines.join('\n') };
}

/** Structural export object for download. */
export function proofCardExport(card: ProofCard): Record<string, unknown> {
  return {
    app: 'Learn Easy',
    artifact: 'proof-of-work',
    exportedAt: new Date().toISOString(),
    title: card.title,
    learnerName: card.learnerName,
    skill: card.skill,
    periodStart: card.periodStart,
    periodEnd: card.periodEnd,
    sessions: card.sessions,
    focusedMinutes: card.minutes,
    concepts: card.concepts,
    gymLoad: card.gymLoad,
    guitarBpm: card.guitarBpm,
    mistakesFixed: card.mistakesFixed,
    openRustyChecks: card.openRustyChecks,
  };
}
