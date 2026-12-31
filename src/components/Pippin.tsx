import { useId } from 'react';

/**
 * Pippin — JustLearn's rounded pebble / compass mascot, drawn as a
 * dependency-free inline SVG (no bitmap assets ship with the app).
 *
 * The seven documented poses are preserved: idle, happy, thinking, confused,
 * sad, angry and ultra_angry. Pippin is a smooth stacked pebble with a compass
 * needle set into its belly: there are no owl, beak, wing or feather motifs.
 *
 * Motion is CSS-only and lives behind `prefers-reduced-motion: no-preference`
 * in `upgrade.css`, so a reduced-motion preference renders a still mascot.
 */
export type PippinPose = 'idle' | 'happy' | 'thinking' | 'confused' | 'sad' | 'angry' | 'ultra_angry';

interface PippinProps {
  pose?: PippinPose;
  /** Rendered width/height in px. Pippin scales as a square. */
  size?: number;
  className?: string;
  /** Accessible description. When omitted the mascot is decorative (aria-hidden). */
  label?: string;
}

interface PoseSpec {
  /** Pebble gradient stops: highlight, mid, shadow. */
  palette: [string, string, string];
  aura: string;
  /** Compass needle rotation in degrees (0 = north). */
  needle: number;
  needleTone: string;
  armL: number;
  armR: number;
}

const POSES: Record<PippinPose, PoseSpec> = {
  idle: { palette: ['#7dd3fc', '#1cb0f6', '#0b5c8f'], aura: 'rgba(28, 176, 246, 0.26)', needle: 0, needleTone: '#ffb020', armL: -24, armR: 24 },
  happy: { palette: ['#86efac', '#2dd4bf', '#0f766e'], aura: 'rgba(52, 211, 153, 0.34)', needle: -34, needleTone: '#ffb020', armL: 58, armR: -58 },
  thinking: { palette: ['#c4b5fd', '#a560ff', '#5b21b6'], aura: 'rgba(165, 96, 255, 0.32)', needle: 34, needleTone: '#fbbf24', armL: 102, armR: 24 },
  confused: { palette: ['#c4b5fd', '#8b5cf6', '#4c1d95'], aura: 'rgba(139, 92, 246, 0.34)', needle: 128, needleTone: '#fbbf24', armL: -4, armR: 4 },
  sad: { palette: ['#93c5fd', '#60a5fa', '#1d4ed8'], aura: 'rgba(96, 165, 250, 0.24)', needle: 162, needleTone: '#fbbf24', armL: -52, armR: 52 },
  angry: { palette: ['#fca5a5', '#ff4b4b', '#991b1b'], aura: 'rgba(255, 75, 75, 0.34)', needle: 152, needleTone: '#fde047', armL: -8, armR: 8 },
  ultra_angry: { palette: ['#fecaca', '#ef4444', '#7f1d1d'], aura: 'rgba(239, 68, 68, 0.46)', needle: 205, needleTone: '#fde047', armL: -2, armR: 2 },
};

const INK = '#081426';

function Face({ pose }: { pose: PippinPose }) {
  if (pose === 'happy') {
    return (
      <g fill="none" stroke={INK} strokeLinecap="round">
        <path d="M 52 66 Q 62 55 72 66" strokeWidth="5.5" />
        <path d="M 88 66 Q 98 55 108 66" strokeWidth="5.5" />
        <path d="M 67 80 Q 80 96 93 80" strokeWidth="5.5" />
        <circle cx="47" cy="79" r="5" fill="#fb7185" stroke="none" opacity="0.55" />
        <circle cx="113" cy="79" r="5" fill="#fb7185" stroke="none" opacity="0.55" />
      </g>
    );
  }
  if (pose === 'thinking') {
    return (
      <g fill={INK}>
        <circle cx="62" cy="66" r="5" />
        <circle cx="98" cy="64" r="5" />
        <path d="M 88 53 Q 98 49 108 54" fill="none" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
        <ellipse cx="84" cy="83" rx="5" ry="4.2" />
      </g>
    );
  }
  if (pose === 'confused') {
    return (
      <g fill={INK}>
        <circle cx="61" cy="66" r="6" />
        <circle cx="99" cy="64" r="3.6" />
        <path d="M 52 53 Q 62 48 72 52" fill="none" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
        <path d="M 90 54 Q 99 58 107 52" fill="none" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
        <path d="M 69 84 Q 74 79 80 83 T 92 83" fill="none" stroke={INK} strokeWidth="4.8" strokeLinecap="round" />
      </g>
    );
  }
  if (pose === 'sad') {
    return (
      <g fill={INK}>
        <circle cx="62" cy="67" r="4.6" />
        <circle cx="98" cy="67" r="4.6" />
        <path d="M 52 56 Q 62 60 72 57" fill="none" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
        <path d="M 108 56 Q 98 60 88 57" fill="none" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
        <path d="M 71 87 Q 80 78 89 87" fill="none" stroke={INK} strokeWidth="4.8" strokeLinecap="round" />
        <path d="M 106 72 Q 110 79 106 82 Q 102 79 106 72 Z" fill="#38bdf8" />
      </g>
    );
  }
  if (pose === 'angry' || pose === 'ultra_angry') {
    const hard = pose === 'ultra_angry';
    return (
      <g fill={INK}>
        <circle cx="62" cy="68" r={hard ? 4.2 : 4.8} />
        <circle cx="98" cy="68" r={hard ? 4.2 : 4.8} />
        <path d={hard ? 'M 50 55 L 72 64' : 'M 53 57 L 71 64'} fill="none" stroke={INK} strokeWidth="5.5" strokeLinecap="round" />
        <path d={hard ? 'M 110 55 L 88 64' : 'M 107 57 L 89 64'} fill="none" stroke={INK} strokeWidth="5.5" strokeLinecap="round" />
        {hard ? (
          <path d="M 69 85 L 75 81 L 80 85 L 85 81 L 91 85 L 91 89 L 69 89 Z" />
        ) : (
          <path d="M 71 86 Q 80 80 89 86" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
        )}
      </g>
    );
  }
  // idle
  return (
    <g fill={INK}>
      <circle cx="62" cy="65" r="5" />
      <circle cx="98" cy="65" r="5" />
      <path d="M 72 82 Q 80 88 88 82" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
    </g>
  );
}

