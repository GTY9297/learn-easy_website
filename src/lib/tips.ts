/* Drift.Path — deterministic loading stages + topic tips (no mascot). */

function clean(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export interface TipContext {
  skill: string;
  goal?: string;
  level?: string;
  deadline?: string;
  constraints?: string[];
  topic?: string;
}

export function treeLoadingStages(skill: string, deadline?: string): string[] {
  const subject = clean(skill) || 'your skill';
  return [
    `Reading your ${subject} goal${deadline ? ` and ${deadline}` : ''}`,
    `Scaling the roadmap for ${subject} to your deadline and active days`,
    'Grouping levels into illustrated biomes',
    'Calibrating checks to your dynamic session budget',
    'Lighting the last trail marker',
  ];
}

export function questionLoadingStages(topic: string, count?: number): string[] {
  const subject = clean(topic) || 'this topic';
  return [
    `Reading “${subject}”`,
    `Picking the ${count ? `${count} ` : ''}ideas worth checking`,
    'Writing one sharp question at a time',
    'Checking the answer key and hints',
  ];
}

export function lessonLoadingStages(topic: string): string[] {
  const subject = clean(topic) || 'this lesson';
  return [`Opening “${subject}”`, 'Writing the teach card', 'Building a worked example', 'Preparing your recall checks'];
}

/** Topic-specific tips shown while loading. */
export function proTips(context: TipContext): string[] {
  const skill = clean(context.skill) || 'this skill';
  const topic = clean(context.topic ?? '') || skill;
  const goal = clean(context.goal ?? '') || `your ${skill} goal`;
  const deadline = clean(context.deadline ?? '') || 'your deadline';
  const level = clean(context.level ?? '') || 'your level';
  const constraint = context.constraints?.[0];

  const tips = [
    `Close your notes and explain “${topic}” in three plain sentences — if you stall, that is the gap to study next.`,
    `After each ${topic} check, write the idea once from memory before looking back.`,
    `Your deadline is ${deadline}. One short recall session on ${topic} beats a long passive review.`,
    `At ${level}, spend most of your time on the hardest 20% of ${topic}.`,
    `Tie every ${topic} session back to your goal (${goal}) and ask how you would use it for real.`,
  ];
  if (constraint) {
    tips.push(`Constraint “${constraint}” is active: skip anything in ${topic} that does not move you closer to ${goal}.`);
  }
  return tips;
}
