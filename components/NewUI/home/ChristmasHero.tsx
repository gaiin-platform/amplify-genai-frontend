/**
 * ChristmasHero — seasonal replacement for the NewHome greeting.
 *
 * Renders a twinkling Christmas-tree logo, a festive serif headline, falling
 * snow, a swag of string lights across the top and a soft snow drift along the
 * bottom. Everything is pure SVG/CSS (no assets, no network), pointer-events
 * are disabled on decorations so the composer stays usable, and all motion is
 * disabled under prefers-reduced-motion.
 */
import React from 'react';

export const CHRISTMAS_PLACEHOLDER = 'Ask anything… your wish is our command 🎁';

/** Deterministic pseudo-random in [0,1) so the snow layout is stable between renders. */
const seeded = (i: number, k: number) => {
  const x = Math.sin((i + 1) * k) * 10000;
  return x - Math.floor(x);
};

const FLAKES = Array.from({ length: 36 }, (_, i) => ({
  left: +(seeded(i, 12.9898) * 100).toFixed(2),
  size: +(3 + seeded(i, 78.233) * 5).toFixed(1),
  duration: +(9 + seeded(i, 39.346) * 10).toFixed(1),
  delay: -+(seeded(i, 11.135) * 18).toFixed(1),
  drift: Math.round((seeded(i, 5.5) - 0.5) * 70),
  opacity: +(0.35 + seeded(i, 2.7) * 0.55).toFixed(2),
}));

/** Light-string geometry: 5 swags across a 1000-wide viewBox, 5 bulbs per swag. */
const SWAGS = 5;
const SWAG_W = 1000 / SWAGS;
const SWAG_END_Y = 4;
const SWAG_CTRL_Y = 48; // quadratic control point → lowest point of a swag is ~26
const BULB_COLORS = ['#ef4444', '#22c55e', '#fbbf24', '#60a5fa'];

const swagY = (t: number) => (1 - t) ** 2 * SWAG_END_Y + 2 * t * (1 - t) * SWAG_CTRL_Y + t ** 2 * SWAG_END_Y;

const BULBS = Array.from({ length: SWAGS * 5 }, (_, i) => {
  const swag = Math.floor(i / 5);
  const t = ((i % 5) + 0.5) / 5;
  return {
    x: +(((swag + t) * SWAG_W) / 10).toFixed(2), // percent of width
    y: +swagY(t).toFixed(1),
    color: BULB_COLORS[i % BULB_COLORS.length],
    delay: -+((i % 7) * 0.37).toFixed(2),
  };
});

const WIRE_PATH = Array.from(
  { length: SWAGS },
  (_, s) =>
    `M${s * SWAG_W} ${SWAG_END_Y} Q${s * SWAG_W + SWAG_W / 2} ${SWAG_CTRL_Y} ${(s + 1) * SWAG_W} ${SWAG_END_Y}`,
).join(' ');

const StringLights = () => (
  <div className="xm-lights">
    <svg className="xm-wire" viewBox="0 0 1000 44" preserveAspectRatio="none">
      <path d={WIRE_PATH} fill="none" stroke="currentColor" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
    </svg>
    {BULBS.map((b, i) => (
      <span
        key={i}
        className="xm-bulb"
        style={{ left: `${b.x}%`, top: b.y, '--c': b.color, animationDelay: `${b.delay}s` } as React.CSSProperties}
      />
    ))}
  </div>
);

const Snowfall = () => (
  <>
    {FLAKES.map((f, i) => (
      <span
        key={i}
        className="xm-flake"
        style={
          {
            left: `${f.left}%`,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDuration: `${f.duration}s`,
            animationDelay: `${f.delay}s`,
            '--xm-drift': `${f.drift}px`,
          } as React.CSSProperties
        }
      />
    ))}
  </>
);

const ChristmasTree = ({ size = 60 }: { size?: number }) => (
  <svg
    className="xm-tree"
    width={size}
    height={size}
    viewBox="0 0 64 64"
    role="img"
    aria-label="Amplify Christmas tree"
  >
    <defs>
      <linearGradient id="xm-tree-body" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#4ade80" />
        <stop offset="100%" stopColor="#15803d" />
      </linearGradient>
    </defs>
    {/* trunk */}
    <rect x="28" y="57" width="8" height="6" rx="1" fill="#7c4a21" />
    {/* three tiers, widest first so each overlaps the one below */}
    <path d="M32 32 L57 58 L7 58 Z" fill="url(#xm-tree-body)" />
    <path d="M32 22 L52 46 L12 46 Z" fill="url(#xm-tree-body)" />
    <path d="M32 12 L47 34 L17 34 Z" fill="url(#xm-tree-body)" />
    {/* gold garland */}
    <g fill="none" stroke="#fbbf24" strokeWidth="1.6" strokeLinecap="round">
      <path d="M23 28 Q32 33 41 28" />
      <path d="M18 41 Q32 49 46 41" />
      <path d="M13 54 Q32 62 51 54" />
    </g>
    {/* ornaments */}
    <g>
      <circle className="xm-orn" cx="30" cy="22" r="1.8" fill="#ef4444" />
      <circle className="xm-orn" cx="24" cy="40" r="2.1" fill="#ef4444" />
      <circle className="xm-orn" cx="40" cy="39" r="2.1" fill="#60a5fa" />
      <circle className="xm-orn" cx="21" cy="52" r="2.2" fill="#fbbf24" />
      <circle className="xm-orn" cx="34" cy="53" r="2.2" fill="#ef4444" />
      <circle className="xm-orn" cx="45" cy="51" r="2.2" fill="#60a5fa" />
    </g>
    {/* star */}
    <polygon
      className="xm-star"
      points="32,2 33.76,6.57 38.66,6.84 34.85,9.93 36.11,14.66 32,12 27.89,14.66 29.15,9.93 25.34,6.84 30.24,6.57"
      fill="#fde047"
      stroke="#f59e0b"
      strokeWidth="0.6"
      strokeLinejoin="round"
    />
  </svg>
);

