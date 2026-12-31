/* Drift.Path — deterministic Demo Fallback content (pure, browser + server).
 *
 * Only ever used when the learner explicitly chooses "Demo Fallback" after a
 * live AI failure (or when the request carries `fallback: true`). Never
 * substituted silently for a failed live request.
 */

import type {
  LessonContent,
  LessonInput,
  LessonLink,
  QuizQuestion,
  SkillDomain,
  TopicQuizInput,
  TreeInput,
  TutorAnswer,
  TutorInput,
} from '../types';
import { roadmapPlan } from './curriculum';
import { isAllowedLinkUrl, sanitizeLinks } from './schema';

/* Small stable string hash (FNV-1a). Kept local so this module has no cycles. */
function hash(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function arrangeOptions(correct: string, incorrect: string[], correctIndex: number): string[] {
  const options: string[] = [];
  let wrongCursor = 0;
  for (let index = 0; index < 4; index += 1) {
    if (index === correctIndex) options.push(correct);
    else {
      options.push(incorrect[wrongCursor % incorrect.length]!);
      wrongCursor += 1;
    }
  }
  return options;
}

interface DraftQuestion {
  prompt: string;
  correct: string;
  incorrect: [string, string, string];
  explanation: string;
  hint: string;
}

function draftQuestions(input: TopicQuizInput): DraftQuestion[] {
  const topic = input.nodeTitle;
  const skill = input.skill;
  const sessionMinutes = roadmapPlan(input).minutesPerSession;
  return [
    {
      prompt: `You are learning "${topic}" in ${skill} for your goal, "${input.goal}" (${input.deadline}). Which action is the strongest first proof that you understand it?`,
      correct: 'Close the notes and explain or apply it from memory, then check against an example.',
      incorrect: [
        'Reread the heading until it feels familiar.',
        'Copy a worked solution line by line without checking why.',
        'Skip ahead and hope it comes up again later.',
      ],
      explanation:
        'Active recall plus a check gives real evidence of understanding; rereading and copying only build familiarity.',
      hint: `Ask yourself which option forces you to produce "${topic}" without looking.`,
    },
    {
      prompt: `Your deadline is ${input.deadline}. What is the best way to keep "${topic}" on pace this week?`,
      correct: 'Book one short active-recall session and log the first mistake you fix.',
      incorrect: [
        'Wait for a long free block before starting.',
        'Highlight the longest section of the notes.',
        'Study it once and never revisit it.',
      ],
      explanation:
        'Short, scheduled recall reps fit a deadline better than waiting for ideal conditions, and logging mistakes targets the gaps.',
      hint: `Think about which option fits a ${sessionMinutes}-minute scheduled session.`,
    },
    {
      prompt: `Your first answer on "${topic}" is wrong. What should you do next?`,
      correct: 'Compare your reasoning with the explanation, then retry a fresh version without looking.',
      incorrect: [
        'Mark the topic complete anyway and move on.',
        'Memorize the explanation word for word without testing it.',
        'Switch topics and avoid it from now on.',
      ],
      explanation:
        'Mastery comes from correcting the reasoning and retrieving it again, not from merely recognizing the explanation.',
      hint: 'A wrong answer is a clue — which option turns it into a second attempt?',
    },
    {
      prompt: `Which response best shows mastery of "${topic}" at your level (${input.level})?`,
      correct: 'Solve a new case from memory and explain why each step works.',
      incorrect: [
        'Recognize the phrase when you see it in a list.',
        'Repeat the definition exactly as written in the notes.',
        'Follow a worked example while looking at every step.',
      ],
      explanation:
        'Transfer to a new case plus an explanation shows the idea is retrievable and usable, not just familiar.',
      hint: 'Look for the option that would still work with the notes closed.',
    },
    {
      prompt: `You have ${sessionMinutes} focused minutes per session for ${skill}. How should you split a session on "${topic}"?`,
      correct: `Spend most of the ${sessionMinutes} minutes doing one hands-on rep, then a short check of what stuck.`,
      incorrect: [
        'Watch three long videos and skip the practice.',
        'Read everything once and call the session done.',
        'Only copy definitions until the timer runs out.',
      ],
      explanation:
        'A short active rep plus a quick self-check uses a small time budget better than passive input.',
      hint: 'Protect the time budget: which option includes both a rep and a check?',
    },
    {
      prompt: `Which habit will keep "${topic}" from going rusty two weeks from now?`,
      correct: 'Re-test it from memory after a short gap, then space the next review further out.',
      incorrect: [
        'Review it once more tonight and then stop.',
        'Leave it until the night before the deadline.',
        'Only re-read it when it happens to appear in the feed.',
      ],
      explanation:
        'Spaced retrieval after a delay is what moves an idea into durable memory; cramming once fades quickly.',
      hint: 'Think about spacing and retrieval, not more rereading.',
    },
    {
      prompt: `You have ${sessionMinutes} focused minutes for ${skill}. What is the best warm-up before the main drill on "${topic}"?`,
      correct: 'Two quick recall checks on earlier lessons, then go straight into the new practice.',
      incorrect: [
        'Scroll through notes until the timer starts.',
        'Skip warm-up and start with the hardest task cold.',
        'Watch a full lecture before touching the exercise.',
      ],
      explanation:
        'A short retrieval warm-up activates what you already know and exposes rusty items early; passive scrolling wastes the budget.',
      hint: `Think about the cheapest way to wake up earlier "${topic}" lessons.`,
    },
    {
      prompt: `A check on "${topic}" feels shaky even after reading the explanation. What is the best next step?`,
      correct: 'Do one small example from scratch and name the exact step where you stall.',
      incorrect: [
        'Read the explanation again more slowly.',
        'Move to the next topic and hope it clicks later.',
        'Memorize the answer choices for later.',
      ],
      explanation:
        'Producing a step from scratch locates the exact gap; rereading only builds a feeling of familiarity.',
      hint: 'Which option turns the shaky feeling into a concrete, fixable step?',
    },
    {
      prompt: `Your first two attempts on a "${topic}" problem fail. What keeps the session productive?`,
      correct: 'Compare each attempt with the worked example and log the single step that differed.',
      incorrect: [
        'Repeat the same attempt faster until it works.',
        'Erase all work and start over with no plan.',
        'Decide the topic is impossible and stop.',
      ],
      explanation:
        'Comparing against a known-good example isolates the diverging step, which is exactly what a retry or Rusty Check should target.',
      hint: 'Focus on finding the one step that went different, not on repeating.',
    },
    {
      prompt: `You finish the main checks and still have practice minutes left on "${topic}". What is the best use of them?`,
      correct: 'Write a one-line proof-of-work note and try one fresh application from memory.',
      incorrect: [
        'Re-read every heading from the start.',
        'Stop immediately and skip the summary.',
        'Copy the worked example again word for word.',
      ],
      explanation:
        'A short proof artifact plus one fresh retrieval cements the session and gives evidence of what you can now do unaided.',
      hint: 'Pick the option that produces evidence you could show to someone else.',
    },
  ];
}

/** Deterministic, topic-aware Demo Fallback checks. Count = dynamic lesson budget (2–6). */
export function fallbackQuestions(input: TopicQuizInput): QuizQuestion[] {
  const plan = roadmapPlan(input);
  const count = plan.questionsPerLesson;
  const seed = hash(`${input.skill}|${input.branchId}|${input.nodeId}|${input.minutesPerSession}|${input.activeDaysPerWeek}|${input.scope}`);
  const drafts = draftQuestions(input);
  const start = seed % drafts.length;
  const chosen = Array.from({ length: count }, (_, offset) => drafts[(start + offset) % drafts.length]!);
  return chosen.map((draft, index) => {
    const correctIndex = (seed + index * 3 + 1) % 4;
    return {
      id: `demo-${(seed % 46656).toString(36)}-${index + 1}`,
      prompt: draft.prompt,
      options: arrangeOptions(draft.correct, draft.incorrect, correctIndex),
      answerIndex: correctIndex,
      explanation: draft.explanation,
      hint: draft.hint,
    };
  });
}

/* ---------- Demo lesson ---------- */

const DOMAIN_ACTION: Record<SkillDomain, { label: string; steps: string[]; mistake: string }> = {
  cognitive: {
    label: 'worked example',
    steps: [
      'Restate the problem in one sentence, naming what is known and what is unknown.',
      'Recall the core rule for this topic and apply it one step at a time.',
      'Check the result against a second, simpler case before trusting it.',
    ],
    mistake: 'Jumping straight to a memorized procedure without checking what the question is actually asking.',
  },
  chess: {
    label: 'board example',
    steps: [
      'List every forcing move: checks, captures and threats, before quiet moves.',
      'For each candidate, ask what the opponent’s best reply is.',
      'Choose the move that leaves your king safe and improves your worst-placed piece.',
    ],
    mistake: 'Falling in love with the first tactical idea without checking the opponent’s counter-threat.',
  },
  gym: {
    label: 'training example',
    steps: [
      'Warm up with two lighter sets, then pick a load where you finish the last rep with 1–2 reps in reserve.',
      'Log the weight, reps and RPE in your pocket card right after the set (the app never watches your form).',
      'Rest 90–120 seconds, then repeat for the planned sets with the same technique standard.',
    ],
    mistake: 'Adding weight before the current load is owned for all planned sets with clean, repeatable technique.',
  },
  guitar: {
    label: 'tempo example',
    steps: [
      'Set the metronome to a tempo where you can play the passage with zero buzzes and even timing.',
      'Loop the hardest two-bar transition five times cleanly in a row.',
      'Raise the BPM by 4–8 only after a clean pass at the current tempo.',
    ],
    mistake: 'Bumping the tempo before the current BPM is clean five times in a row.',
  },
};

const DOMAIN_SAFE_LINK: Partial<Record<SkillDomain, LessonLink>> = {
  cognitive: { title: 'MDN Web Docs', url: 'https://developer.mozilla.org/' },
  chess: { title: 'Lichess Learn', url: 'https://lichess.org/learn' },
  guitar: { title: 'JustinGuitar', url: 'https://www.justinguitar.com/' },
};

export function demoLessonContent(input: LessonInput): LessonContent {
  const action = DOMAIN_ACTION[input.domain] ?? DOMAIN_ACTION.cognitive;
  const topic = input.nodeTitle;
  const skill = input.skill;
  const sessionMinutes = roadmapPlan(input).minutesPerSession;
  const links = sanitizeLinks([DOMAIN_SAFE_LINK[input.domain]].filter((link) => link && isAllowedLinkUrl(link.url)));
  return {
    nodeId: input.nodeId,
    domain: input.domain,
    teach: {
      title: `Demo lesson: ${topic}`,
      body: `This is a Demo Fallback lesson for "${topic}" in ${skill}.\n\nStart by naming the single idea this topic is really about, in your own words. Then look at one concrete ${action.label} and explain each move out loud. Finish by closing the notes and reproducing the key step from memory — that recall, not rereading, is what your ${sessionMinutes}-minute session is for.`,
      keyPoints: [
        `${topic} is one idea with a repeatable procedure — name both before practising.`,
        `Your level (${input.level}) sets the starting difficulty; adjust load or tempo to keep it honest.`,
        'Active recall after a short gap is what turns a session into durable mastery.',
        'Log the first mistake you fix so it can return as a Rusty Check.',
      ],
      links,
    },
    example: {
      title: `Applying ${topic}: a ${action.label}`,
      scenario: `You sit down for a ${sessionMinutes}-minute ${skill} session on "${topic}" with your goal in mind: ${input.goal}.`,
      steps: action.steps,
      whyItWorks:
        'Each step forces a concrete decision and an immediate check, so you notice gaps while you can still fix them instead of discovering them at the deadline.',
      commonMistake: action.mistake,
    },
    summary: [
      `${topic}: state the idea, apply the procedure, then check the result.`,
      'Close the notes and reproduce the key step from memory.',
      'One fixed mistake logged beats ten passive rereads.',
    ],
  };
}

/* ---------- Demo tutor ---------- */

export function demoTutorAnswer(input: TutorInput): TutorAnswer {
  const topic = input.nodeTitle;
  const answer = `Here is a way to think about "${topic}" without giving away the graded check: break your doubt into what you already know and the single step that feels shaky. Try explaining that step out loud using a tiny example from your own notes, then compare it with the lesson's worked example.`;
  const links = sanitizeLinks([DOMAIN_SAFE_LINK[input.domain]].filter((link) => link && isAllowedLinkUrl(link.url)));
  return {
    answer,
    steps: [
      `Write down the exact part of "${topic}" that feels unclear, in one sentence.`,
      'Redo the worked example from the lesson with the notes closed.',
      'If you still stall, ask a narrower question about that one step.',
    ],
    followUp: `In your own words, what is the first step you would take on a fresh "${topic}" problem?`,
    links,
  };
}

/** Tree input → short deadline label helper shared by demo content callers. */
export function demoTreeNote(input: TreeInput): string {
  return `${input.skill} · ${roadmapPlan(input).questionsPerLesson} checks per lesson`;
}
