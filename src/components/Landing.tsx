import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  Map,
  MessageCircle,
  PlayCircle,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { RoutePath } from '../types';

interface LandingProps {
  hasState: boolean;
  onNavigate: (to: RoutePath) => void;
}

const FEATURES: Array<{ icon: typeof CalendarDays; title: string; body: string; tone: string }> = [
  {
    icon: CalendarDays,
    title: 'Timetable & Calendar Scheduler',
    body: 'A deadline-aware calendar, a weekly split builder on your chosen Mon–Sun days, .ics export, a printable Pocket Card, and automatic catch-up for missed sessions.',
    tone: 'sky',
  },
  {
    icon: Map,
    title: 'Interactive Roadmap',
    body: 'A full-screen climb across illustrated biomes — inspect any level, see overall mastery and per-biome progress, and launch the active lesson straight from the map.',
    tone: 'grape',
  },
  {
    icon: PlayCircle,
    title: 'Learn & Session Player',
    body: 'Teach → worked example → active recall → summary in a full-screen player. Gym, guitar and chess each get their own execution mode, with Rusty Checks injected at session start.',
    tone: 'leaf',
  },
  {
    icon: MessageCircle,
    title: 'Scoped AI Tutor',
    body: 'A doubt-clearing studio bound to the current lesson. It hard-locks during active quiz and drill steps so recall stays yours — and unlocks for teach, example, summary and review.',
    tone: 'coral',
  },
];

export function Landing({ hasState, onNavigate }: LandingProps) {
  return (
    <main className="landing" data-testid="landing">
      <section className="landing-hero">
        <div className="landing-eyebrow">
          <Sparkles size={14} aria-hidden="true" /> Skill mastery, scheduled around your real life
        </div>
        
        <h1 className="landing-title">
          Build a practice habit with <span className="hl-leaf">paced quests</span>
        </h1>
        <p className="landing-sub">
          Learn Easy turns your learning goal — Python, chess, strength training, guitar — into a deadline-aware timetable,
          an illustrated roadmap and focused sessions with active recall, spaced Rusty Checks and proof-of-work you
          can actually show.
        </p>
        <div className="landing-cta">
          <button type="button" className="btn-3d btn-primary landing-btn" onClick={() => onNavigate(hasState ? '/app' : '/setup')}>
            {hasState ? 'Open Today Dashboard' : 'Build my study plan'} <ArrowRight size={18} aria-hidden="true" />
          </button>
          {hasState ? (
            <button type="button" className="btn-3d btn-void landing-btn" onClick={() => onNavigate('/timetable')}>
              Open timetable
            </button>
          ) : (
            <span className="landing-cta-note">
              <ShieldCheck size={15} aria-hidden="true" /> Pre-Flight Feasibility Gate refuses impossible deadlines
            </span>
          )}
        </div>

        <div className="landing-stats">
          <div className="landing-stat card-3d">
            <Clock size={18} className="tone-sky" aria-hidden="true" />
            <strong>5–120 min</strong>
            <span>per focused session</span>
          </div>
          <div className="landing-stat card-3d">
            <ShieldCheck size={18} className="tone-leaf" aria-hidden="true" />
            <strong>No fake plans</strong>
            <span>time math checked before you start</span>
          </div>
          <div className="landing-stat card-3d">
            <CheckCircle2 size={18} className="tone-grape" aria-hidden="true" />
            <strong>Proof-of-Work</strong>
            <span>copyable artifact of what you fixed</span>
          </div>
        </div>
      </section>

      <section className="landing-grid" aria-label="What is inside Learn Easy">
        {FEATURES.map((feature) => {
          const Icon = feature.icon;
          return (
            <article key={feature.title} className="card-3d landing-card">
              <span className={`landing-card-icon tone-bg-${feature.tone}`}>
                <Icon size={20} aria-hidden="true" />
              </span>
              <h2>{feature.title}</h2>
              <p>{feature.body}</p>
            </article>
          );
        })}
      </section>

      <section className="card-3d landing-modes">
        <h2>One platform, four execution modes</h2>
        <div className="landing-mode-row">
          <span className="mode-chip">🧠 Cognitive · Interactive Mastery</span>
          <span className="mode-chip">♟ Chess · Beta / Experimental</span>
          <span className="mode-chip">🏋️ Gym / Strength · Guided Schedule + Off-Screen Log</span>
          <span className="mode-chip">🎸 Guitar / Instrument · BPM ladder + take check-in</span>
        </div>
        <p className="landing-fine">
          Gym mode schedules and logs your work — it never claims camera or form tracking. Biomes use built-in scenic
          gradients and fall back cleanly if artwork is unavailable.
        </p>
      </section>
    </main>
  );
}
