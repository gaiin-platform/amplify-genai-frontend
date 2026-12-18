/**
 * HolidaysHero — seasonal (winter holidays) replacement for the NewHome greeting.
 *
 * Deliberately generic and religion-agnostic: a snowflake mark, a minimal
 * "Happy Holidays" headline, falling snow, a swag of string lights across the
 * top and a soft snow drift along the bottom. Everything is pure SVG/CSS (no
 * assets, no network), pointer-events are disabled on decorations so the
 * composer stays usable, and all motion is disabled under prefers-reduced-motion.
 */
import React from 'react';
import { SNOWFLAKE_ARM, SNOWFLAKE_ARM_ANGLES } from '@/components/NewUI/home/snowflakeFlurry';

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
const BULB_COLORS = ['#60a5fa', '#fbbf24', '#e0f2fe', '#a78bfa'];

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
  <div className="hd-lights">
    <svg className="hd-wire" viewBox="0 0 1000 44" preserveAspectRatio="none">
      <path d={WIRE_PATH} fill="none" stroke="currentColor" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
    </svg>
    {BULBS.map((b, i) => (
      <span
        key={i}
        className="hd-bulb"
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
        className="hd-flake"
        style={
          {
            left: `${f.left}%`,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDuration: `${f.duration}s`,
            animationDelay: `${f.delay}s`,
            '--hd-drift': `${f.drift}px`,
          } as React.CSSProperties
        }
      />
    ))}
  </>
);

const SnowflakeMark = ({ size = 46 }: { size?: number }) => (
  <svg
    className="hd-mark"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    role="img"
    aria-label="Snowflake"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.15"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {SNOWFLAKE_ARM_ANGLES.map((deg) => (
      <path key={deg} d={SNOWFLAKE_ARM} transform={`rotate(${deg} 12 12)`} />
    ))}
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

/** Absolutely-positioned decorations that fill the landing pane. */
export const HolidaysBackdrop = () => (
  <div className="hd-backdrop" aria-hidden="true">
    <HolidaysStyles />
    <div className="hd-glow" />
    <div className="hd-drift" />
    <Snowfall />
    <StringLights />
  </div>
);

/** Snowflake + minimal headline, drop-in replacement for the default greeting row. */
export const HolidaysGreeting = () => (
  <div className="flex flex-col items-center mb-8 relative z-[1]">
    <div className="flex items-center gap-3 justify-center">
      <SnowflakeMark />
      <h1
        className="hd-title text-[40px] leading-none text-center tracking-[-0.01em]"
        style={{ fontFamily: '"Newsreader", "Georgia", serif', fontWeight: 400 }}
      >
        Happy Holidays
      </h1>
    </div>
  </div>
);

const HolidaysStyles = () => (
  <style>{`
    /* Theme-aware decoration colours. Light is the default; .dark (set on <html>) overrides. */
    .hd-backdrop {
      position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: 0;
      --hd-flake: #8fb4e3;
      --hd-flake-shadow: 0 0 0 .5px rgba(255,255,255,.9);
      --hd-wire: rgba(30, 50, 80, .4);
    }
    .dark .hd-backdrop {
      --hd-flake: #ffffff;
      --hd-flake-shadow: 0 0 6px rgba(190,220,255,.7);
      --hd-wire: rgba(255, 255, 255, .22);
    }

    /* Cool blue + warm gold glow from the top corners, like light spilling off the string lights. */
    .hd-glow {
      position: absolute; inset: 0;
      background:
        radial-gradient(ellipse at 12% 0%, rgba(96,165,250,.14), transparent 48%),
        radial-gradient(ellipse at 88% 0%, rgba(251,191,36,.12), transparent 48%);
    }
    .dark .hd-glow {
      background:
        radial-gradient(ellipse at 12% 0%, rgba(96,165,250,.18), transparent 50%),
        radial-gradient(ellipse at 88% 0%, rgba(251,191,36,.12), transparent 50%);
    }

    .hd-drift {
      position: absolute; left: -10%; right: -10%; bottom: -70px; height: 150px;
      background: radial-gradient(ellipse at 50% 100%, rgba(148,190,235,.32), transparent 68%);
    }
    .dark .hd-drift { background: radial-gradient(ellipse at 50% 100%, rgba(186,214,255,.14), transparent 68%); }

    .hd-flake {
      position: absolute; top: 0; border-radius: 50%;
      background: var(--hd-flake); box-shadow: var(--hd-flake-shadow);
      will-change: transform;
      animation: hd-fall 14s linear infinite;
    }

    .hd-lights { position: absolute; top: 0; left: 0; right: 0; height: 44px; }
    .hd-wire { position: absolute; inset: 0; width: 100%; height: 100%; color: var(--hd-wire); overflow: visible; }
    .hd-bulb {
      position: absolute; width: 8px; height: 11px; margin-left: -4px;
      border-radius: 50% 50% 55% 55%;
      background: var(--c);
      box-shadow: 0 0 8px 2px color-mix(in srgb, var(--c) 60%, transparent);
      animation: hd-twinkle 2.6s ease-in-out infinite;
    }

    .hd-mark { flex-shrink: 0; color: #2563eb; animation: hd-spin 60s linear infinite; }
    .dark .hd-mark { color: #bfdbfe; }

    .hd-title { color: #1e40af; }
    .dark .hd-title { color: #dbeafe; text-shadow: 0 0 22px rgba(147,197,253,.3); }

    /* Composer gets a soft icy glow while in season */
    .hd-active .new-ui-composer-card { position: relative; z-index: 1; box-shadow: 0 0 0 1px rgba(59,130,246,.2), 0 0 30px -8px rgba(96,165,250,.45); }
    .hd-active .new-ui-composer-card:focus-within { box-shadow: 0 0 0 1px rgba(59,130,246,.45), 0 0 36px -6px rgba(96,165,250,.6); }

    @keyframes hd-fall {
      from { transform: translate3d(0, -20px, 0); }
      to   { transform: translate3d(var(--hd-drift, 0px), 105vh, 0); }
    }
    @keyframes hd-twinkle { 0%,100% { opacity: 1; filter: brightness(1.15); } 50% { opacity: .5; filter: brightness(.85); } }
    @keyframes hd-spin { to { transform: rotate(360deg); } }

    @media (prefers-reduced-motion: reduce) {
      .hd-flake { display: none; }
      .hd-backdrop *, .hd-mark { animation: none !important; }
    }
  `}</style>
);
