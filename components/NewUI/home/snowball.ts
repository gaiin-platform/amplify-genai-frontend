/**
 * releaseSnowball — Christmas send transition.
 *
 * A snowball is thrown from the composer straight at the screen, growing as it
 * comes in. It splats against the "glass" — snow chunks burst outward — hangs
 * for a beat, then slides down leaving a wet streak (with a few small drips
 * running alongside) and falls off the bottom of the screen.
 *
 * Mounted imperatively on document.body (not as React state) because NewHome
 * unmounts the instant the new conversation is created — the snowball has to
 * outlive it and play *over* the chat view while it mounts underneath. The
 * send itself is never delayed.
 *
 * Pure DOM/SVG + Web Animations API; no assets. pointer-events: none throughout,
 * so it never blocks the UI. No-op under prefers-reduced-motion.
 */

const ROOT_ID = 'xm-snowball';

const THROW_MS = 420; // composer -> screen
const SQUASH_MS = 90; // the splat flattening against the glass
const HOLD_MS = 220; // splat hangs before gravity takes it (includes the squash)
const SLIDE_MS = 1300; // slide down and off the bottom
const AFTER_IMPACT_MS = HOLD_MS + SLIDE_MS;
const TOTAL_MS = THROW_MS + AFTER_IMPACT_MS;

const STYLES = `
  #${ROOT_ID} { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; overflow: hidden; }
  /* Light theme (default): pale frost, bluish-white snow with a cool edge so it reads on a light page. */
  #${ROOT_ID} {
    --xsb-veil: radial-gradient(ellipse at var(--ox) var(--oy), rgba(244,250,255,.8) 0%, rgba(196,220,244,.92) 75%);
    --xsb-a: #ffffff;
    --xsb-b: #d6e4f5;
    --xsb-c: #b4cce8;
    --xsb-edge: rgba(90,130,180,.75);
    --xsb-speck: rgba(120,160,205,.45);
    --xsb-shadow: drop-shadow(0 6px 10px rgba(40,80,130,.35));
  }
  /* Dark theme: night frost with a soft glow. */
  .dark #${ROOT_ID} {
    --xsb-veil: radial-gradient(ellipse at var(--ox) var(--oy), rgba(18,34,64,.9) 0%, rgba(5,10,24,.96) 72%);
    --xsb-a: #ffffff;
    --xsb-b: #c4d8f0;
    --xsb-c: #c4d8f0;
    --xsb-edge: rgba(255,255,255,.55);
    --xsb-speck: rgba(150,185,225,.55);
    --xsb-shadow: drop-shadow(0 0 14px rgba(190,220,255,.55));
  }
  #${ROOT_ID} .xsb-veil { position: absolute; inset: 0; opacity: 0; background: var(--xsb-veil); }
  #${ROOT_ID} .xsb-abs { position: absolute; left: 0; top: 0; will-change: transform, opacity; }
  #${ROOT_ID} .xsb-ball {
    width: 100%; height: 100%; border-radius: 50%;
    background:
      radial-gradient(circle at 62% 66%, var(--xsb-speck) 0 5%, transparent 6%),
      radial-gradient(circle at 30% 70%, var(--xsb-speck) 0 3.5%, transparent 4.5%),
      radial-gradient(circle at 72% 30%, var(--xsb-speck) 0 3%, transparent 4%),
      radial-gradient(circle at 35% 30%, var(--xsb-a) 0%, #f3f8ff 38%, var(--xsb-b) 78%, #a9c2e0 100%);
    border: 2px solid var(--xsb-edge);
    filter: var(--xsb-shadow);
  }
  #${ROOT_ID} .xsb-splat { transform-origin: 50% 28%; filter: var(--xsb-shadow); }
  #${ROOT_ID} .xsb-splat svg { display: block; width: 100%; height: 100%; overflow: visible; }
  #${ROOT_ID} .xsb-streak {
    transform-origin: 50% 0; border-radius: 999px;
    background: linear-gradient(to bottom, var(--xsb-b), var(--xsb-a));
    border: 1.5px solid var(--xsb-edge);
  }
  #${ROOT_ID} .xsb-drip {
    transform-origin: 50% 0; border-radius: 50% 50% 50% 50% / 62% 62% 38% 38%;
    background: linear-gradient(to bottom, var(--xsb-a), var(--xsb-c));
    border: 1px solid var(--xsb-edge);
    filter: var(--xsb-shadow);
  }
  #${ROOT_ID} .xsb-chunk {
    border-radius: 50%;
    background: radial-gradient(circle at 35% 30%, var(--xsb-a) 0%, var(--xsb-c) 100%);
    border: 1px solid var(--xsb-edge);
    filter: var(--xsb-shadow);
  }
`;

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Default throw point: centre of the landing composer, else lower-middle of the screen. */
const defaultOrigin = (): { x: number; y: number } => {
  const card = document.querySelector('.new-ui-composer-card');
  if (card) {
    const r = card.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight * 0.6 };
};

