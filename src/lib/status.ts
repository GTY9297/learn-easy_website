/* Drift.Path — generation source labels + error summaries shared by UI. */

import type { GenerationError, GenerationSource, NodeState, TreeMeta } from '../types';

export type BadgeKind = 'live' | 'cached' | 'fallback';

export const NODE_STATE_LABEL: Record<NodeState, string> = {
  completed: 'Mastered — mastery proven',
  current: 'Current lesson',
  upcoming: 'Upcoming',
  locked: 'Upcoming',
};

export function badgeKind(source: GenerationSource, cached: boolean): BadgeKind {
  if (source === 'ai') return cached ? 'cached' : 'live';
  return 'fallback';
}

export function badgeLabel(kind: BadgeKind): string {
  if (kind === 'live') return 'LIVE AI';
  if (kind === 'cached') return 'CACHED AI';
  return 'DEMO FALLBACK';
}

export function badgeTitle(kind: BadgeKind): string {
  if (kind === 'live') return 'Generated live by the AI service for this learner.';
  if (kind === 'cached') return 'Loaded from the live AI cache saved on this device.';
  return 'Deterministic Demo Fallback — only shown when explicitly chosen after a live AI failure.';
}

/** e.g. "HTTP 429 · quota exceeded" or "Live response did not match schema". */
export function describeGenerationError(error?: GenerationError | null): string {
  if (!error) return 'Live service unavailable.';
  const status = error.status !== undefined ? `HTTP ${error.status} · ` : '';
  return `${status}${error.reason}`;
}

export function badgeForMeta(meta: TreeMeta | null): BadgeKind {
  if (!meta) return 'fallback';
  return badgeKind(meta.source, meta.cached);
}

/** Clean banner copy for the retry banner (never raw JSON or stack traces). */
export function retryBannerCopy(error: GenerationError | null): { title: string; detail: string } {
  if (!error) return { title: 'Live AI is unavailable', detail: 'Retry, or choose Demo Fallback to continue offline.' };
  if (error.code === 'rate-limited') {
    return {
      title: 'Live AI is rate-limited right now',
      detail: 'The service returned a busy signal after automatic retries. Retry in a moment, or continue with Demo Fallback.',
    };
  }
  if (error.code === 'server-error' || error.status === 503) {
    return {
      title: 'Live AI is temporarily unavailable',
      detail: 'The service stayed busy after retries. Retry, or continue with Demo Fallback.',
    };
  }
  if (error.code === 'missing-key') {
    return {
      title: 'Live AI is not configured on the server',
      detail: 'Retry after configuration, or continue with Demo Fallback.',
    };
  }
  if (error.code === 'offline') {
    return {
      title: 'You appear to be offline',
      detail: 'Reconnect and retry, or continue with Demo Fallback.',
    };
  }
  if (error.code === 'invalid-response') {
    return {
      title: 'The live response could not be verified',
      detail: 'The response did not match the required schema. Retry, or continue with Demo Fallback.',
    };
  }
  return { title: 'Live AI request failed', detail: `${error.reason} Retry, or continue with Demo Fallback.` };
}