/** Absolutely-positioned decorations that fill the landing pane. */
export const ChristmasBackdrop = () => (
  <div className="xm-backdrop" aria-hidden="true">
    <ChristmasStyles />
    <div className="xm-glow" />
    <div className="xm-drift" />
    <Snowfall />
    <StringLights />
  </div>
);

/** Logo + headline, drop-in replacement for the default greeting row. */
export const ChristmasGreeting = () => (
  <div className="flex flex-col items-center mb-8 relative z-[1]">
    <div className="flex items-center gap-3 justify-center">
      <ChristmasTree />
      <h1
        className="xm-title text-[40px] leading-none text-center tracking-[-0.01em]"
        style={{ fontFamily: '"Newsreader", "Georgia", serif', fontWeight: 400 }}
      >
        What&apos;s on your wish list?
      </h1>
    </div>
    <p className="xm-subtitle mt-3 text-[12px] tracking-[0.2em] uppercase">
      🎄 Merry Christmas from Amplify 🎄
    </p>
  </div>
);

const ChristmasStyles = () => (
  <style>{`
    /* Theme-aware decoration colours. Light is the default; .dark (set on <html>) overrides. */
    .xm-backdrop {
      position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: 0;
      --xm-flake: #8fb4e3;
      --xm-flake-shadow: 0 0 0 .5px rgba(255,255,255,.9);
      --xm-wire: rgba(30, 60, 40, .45);
    }
    .dark .xm-backdrop {
      --xm-flake: #ffffff;
      --xm-flake-shadow: 0 0 6px rgba(190,220,255,.7);
      --xm-wire: rgba(255, 255, 255, .22);
    }

    /* Red + green glow from the top corners, like light spilling off the tree lights. */
    .xm-glow {
      position: absolute; inset: 0;
      background:
        radial-gradient(ellipse at 12% 0%, rgba(239,68,68,.12), transparent 48%),
        radial-gradient(ellipse at 88% 0%, rgba(34,197,94,.12), transparent 48%);
    }
    .dark .xm-glow {
      background:
        radial-gradient(ellipse at 12% 0%, rgba(239,68,68,.16), transparent 50%),
        radial-gradient(ellipse at 88% 0%, rgba(34,197,94,.14), transparent 50%);
    }

    .xm-drift {
      position: absolute; left: -10%; right: -10%; bottom: -70px; height: 150px;
      background: radial-gradient(ellipse at 50% 100%, rgba(148,190,235,.32), transparent 68%);
    }
    .dark .xm-drift { background: radial-gradient(ellipse at 50% 100%, rgba(186,214,255,.14), transparent 68%); }

    .xm-flake {
      position: absolute; top: 0; border-radius: 50%;
      background: var(--xm-flake); box-shadow: var(--xm-flake-shadow);
      will-change: transform;
      animation: xm-fall 14s linear infinite;
    }

    .xm-lights { position: absolute; top: 0; left: 0; right: 0; height: 44px; }
    .xm-wire { position: absolute; inset: 0; width: 100%; height: 100%; color: var(--xm-wire); overflow: visible; }
    .xm-bulb {
      position: absolute; width: 8px; height: 11px; margin-left: -4px;
      border-radius: 50% 50% 55% 55%;
      background: var(--c);
      box-shadow: 0 0 8px 2px color-mix(in srgb, var(--c) 60%, transparent);
      animation: xm-twinkle 2.6s ease-in-out infinite;
    }

    .xm-tree { flex-shrink: 0; filter: drop-shadow(0 0 12px rgba(34,197,94,.45)); }
    .xm-star { transform-box: fill-box; transform-origin: center; animation: xm-star 2.8s ease-in-out infinite;
      filter: drop-shadow(0 0 3px rgba(253,224,71,.9)); }
    .xm-orn { animation: xm-twinkle 2.2s ease-in-out infinite; }
    .xm-orn:nth-child(2n) { animation-delay: -.7s; }
    .xm-orn:nth-child(3n) { animation-delay: -1.4s; }

    .xm-title { color: #b91c1c; }
    .dark .xm-title { color: #fca5a5; text-shadow: 0 0 22px rgba(248,113,113,.28); }
    .xm-subtitle { color: #166534; }
    .dark .xm-subtitle { color: rgba(134,239,172,.8); }

    /* Composer gets a festive red-and-green glow while in season */
    .xm-active .new-ui-composer-card { position: relative; z-index: 1; box-shadow: 0 0 0 1px rgba(220,38,38,.2), 0 0 30px -8px rgba(22,163,74,.45); }
    .xm-active .new-ui-composer-card:focus-within { box-shadow: 0 0 0 1px rgba(220,38,38,.45), 0 0 36px -6px rgba(22,163,74,.6); }

    @keyframes xm-fall {
      from { transform: translate3d(0, -20px, 0); }
      to   { transform: translate3d(var(--xm-drift, 0px), 105vh, 0); }
    }
    @keyframes xm-twinkle { 0%,100% { opacity: 1; filter: brightness(1.15); } 50% { opacity: .5; filter: brightness(.85); } }
    @keyframes xm-star { 0%,100% { transform: scale(1) rotate(0deg); } 50% { transform: scale(1.18) rotate(8deg); } }

    @media (prefers-reduced-motion: reduce) {
      .xm-flake { display: none; }
      .xm-backdrop *, .xm-tree * { animation: none !important; }
    }
  `}</style>
);