/** An irregular splat: alternating long/short lobes smoothed into a blob, plus a few satellite drops. */
export const splatSvg = (): string => {
  const n = 14;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    // Jittered angles and widely varying lobe lengths so no two splats (or sides) match; a touch wider than tall.
    const a = ((i + rand(-0.3, 0.3)) / n) * Math.PI * 2;
    const r = 92 * (i % 2 === 0 ? rand(0.6, 1) : rand(0.3, 0.6));
    pts.push([100 + Math.cos(a) * r * 1.1, 100 + Math.sin(a) * r]);
  }
  const mid = (p: [number, number], q: [number, number]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const f = (v: number) => v.toFixed(1);
  const start = mid(pts[n - 1], pts[0]);
  let d = `M${f(start[0])} ${f(start[1])}`;
  for (let i = 0; i < n; i++) {
    const m = mid(pts[i], pts[(i + 1) % n]);
    d += ` Q${f(pts[i][0])} ${f(pts[i][1])} ${f(m[0])} ${f(m[1])}`;
  }
  d += 'Z';

  let satellites = '';
  for (let i = 0; i < 5; i++) {
    const a = rand(0, Math.PI * 2);
    const dist = rand(104, 128);
    satellites += `<circle cx="${f(100 + Math.cos(a) * dist)}" cy="${f(100 + Math.sin(a) * dist)}" r="${f(rand(3.5, 8))}"/>`;
  }
  let specks = '';
  for (let i = 0; i < 9; i++) {
    const a = rand(0, Math.PI * 2);
    const dist = rand(0, 52);
    specks += `<circle cx="${f(100 + Math.cos(a) * dist)}" cy="${f(100 + Math.sin(a) * dist)}" r="${f(rand(1.6, 4.5))}"/>`;
  }

  return `<svg viewBox="0 0 200 200" aria-hidden="true">
    <defs>
      <radialGradient id="xsb-grad" cx="45%" cy="38%" r="70%">
        <stop offset="0" style="stop-color:var(--xsb-a)"/>
        <stop offset="1" style="stop-color:var(--xsb-b)"/>
      </radialGradient>
    </defs>
    <g fill="url(#xsb-grad)" stroke="var(--xsb-edge)" stroke-width="2">
      <path d="${d}"/>${satellites}
    </g>
    <g fill="var(--xsb-speck)">${specks}</g>
  </svg>`;
};

