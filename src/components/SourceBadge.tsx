import type { GenerationSource } from '../types';
import { badgeKind, badgeLabel, badgeTitle, type BadgeKind } from '../lib/status';

interface SourceBadgeProps {
  source: GenerationSource;
  cached: boolean;
  testId?: string;
  className?: string;
}

/** Explicit LIVE AI / CACHED AI / DEMO FALLBACK chip with a stable data-source attribute. */
export function SourceBadge({ source, cached, testId, className }: SourceBadgeProps) {
  const kind: BadgeKind = badgeKind(source, cached);
  return (
    <span
      className={`source-chip source-chip-${kind} ${className ?? ''}`}
      data-source={kind}
      data-testid={testId}
      title={badgeTitle(kind)}
    >
      <span className="source-chip-dot" aria-hidden="true" />
      {badgeLabel(kind)}
    </span>
  );
}
