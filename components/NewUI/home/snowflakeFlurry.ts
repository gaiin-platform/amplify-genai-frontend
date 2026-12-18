/**
 * releaseSnowflakeFlurry — winter-holidays send transition.
 *
 * A burst of snowflakes puffs out of the composer, swirls outward and then
 * drifts down and fades, like a gentle flurry. Nothing covers the screen.
 *
 * Mounted imperatively on document.body (not as React state) because NewHome
 * unmounts the instant the new conversation is created — the flurry has to
 * outlive it and play *over* the chat view while it mounts underneath. The send
 * itself is never delayed.
 *
 * Pure DOM/SVG + Web Animations API; no assets. pointer-events: none throughout,
 * so it never blocks the UI. No-op under prefers-reduced-motion.
 */

export const FLURRY_ROOT_ID = 'hd-flurry';

export const FLAKE_COUNT = 56;
const MIN_MS = 1700;
const MAX_MS = 2700;
const TOTAL_MS = MAX_MS + 200; // longest flake incl. its stagger

const STYLES = `
  #${FLURRY_ROOT_ID} { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; overflow: hidden;
    --hdf-color: #6f9fd8; --hdf-glow: rgba(255,255,255,.9); }
  .dark #${FLURRY_ROOT_ID} { --hdf-color: #ffffff; --hdf-glow: rgba(190,220,255,.85); }
  #${FLURRY_ROOT_ID} .hdf-flake { position: absolute; left: 0; top: 0; opacity: 0; color: var(--hdf-color);
    will-change: transform, opacity; filter: drop-shadow(0 0 3px var(--hdf-glow)); }
  #${FLURRY_ROOT_ID} .hdf-flake svg { display: block; width: 100%; height: 100%; }
`;

const rand = (min: number, max: number) => min + Math.random() * (max - min);

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Default launch point: centre of the landing composer, else lower-middle of the screen. */
const defaultOrigin = (): { x: number; y: number } => {
  const card = document.querySelector('.new-ui-composer-card');
  if (card) {
    const r = card.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight * 0.6 };
};

/**
 * One arm of the snowflake, pointing up from the centre of a 24x24 box: a spine with two pairs of
 * side branches. The flake is this arm repeated six times, 60 degrees apart, so it is symmetric by
 * construction and the hero mark and the send flurry share the exact same shape.
 */
export const SNOWFLAKE_ARM = 'M12 12V2.2M12 5.2 9.5 2.9M12 5.2l2.5-2.3M12 8.2 10.5 6.9M12 8.2l1.5-1.3';
export const SNOWFLAKE_ARM_ANGLES = [0, 60, 120, 180, 240, 300] as const;

/** A six-armed snowflake; `currentColor` so it follows the theme. */
export const snowflakeSvg = (): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
    ${SNOWFLAKE_ARM_ANGLES.map((deg) => `<path d="${SNOWFLAKE_ARM}" transform="rotate(${deg} 12 12)"/>`).join('')}
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>
  </svg>`;

/** @param origin where the flurry bursts from (default: the landing composer) */
export function releaseSnowflakeFlurry(origin?: { x: number; y: number }): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  if (document.getElementById(FLURRY_ROOT_ID)) return; // already in progress
  if (typeof Element === 'undefined' || !('animate' in Element.prototype)) return;

  const { x: sx, y: sy } = origin ?? defaultOrigin();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const root = document.createElement('div');
  root.id = FLURRY_ROOT_ID;
  root.setAttribute('aria-hidden', 'true');

  const style = document.createElement('style');
  style.textContent = STYLES;
  root.appendChild(style);
  document.body.appendChild(root);

  for (let i = 0; i < FLAKE_COUNT; i++) {
    const size = rand(12, 34);
    const el = document.createElement('div');
    el.className = 'hdf-flake';
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
    el.innerHTML = snowflakeSvg();
    root.appendChild(el);

    // Puff out of the composer in a wide fan (biased upward), then settle into a slow fall.
    const angle = rand(-Math.PI * 0.95, -Math.PI * 0.05);
    const reach = rand(0.15, 0.6) * Math.min(vw, 900);
    const px = sx + Math.cos(angle) * reach + rand(-40, 40);
    const py = sy + Math.sin(angle) * reach * 0.7;
    const ex = px + rand(-120, 120);
    const ey = Math.min(vh + 40, py + rand(0.35, 0.8) * vh);
    const spin = rand(-260, 260);
    const at = (x: number, y: number, s: number, r: number) =>
      `translate(${x - size / 2}px, ${y - size / 2}px) scale(${s}) rotate(${r}deg)`;
    const peak = rand(0.6, 0.95);

    el.animate(
      [
        { transform: at(sx, sy, 0.2, 0), opacity: 0, offset: 0, easing: 'cubic-bezier(.15,.8,.3,1)' },
        { transform: at(px, py, 1, spin * 0.35), opacity: peak, offset: 0.3, easing: 'cubic-bezier(.4,.1,.7,1)' },
        { transform: at(ex, ey, 0.9, spin), opacity: peak, offset: 0.78 },
        { transform: at(ex + rand(-30, 30), ey + 30, 0.8, spin * 1.1), opacity: 0 },
      ],
      { delay: rand(0, 200), duration: rand(MIN_MS, MAX_MS), fill: 'forwards' },
    );
  }

  window.setTimeout(() => root.remove(), TOTAL_MS + 200);
}
