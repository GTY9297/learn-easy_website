import { useEffect, useRef, type MouseEvent } from 'react';
import { decodeDuration, decodeFrame, paintDecode } from '../lib/decode';
import type { RoutePath } from '../types';
import Silk from './Silk';

const phrases = [
  ['Build a practice habit', 'one quest at a time.'],
  ['Active recall,', 'one quest at a time.'],
  ['Retry queues.', '72% mastery.'],
  ['Build the habit,', 'keep the streak.'],
];
function Headline() {
  const line1 = useRef<HTMLSpanElement>(null);
  const line2 = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0, last = 0, elapsed = decodeDuration(phrases[0]!, phrases[0]!, false), index = 0;
    let previous = phrases[0]!;
    const resetText = () => {
      if (line1.current) line1.current.textContent = phrases[0]![0]!;
      if (line2.current) line2.current.textContent = phrases[0]![1]!;
    };
    const tick = (now: number) => {
      if (last) elapsed += now - last;
      last = now;
      const target = phrases[index]!;
      const duration = decodeDuration(previous, target, false);
      if (elapsed < duration) paintDecode([line1.current, line2.current], decodeFrame(previous, target, elapsed, false, index + 1));
      else {
        if (line1.current && line1.current.textContent !== target[0]) line1.current.textContent = target[0]!;
        if (line2.current && line2.current.textContent !== target[1]) line2.current.textContent = target[1]!;
      }
      if (elapsed >= duration + 6000) { previous = target; index = (index + 1) % phrases.length; elapsed = 0; }
      raf = requestAnimationFrame(tick);
    };
    const restart = () => {
      cancelAnimationFrame(raf); last = 0;
      if (media.matches) {
        index = 0; previous = phrases[0]!;
        elapsed = decodeDuration(previous, previous, false);
        resetText(); return;
      }
      if (!document.hidden) raf = requestAnimationFrame(tick);
    };
    restart();
    media.addEventListener('change', restart);
    document.addEventListener('visibilitychange', restart);
    return () => { cancelAnimationFrame(raf); media.removeEventListener('change', restart); document.removeEventListener('visibilitychange', restart); };
  }, []);
  return <h1><span className="sr-only">Build a practice habit one quest at a time.</span>
    <span className="decode-lines" aria-hidden="true"><span ref={line1}>Build a practice habit</span><span ref={line2}>one quest at a time.</span></span>
  </h1>;
}


export function DecodeLanding({ hasState, onNavigate, onStart }: {
  hasState: boolean; onNavigate: (path: RoutePath) => void; onStart?: () => void;
}) {
  const destination: RoutePath = hasState ? '/learn' : '/setup';
  const start = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (hasState && onStart) onStart(); else onNavigate(destination);
  };
  const navigate = (e: MouseEvent<HTMLAnchorElement>, path: RoutePath) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); onNavigate(hasState ? path : '/setup');
  };
  return <>
    <div className="landing-waves" aria-hidden="true">
      <Silk color="#5227FF" sheenColor="#ffffff" speed={5} scale={1} rotation={0}
        sheen={0.5} depth={0.5} glow={0.3} noiseIntensity={1.5}
        mouseInteraction clickRipple intro fade={0.15} dpr={1.5}/>
    </div>
    <div className="landing-shell">
    <header className="landing-header">
      <a className="landing-wordmark" href="/" onClick={e => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) { e.preventDefault(); onNavigate('/'); } }}>
        <img src="/brand.svg" width="32" height="32" alt="" />Learn Easy
      </a>
      <nav aria-label="Primary">
        {([['Home', '/app'], ['Roadmap', '/roadmap'], ['Timetable', '/timetable'], ['AI Tutor', '/tutor']] as const).map(([label, path]) =>
          <a key={path} href={hasState ? path : '/setup'} onClick={e => navigate(e, path)}>{label}</a>)}
      </nav>
    </header>
    <main className="landing-hero">
      <section className="landing-intro" aria-label="Learn Easy introduction">
      <div className="compact-copy">
        <div className="compact-brand">Daily practice</div>
        <Headline/>
        <p>Paced practice, personalized roadmaps, and active recall.</p>
        <a className="compact-cta" href={destination} onClick={start}>{hasState ? 'Resume your path' : 'Start a daily quest'} <span aria-hidden="true">↗</span></a>
        <div className="landing-features" aria-label="Learning tools">
          <span>Paced roadmaps</span><span>Active recall</span><span>Retry queues</span>
        </div>
      </div>
      </section>
    </main>
    <footer className="landing-footer"><span>Learn Easy</span><span>Practice · Recall · Progress</span></footer>
    </div>
  </>;
}