export function Pippin({ pose = 'idle', size = 112, className, label }: PippinProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const spec = POSES[pose] ?? POSES.idle;
  const bodyGrad = `pippin-body-${uid}`;
  const auraGrad = `pippin-aura-${uid}`;
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const };

  return (
    <svg
      className={`pippin pippin-${pose}${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 160 160"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-pose={pose}
      {...a11y}
    >
      <defs>
        <radialGradient id={bodyGrad} cx="34%" cy="22%" r="86%">
          <stop offset="0%" stopColor={spec.palette[0]} />
          <stop offset="52%" stopColor={spec.palette[1]} />
          <stop offset="100%" stopColor={spec.palette[2]} />
        </radialGradient>
        <radialGradient id={auraGrad} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={spec.aura} />
          <stop offset="100%" stopColor="rgba(0,0,0,0)" />
        </radialGradient>
      </defs>

      {/* Halo — accent tone by pose. */}
      <circle cx="80" cy="88" r="72" fill={`url(#${auraGrad})`} className="pippin-aura" />

      {/* Ground shadow */}
      <ellipse cx="80" cy="148" rx="42" ry="6" fill="#020617" opacity="0.35" />

      <g className="pippin-bob">
        {/* Little pebble feet */}
        <rect x="48" y="132" width="24" height="13" rx="6.5" fill="#0b1120" />
        <rect x="88" y="132" width="24" height="13" rx="6.5" fill="#0b1120" />

        {/* Pebble arms (rounded nubs, never wings) */}
        <g transform={`translate(32 98) rotate(${spec.armL})`}>
          <rect x="-19" y="-5.5" width="22" height="11" rx="5.5" fill={spec.palette[1]} stroke={spec.palette[2]} strokeWidth="2" />
        </g>
        <g transform={`translate(128 98) rotate(${spec.armR})`}>
          <rect x="-3" y="-5.5" width="22" height="11" rx="5.5" fill={spec.palette[1]} stroke={spec.palette[2]} strokeWidth="2" />
        </g>

        {/* Rounded pebble body */}
        <path
          d="M 80 20 C 114 20 136 46 136 82 C 136 116 114 140 80 140 C 46 140 24 116 24 82 C 24 46 46 20 80 20 Z"
          fill={`url(#${bodyGrad})`}
          stroke="rgba(255,255,255,0.55)"
          strokeWidth="2.5"
        />
        {/* Top gloss */}
        <ellipse cx="60" cy="42" rx="20" ry="9" fill="#ffffff" opacity="0.34" transform="rotate(-24 60 42)" />
        <ellipse cx="104" cy="44" rx="5" ry="3" fill="#ffffff" opacity="0.3" />

        <Face pose={pose} />

        {/* Compass set into the belly: ring + rotating needle */}
        <g className="pippin-compass">
          <circle cx="80" cy="109" r="16" fill="#0b1120" opacity="0.86" />
          <circle cx="80" cy="109" r="16" stroke="rgba(255,255,255,0.55)" strokeWidth="2.2" />
          <g transform={`rotate(${spec.needle} 80 109)`} className="pippin-needle">
            <path d="M 80 95 L 85 109 L 80 109 Z" fill={spec.needleTone} />
            <path d="M 80 123 L 75 109 L 80 109 Z" fill="#e2e8f0" />
          </g>
          <circle cx="80" cy="109" r="2.6" fill="#f8fafc" stroke="#0b1120" strokeWidth="1" />
        </g>
      </g>

      {/* Pose accents */}
      {pose === 'happy' ? (
        <g className="pippin-sparkles" fill="#fde68a">
          <path d="M 130 28 L 133 36 L 141 39 L 133 42 L 130 50 L 127 42 L 119 39 L 127 36 Z" />
          <path d="M 34 30 L 36 35 L 41 37 L 36 39 L 34 44 L 32 39 L 27 37 L 32 35 Z" opacity="0.85" />
        </g>
      ) : null}
      {pose === 'thinking' ? (
        <g fill="#fde68a">
          <circle cx="126" cy="46" r="4" />
          <circle cx="136" cy="34" r="3" />
          <circle cx="143" cy="21" r="2" />
        </g>
      ) : null}
      {pose === 'confused' ? (
        <text x="124" y="48" fill="#fbbf24" fontSize="34" fontWeight="900" fontFamily="'Fredoka Variable', 'Fredoka', ui-rounded, system-ui, sans-serif" textAnchor="middle">
          ?
        </text>
      ) : null}
      {pose === 'ultra_angry' ? (
        <g stroke="#fca5a5" strokeWidth="4" strokeLinecap="round">
          <path d="M 20 46 L 30 58" />
          <path d="M 140 46 L 130 58" />
        </g>
      ) : null}
    </svg>
  );
}
