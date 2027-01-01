import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  ACTIVE_DAY_LABELS,
  DOMAIN_LABEL,
  SCOPE_MODES,
  TRACK_MODE_LABEL,
  type AppState,
  type GenerationError,
  type LearningTree,
  type TreeMeta,
} from '../types';
import { generateLearningTree } from '../lib/ai';
import { deadlineSummary } from '../lib/deadline';
import { detectSkillDomain, TIME_OF_DAY_OPTIONS, trackModeForDomain } from '../lib/domain';
import { feasibilityLabel } from '../lib/feasibility';
import { assessFeasibility } from '../lib/feasibility';
import { treeInputFrom } from '../lib/input';
import { describeGenerationError, retryBannerCopy } from '../lib/status';
import { buildProgressExport, downloadJson, safeFilename } from '../lib/storage';

interface SettingsPageProps {
  state: AppState;
  today: string;
  onBack: () => void;
  onEditSetup: () => void;
  onRegenerateTree: (tree: LearningTree, meta: TreeMeta) => void;
  onResetProgress: () => void;
  onResetEverything: () => void;
  notify: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export function SettingsPage({
  state,
  today,
  onBack,
  onEditSetup,
  onRegenerateTree,
  onResetProgress,
  onResetEverything,
  notify,
}: SettingsPageProps) {
  const { profile, treeMeta } = state;
  const domain = detectSkillDomain(profile.skill);
  const track = trackModeForDomain(domain);
  const timeOption = TIME_OF_DAY_OPTIONS.find((option) => option.id === profile.timeOfDay) ?? TIME_OF_DAY_OPTIONS[2]!;

  const feasibility = assessFeasibility({
    targetDate: profile.deadline.targetDate,
    minutesPerSession: profile.minutesPerSession,
    activeDays: profile.activeDays,
    level: profile.level,
    scope: profile.scope,
  });

  /* ---------- Regenerate roadmap ---------- */
  const [regenerating, setRegenerating] = useState(false);
  const [regenError, setRegenError] = useState<GenerationError | null>(null);
  const [regenStage, setRegenStage] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!regenerating) return;
    const timer = window.setInterval(() => setRegenStage((value) => value + 1), 1400);
    return () => window.clearInterval(timer);
  }, [regenerating]);

  async function runRegenerate(mode: 'live' | 'retry' | 'fallback') {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRegenerating(true);
    setRegenError(null);
    setRegenStage(0);
    const input = treeInputFrom(profile, state.learnerName, state.constraints);
    const result = await generateLearningTree(input, {
      signal: controller.signal,
      forceRefresh: true,
      ...(mode === 'fallback' ? { fallback: true } : {}),
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      return { ok: false as const, error: { code: 'server-error', reason: 'Unexpected error while refreshing the roadmap.', status: 500 } };
    });
    if (!result || !mountedRef.current || controller.signal.aborted) return;
    setRegenerating(false);
    if (result.ok) {
      onRegenerateTree(result.tree, { source: result.source, cached: result.cached });
      notify(
        result.source === 'ai'
          ? `Roadmap refreshed live for ${profile.skill}. Progress was reset to match the new levels.`
          : 'Demo Fallback roadmap loaded — progress was reset to match the new levels.',
        result.source === 'ai' ? 'success' : 'info',
      );
      return;
    }
    setRegenError(result.error);
  }

  /* ---------- Reset confirmations ---------- */
  const [confirmReset, setConfirmReset] = useState<'progress' | 'everything' | null>(null);
  const treeBadge = treeMeta?.source === 'ai' ? (treeMeta.cached ? 'CACHED AI' : 'LIVE AI') : 'DEMO FALLBACK';
  const banner = retryBannerCopy(regenError);

  return (
    <main className="page settings" data-testid="settings">
      <section className="page-head">
        <div className="settings-title-row">
          <button type="button" className="dp-icon-btn" onClick={onBack} aria-label="Back to Home" data-testid="settings-back">
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <div>
            <span className="eyebrow">Learn Easy · utility</span>
            <h1>Settings</h1>
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn-3d btn-primary btn-sm" data-testid="edit-setup" onClick={onEditSetup}>
            <Pencil size={15} aria-hidden="true" /> Edit setup &amp; rebuild plan
          </button>
        </div>
      </section>

      <div className="settings-grid">
        <section className="card-3d settings-card" data-testid="settings-profile">
          <h2>Your plan</h2>
          <dl className="settings-dl">
            <div><dt>Learner</dt><dd>{state.learnerName}</dd></div>
            <div><dt>Skill</dt><dd>{profile.skill}</dd></div>
            <div><dt>Level</dt><dd>{profile.level}</dd></div>
            <div><dt>Goal</dt><dd>{profile.goal}</dd></div>
            <div><dt>Deadline</dt><dd>{deadlineSummary(profile.deadline)}</dd></div>
            <div><dt>Session budget</dt><dd>{profile.minutesPerSession} min per session</dd></div>
            <div><dt>Daily anchor</dt><dd>{timeOption.label} · {timeOption.clock}</dd></div>
            <div>
              <dt>Active days</dt>
              <dd>
                {profile.activeDays.map((day) => ACTIVE_DAY_LABELS[day]).join(', ')} ({profile.activeDaysPerWeek}×/week)
              </dd>
            </div>
            <div><dt>Scope</dt><dd>{profile.scope === 'core' ? 'Core essentials (55%)' : 'Full curriculum'}</dd></div>
            <div><dt>Execution mode</dt><dd>{DOMAIN_LABEL[domain]} · {TRACK_MODE_LABEL[track]}</dd></div>
            <div><dt>Roadmap source</dt><dd><span className={`badge ${treeBadge === 'DEMO FALLBACK' ? 'badge-amber' : 'badge-leaf'}`}>{treeBadge}</span></dd></div>
            <div>
              <dt>Feasibility gate</dt>
              <dd data-testid="settings-gate" data-status={feasibility.status}>{feasibilityLabel(feasibility.status)}</dd>
            </div>
          </dl>
          <p className="stat-note">
            Editing setup rebuilds the roadmap, timetable and restarts progress for the new plan. Everything is validated
            locally in one storage key (<code>{SCOPE_MODES.length > 0 ? 'drift.path.state.v3' : ''}</code>).
          </p>
        </section>

        <section className="card-3d settings-card" data-testid="settings-refresh">
          <h2><RefreshCw size={18} aria-hidden="true" /> Refresh roadmap</h2>
          <p className="stat-note">
            Ask live AI for a fresh roadmap with the same profile. If the service fails you get Retry and an explicit Demo
            Fallback — never a silent template. Refreshing resets progress to match the new levels.
          </p>
          {regenerating ? (
            <p className="loading-line" role="status" data-testid="regen-loading">
              <Loader2 size={15} className="spin" aria-hidden="true" />
              {['Reading your goal', 'Scaling levels to your deadline', 'Grouping biomes', 'Checking the plan'][regenStage % 4]}…
            </p>
          ) : null}
          {regenError ? (
            <div className="banner-error banner-inline" role="alert" data-testid="regen-error">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <strong>{banner.title}</strong>
                <p>{banner.detail}</p>
                <code className="banner-code">{describeGenerationError(regenError)}</code>
                <div className="banner-actions">
                  <button type="button" className="btn-3d btn-primary btn-sm" data-testid="regen-retry" onClick={() => void runRegenerate('retry')}>
                    <RefreshCw size={14} aria-hidden="true" /> Retry live AI
                  </button>
                  <button type="button" className="btn-3d btn-void btn-sm" data-testid="regen-fallback" onClick={() => void runRegenerate('fallback')}>
                    <Wand2 size={14} aria-hidden="true" /> Demo Fallback
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          <div className="settings-actions">
            <button
              type="button"
              className="btn-3d btn-primary btn-sm"
              data-testid="regenerate-tree"
              disabled={regenerating}
              onClick={() => void runRegenerate('live')}
            >
              <RefreshCw size={15} aria-hidden="true" /> {regenerating ? 'Refreshing…' : 'Refresh roadmap with live AI'}
            </button>
            <button type="button" className="btn-3d btn-void btn-sm" disabled={regenerating} onClick={() => void runRegenerate('fallback')}>
              <Wand2 size={15} aria-hidden="true" /> Demo Fallback
            </button>
          </div>
        </section>

        <section className="card-3d settings-card" data-testid="settings-data">
          <h2>Data &amp; progress</h2>
          <p className="stat-note">
            Export a summary of your plan and proof-of-work data, reset progress on the current roadmap, or wipe this
            device’s Learn Easy state and caches completely. No credentials are ever stored.
          </p>
          <div className="settings-actions">
            <button
              type="button"
              className="btn-3d btn-void btn-sm"
              data-testid="export-data"
              onClick={() => {
                const filename = `learn-easy-${safeFilename(profile.skill)}-progress.json`;
                downloadJson(filename, buildProgressExport(state, today));
                notify(`Downloaded ${filename}.`, 'success');
              }}
            >
              <Download size={15} aria-hidden="true" /> Export progress JSON
            </button>
            <button
              type="button"
              className="btn-3d btn-void btn-sm"
              data-testid="reset-progress"
              onClick={() => setConfirmReset('progress')}
            >
              <RotateCcw size={15} aria-hidden="true" /> Reset progress
            </button>
            <button
              type="button"
              className="btn-3d btn-danger btn-sm"
              data-testid="reset-everything"
              onClick={() => setConfirmReset('everything')}
            >
              <Trash2 size={15} aria-hidden="true" /> Reset everything
            </button>
          </div>
          {confirmReset ? (
            <div className="confirm-box" role="alertdialog" aria-label="Confirm reset" data-testid="confirm-box">
              <p>
                {confirmReset === 'progress'
                  ? 'Reset mastery, streaks, error log and session history? Your roadmap, profile and timetable stay.'
                  : 'Delete your profile, roadmap, timetable, progress and caches from this browser? This cannot be undone.'}
              </p>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn-3d btn-danger btn-sm"
                  data-testid="confirm-reset"
                  onClick={() => {
                    if (confirmReset === 'progress') onResetProgress();
                    else onResetEverything();
                    setConfirmReset(null);
                  }}
                >
                  {confirmReset === 'progress' ? 'Yes, reset progress' : 'Yes, delete everything'}
                </button>
                <button type="button" className="btn-3d btn-ghost btn-sm" onClick={() => setConfirmReset(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
