/* Drift.Path — per-topic mastery checks (thin façade over the AI transport + demo builder).
 *
 * Every lesson asks the server route (`/api/ai/questions`) for targeted A/B/C/D
 * checks whose count is computed dynamically from timeline urgency,
 * activeDaysPerWeek and lesson depth (2–6, never hardcoded to 5). Live
 * questions are validated strictly and cached in localStorage. A
 * deterministic, topic-aware Demo Fallback exists only for the explicit
 * "Demo Fallback" button — it is never substituted silently.
 */

export {
  QUESTION_CACHE_KEY,
  clearQuestionCache,
  generateTopicQuestions,
  normalizeQuizInput,
  quizCacheKey,
  readCachedQuestions,
  readQuestionCache,
  writeCachedQuestions,
  type GenerateQuestionsOptions,
} from './ai';

export {
  QUIZ_MAX_OPTIONS,
  QUIZ_MAX_QUESTIONS,
  QUIZ_MIN_OPTIONS,
  QUIZ_MIN_QUESTIONS,
  questionsPrompt,
  sanitizeStoredQuestions,
  validateQuestionSet,
} from './schema';

export { fallbackQuestions } from './demo';