/** @param origin where the snowball is thrown from (default: the landing composer) */
export function releaseSnowball(origin?: { x: number; y: number }): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  if (document.getElementById(ROOT_ID)) return; // already mid-throw
  if (typeof Element === 'undefined' || !('animate' in Element.prototype)) return;

  const { x: sx, y: sy } = origin ?? defaultOrigin();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const vmin = Math.min(vw, vh);

  // Where it hits: upper-middle of the screen, a little different every time.
  const tx = vw * rand(0.4, 0.6);
  const ty = vh * rand(0.26, 0.42);
  const ballSize = clamp(vmin * 0.36, 150, 340); // size when it reaches the glass
  const splatSize = ballSize * 1.55;
  const dist = vh - ty + splatSize * 0.45; // far enough to leave the bottom of the screen

  const root = document.createElement('div');
  root.id = ROOT_ID;
  root.setAttribute('aria-hidden', 'true');
  root.style.setProperty('--ox', `${tx}px`);
  root.style.setProperty('--oy', `${ty}px`);

  const style = document.createElement('style');
  style.textContent = STYLES;
  root.appendChild(style);

  // A frost flash at the point of impact: covers the chat view mounting underneath, then clears.
  const veil = document.createElement('div');
  veil.className = 'xsb-veil';
  root.appendChild(veil);
  document.body.appendChild(root);
  veil.animate(
    [
      { opacity: 0 },
      { opacity: 0, offset: THROW_MS / TOTAL_MS },
      { opacity: 0.4, offset: (THROW_MS + SQUASH_MS) / TOTAL_MS },
      { opacity: 0.4, offset: (THROW_MS + HOLD_MS + SLIDE_MS * 0.3) / TOTAL_MS },
      { opacity: 0 },
    ],
    { duration: TOTAL_MS, fill: 'forwards' },
  );

  // Everything that appears at impact starts invisible and only shows once its animation begins
  // (fill: forwards, no backwards fill), so nothing flashes up during the throw.
  const placed = (cls: string, w: number, h: number): HTMLDivElement => {
    const el = document.createElement('div');
    el.className = `xsb-abs ${cls}`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el.style.opacity = '0';
    root.appendChild(el);
    return el;
  };
  const gravity = 'cubic-bezier(.55,0,.9,.55)';

  // Wet streak left behind by the sliding splat.
  const streakW = splatSize * 0.14;
  const streak = placed('xsb-streak', streakW, dist);
  streak.style.left = `${tx - streakW / 2}px`;
  streak.style.top = `${ty}px`;
  streak.animate(
    [
      { transform: 'scaleY(0)', opacity: 0.85, offset: 0 },
      { transform: 'scaleY(0)', opacity: 0.85, offset: HOLD_MS / AFTER_IMPACT_MS, easing: gravity },
      { transform: 'scaleY(1)', opacity: 0.8, offset: 0.9 },
      { transform: 'scaleY(1)', opacity: 0 },
    ],
    { delay: THROW_MS, duration: AFTER_IMPACT_MS, fill: 'forwards' },
  );

  // The splat: squashes flat on impact, hangs, then slides down stretching as it goes.
  const splat = placed('xsb-splat', splatSize, splatSize);
  splat.style.left = `${tx - splatSize / 2}px`;
  splat.style.top = `${ty - splatSize / 2}px`;
  splat.innerHTML = splatSvg();
  splat.animate(
    [
      { transform: 'translateY(0) scale(1.45,.68)', opacity: 1, offset: 0, easing: 'cubic-bezier(.2,1.4,.4,1)' },
      { transform: 'translateY(0) scale(1,1)', opacity: 1, offset: SQUASH_MS / AFTER_IMPACT_MS },
      { transform: 'translateY(0) scale(1,1)', opacity: 1, offset: HOLD_MS / AFTER_IMPACT_MS, easing: gravity },
      { transform: `translateY(${dist}px) scale(.92,1.5)`, opacity: 1, offset: 0.9 },
      { transform: `translateY(${dist * 1.05}px) scale(.9,1.55)`, opacity: 0 },
    ],
    { delay: THROW_MS, duration: AFTER_IMPACT_MS, fill: 'forwards' },
  );

  // A few small drips that run down at their own pace.
  for (let k = 0; k < 3; k++) {
    const size = rand(14, 26);
    const dx = (k - 1) * splatSize * rand(0.2, 0.3) + rand(-12, 12);
    const startY = ty + splatSize * rand(0.12, 0.28);
    const run = vh - startY + 80;
    const drip = placed('xsb-drip', size, size * 1.25);
    drip.style.left = `${tx + dx - size / 2}px`;
    drip.style.top = `${startY}px`;
    drip.animate(
      [
        { transform: 'translateY(0) scale(1,1)', opacity: 1, offset: 0 },
        { transform: `translateY(${run * 0.8}px) scale(.8,2.4)`, opacity: 1, offset: 0.85 },
        { transform: `translateY(${run}px) scale(.7,2.8)`, opacity: 0 },
      ],
      { delay: THROW_MS + SQUASH_MS + rand(120, 360), duration: rand(900, 1200), easing: gravity, fill: 'forwards' },
    );
  }

  // Chunks of snow thrown outward by the impact, then pulled down by gravity.
  for (let k = 0; k < 14; k++) {
    const size = rand(8, 22);
    const a = rand(0, Math.PI * 2);
    const reach = rand(0.5, 1.1) * splatSize;
    const ex = tx + Math.cos(a) * reach;
    const ey = ty + Math.sin(a) * reach * 0.8;
    const chunk = placed('xsb-chunk', size, size);
    chunk.animate(
      [
        { transform: `translate(${tx - size / 2}px, ${ty - size / 2}px) scale(.5)`, opacity: 1, offset: 0, easing: 'cubic-bezier(.1,.7,.3,1)' },
        { transform: `translate(${ex - size / 2}px, ${ey - size / 2}px) scale(1)`, opacity: 1, offset: 0.35, easing: 'cubic-bezier(.5,0,1,.6)' },
        { transform: `translate(${ex * 1.04 - size / 2}px, ${ey + rand(180, 380) - size / 2}px) scale(.8)`, opacity: 0 },
      ],
      { delay: THROW_MS, duration: rand(700, 1000), fill: 'forwards' },
    );
  }

  // The snowball itself. The outer element carries it along its (slightly arced) path; the inner
  // one grows from far away to full size, slowly at first and fast at the end — like it is coming
  // straight at you.
  const outer = document.createElement('div');
  outer.className = 'xsb-abs';
  outer.style.width = `${ballSize}px`;
  outer.style.height = `${ballSize}px`;
  const inner = document.createElement('div');
  inner.className = 'xsb-ball';
  outer.appendChild(inner);
  root.appendChild(outer);
  const arc = rand(60, 120);
  const at = (x: number, y: number) => `translate(${x - ballSize / 2}px, ${y - ballSize / 2}px)`;
  outer.animate(
    [
      { transform: at(sx, sy), opacity: 1, offset: 0, easing: 'cubic-bezier(.3,.1,.6,1)' },
      { transform: at((sx + tx) / 2, (sy + ty) / 2 - arc), opacity: 1, offset: 0.5, easing: 'cubic-bezier(.4,0,.9,.7)' },
      { transform: at(tx, ty), opacity: 1, offset: 0.97 },
      { transform: at(tx, ty), opacity: 0 },
    ],
    { duration: THROW_MS, fill: 'forwards' },
  );
  inner.animate(
    [
      { transform: 'scale(.07) rotate(0deg)', easing: 'cubic-bezier(.55,0,1,.7)' },
      { transform: 'scale(1) rotate(200deg)' },
    ],
    { duration: THROW_MS, fill: 'forwards' },
  );

  window.setTimeout(() => root.remove(), TOTAL_MS + 300);
}
