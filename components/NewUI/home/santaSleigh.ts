/**
 * releaseSantaSleigh — Christmas send transition.
 *
 * Santa's sleigh and reindeer fly across the screen, climbing into the sky. Snow
 * streams from the back of the sleigh and flies back across the screen until it
 * is entirely snowed over; after a beat the whole lot fades away together,
 * revealing the chat view.
 *
 * Mounted imperatively on document.body (not as React state) because NewHome
 * unmounts the instant the new conversation is created — the sleigh has to
 * outlive it and play *over* the chat view while it mounts underneath. The
 * send itself is never delayed.
 *
 * Pure DOM + Web Animations API; no assets. pointer-events: none throughout, so
 * it never blocks the UI. No-op under prefers-reduced-motion.
 */

const ROOT_ID = 'xm-santa-sleigh';

const SANTA_MS = 1400;
/** The snow he sheds builds up behind him, covers the whole screen, holds, then clears together. */
const TRAIL_TRAVEL_MS = 600; // a flake's flight from the sleigh to its spot on screen
const TRAIL_HOLD_MS = 100; // how long the whole screen stays snowed over
const TRAIL_FADE_MS = 500; // everything clearing
const TRAIL_CLEAR_AT_MS = SANTA_MS + TRAIL_TRAVEL_MS + TRAIL_HOLD_MS; // from the start of the flight

const reindeer = (cx: number, redNose: boolean) => `
  <g class="xms-deer" fill="currentColor" stroke="currentColor" stroke-linecap="round">
    <path d="M${cx - 14} 41 Q${cx - 20} 38 ${cx - 19} 34" fill="none" stroke-width="2.4"/>
    <ellipse cx="${cx}" cy="44" rx="14" ry="7" stroke="none"/>
    <path d="M${cx + 9} 41 L${cx + 19} 29" stroke-width="5"/>
    <ellipse cx="${cx + 22}" cy="28.5" rx="5.5" ry="3.4" transform="rotate(20 ${cx + 22} 28.5)" stroke="none"/>
    <path d="M${cx + 20} 25 L${cx + 17} 14 M${cx + 18.3} 19.5 L${cx + 23} 15.5 M${cx + 22} 25 L${cx + 27} 15 M${cx + 25} 20 L${cx + 30} 18" fill="none" stroke-width="1.6"/>
    <path d="M${cx + 9} 49 L${cx + 18} 59 M${cx + 5} 50 L${cx + 9} 62 M${cx - 9} 49 L${cx - 19} 58 M${cx - 5} 50 L${cx - 12} 62" fill="none" stroke-width="2.4"/>
    ${redNose ? `<circle cx="${cx + 27}" cy="30" r="3.6" fill="#ef4444" fill-opacity=".35" stroke="none"/><circle cx="${cx + 27}" cy="30" r="1.9" fill="#ef4444" stroke="none"/>` : `<circle cx="${cx + 27}" cy="30" r="1.7" stroke="none"/>`}
  </g>`;

/** Santa, his sleigh and two reindeer, facing right. Deer use currentColor; everything else is fixed. */
const SANTA_VB = { w: 260, h: 72 };
const SANTA_SVG = `<svg viewBox="0 -6 ${SANTA_VB.w} ${SANTA_VB.h}" aria-hidden="true">
  <g class="xms-sparks" fill="#fde047">
    <circle cx="2" cy="40" r="1.3"/><circle cx="-10" cy="47" r="1.7"/><circle cx="-24" cy="37" r="1.2"/>
    <circle cx="-38" cy="49" r="1.5"/><circle cx="-54" cy="41" r="1.3"/><circle cx="-70" cy="48" r="1.1"/>
  </g>
  <path d="M201 45 L174 45 M146 45 L100 40" stroke="#fbbf24" stroke-width="1.2" fill="none"/>
  ${reindeer(160, false)}
  ${reindeer(215, true)}
  <path d="M18 33 Q13 12 27 13 Q41 12 36 33 Z" fill="#92400e"/>
  <rect x="22" y="3" width="10" height="9" rx="1.2" fill="#22c55e"/>
  <path d="M27 3 v9 M22 7.5 h10" stroke="#fde047" stroke-width="1.4"/>
  <ellipse cx="56" cy="27" rx="11" ry="10" fill="#ef4444"/>
  <path d="M60 24 L74 31" stroke="#ef4444" stroke-width="5" stroke-linecap="round"/>
  <circle cx="75" cy="32" r="2.6" fill="#fff"/>
  <circle cx="57" cy="13" r="6.2" fill="#fcd9b6"/>
  <path d="M51 14 Q52 27 58 28 Q64 27 63 14 Q57 19 51 14 Z" fill="#fff"/>
  <path d="M50.5 11.5 Q52 -2 66 4 L63 11.5 Z" fill="#ef4444"/>
  <rect x="49.5" y="9.5" width="15" height="3.6" rx="1.8" fill="#fff"/>
  <circle cx="67" cy="3.5" r="2.7" fill="#fff"/>
  <path d="M10 22 Q11 31 19 32 L89 32 Q97 31 101 22 L99 38 Q90 49 53 49 Q21 49 12 38 Z" fill="#dc2626"/>
  <path d="M10 22 Q11 31 19 32 L89 32 Q97 31 101 22" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>
  <path d="M4 52 Q4 58 12 58 L92 58 Q104 58 104 46 M28 48 V58 M78 47 V58" fill="none" stroke="#fbbf24" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

/**
 * Six-armed crystal, drawn with strokes so it inherits the theme colour. The stroke is a
 * constant 1.8px (non-scaling) so big flakes stay delicate instead of turning into fat blobs.
 */
const CRYSTAL_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <path vector-effect="non-scaling-stroke" d="M12 2v20M3.34 7l17.32 10M3.34 17L20.66 7"/>
  <path vector-effect="non-scaling-stroke" d="M9.5 4L12 6.5 14.5 4M9.5 20L12 17.5 14.5 20M4.2 9.6l3.4.9-.9 3.4M19.8 14.4l-3.4-.9.9-3.4M4.2 14.4l3.4-.9-.9-3.4M19.8 9.6l-3.4.9.9 3.4"/>
</svg>`;

const DOT_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor" fill-opacity=".75"/></svg>`;

const STYLES = `
  #${ROOT_ID} { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; overflow: hidden; }
  /* Light theme (default): pale frost, blue-white crystals. */
  #${ROOT_ID} {
    --xms-veil: radial-gradient(ellipse at var(--ox) var(--oy), rgba(244,250,255,.78) 0%, rgba(196,220,244,.94) 75%);
    --xms-flake: #4f86c6;
    --xms-flake-filter: drop-shadow(0 2px 3px rgba(40,80,130,.3));
    --xms-deer: #6b4423;
  }
  /* Dark theme: deep winter-night veil with glowing white flakes. */
  .dark #${ROOT_ID} {
    --xms-veil: radial-gradient(ellipse at var(--ox) var(--oy), rgba(18,34,64,.92) 0%, rgba(5,10,24,.97) 72%);
    --xms-flake: #f4f8ff;
    --xms-flake-filter: drop-shadow(0 0 5px rgba(190,220,255,.8));
    --xms-deer: #d4b08c;
  }
  #${ROOT_ID} .xms-veil { position: absolute; inset: 0; opacity: 0; background: var(--xms-veil); }
  #${ROOT_ID} .xms-flake { position: absolute; left: 0; top: 0; color: var(--xms-flake); will-change: transform, opacity; }
  #${ROOT_ID} .xms-trail { position: absolute; inset: 0; }
  /* Hundreds of flakes: skip the per-flake shadow, it is far too costly at this count. */
  #${ROOT_ID} .xms-trail svg { filter: none; }
  #${ROOT_ID} .xms-santa { position: absolute; left: 0; top: 0; color: var(--xms-deer); will-change: transform; }
  #${ROOT_ID} .xms-sparks circle { animation: xms-tw .45s ease-in-out infinite alternate; }
  #${ROOT_ID} .xms-sparks circle:nth-child(2n) { animation-delay: -.2s; }
  @keyframes xms-tw { from { opacity: .15; } to { opacity: 1; } }
  #${ROOT_ID} svg { display: block; width: 100%; height: auto; overflow: visible; filter: var(--xms-flake-filter); }
`;

const rand = (min: number, max: number) => min + Math.random() * (max - min);

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Default centre of the frost: middle of the landing composer, else lower-middle of the screen. */
const defaultOrigin = (): { x: number; y: number } => {
  const card = document.querySelector('.new-ui-composer-card');
  if (card) {
    const r = card.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight * 0.6 };
};

/** @param origin centre of the frost veil (default: the landing composer) */
export function releaseSantaSleigh(origin?: { x: number; y: number }): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  if (document.getElementById(ROOT_ID)) return; // already flying
  if (typeof Element === 'undefined' || !('animate' in Element.prototype)) return;

  const { x: ox, y: oy } = origin ?? defaultOrigin();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const root = document.createElement('div');
  root.id = ROOT_ID;
  root.setAttribute('aria-hidden', 'true');
  root.style.setProperty('--ox', `${ox}px`);
  root.style.setProperty('--oy', `${oy}px`);

  const style = document.createElement('style');
  style.textContent = STYLES;
  root.appendChild(style);

  // Frost veil: rises as the screen fills with snow, holds while it is snowed over, and lifts
  // as the snow clears.
  const veil = document.createElement('div');
  veil.className = 'xms-veil';
  root.appendChild(veil);

  document.body.appendChild(root);

  const veilMs = TRAIL_CLEAR_AT_MS + TRAIL_FADE_MS;
  veil.animate(
    [
      { opacity: 0 },
      { opacity: 0.5, offset: SANTA_MS / veilMs },
      { opacity: 0.5, offset: TRAIL_CLEAR_AT_MS / veilMs },
      { opacity: 0 },
    ],
    { duration: veilMs, easing: 'ease-in-out', fill: 'forwards' },
  );

  // Santa climbs from low-left to high-right, nose up, bobbing as the reindeer gallop.
  const w = Math.min(Math.max(vw * 0.34, 220), 420);
  const y0 = vh * 0.22;
  const santa = document.createElement('div');
  santa.className = 'xms-santa';
  santa.style.width = `${w}px`;
  const bob = document.createElement('div');
  bob.style.position = 'relative';
  bob.innerHTML = SANTA_SVG;
  // Invisible pin at the back of the sleigh. Reading its on-screen position each frame
  // keeps the trail glued to the sleigh through the flight path, tilt and bobbing.
  const tail = document.createElement('div');
  tail.style.cssText = 'position:absolute;left:2%;top:66%;width:1px;height:1px;';
  bob.appendChild(tail);
  santa.appendChild(bob);
  root.appendChild(santa);
  santa.animate(
    [
      { transform: `translate(${-w - 90}px, ${y0 + 70}px) rotate(-5deg)` },
      { transform: `translate(${vw / 2 - w / 2}px, ${y0 + 5}px) rotate(-3deg)`, offset: 0.5 },
      { transform: `translate(${vw + 40}px, ${y0 - 45}px) rotate(-6deg)` },
    ],
    { duration: SANTA_MS, easing: 'cubic-bezier(.35,.1,.55,.95)', fill: 'both' },
  );
  bob.animate(
    [
      { transform: 'translateY(0) rotate(0deg)' },
      { transform: 'translateY(-7px) rotate(-1.5deg)' },
      { transform: 'translateY(0) rotate(0deg)' },
    ],
    { duration: 520, iterations: Infinity, easing: 'ease-in-out' },
  );

  // Snow shed from the back of the sleigh. Each flake pops out of the sleigh and flies back
  // to its own spot on the screen. Spots come from a jittered grid and are only handed out
  // behind the sleigh, so the snow builds up behind him (never ahead) until every part of
  // the screen is covered. It all hangs there for TRAIL_HOLD_MS, then fades out together.
  const trail = document.createElement('div');
  trail.className = 'xms-trail';
  root.insertBefore(trail, santa); // snow sits behind the sleigh

  const cell = Math.max(64, Math.sqrt((vw * vh) / 340));
  const spots: { x: number; y: number }[] = [];
  for (let c = 0; c < Math.ceil(vw / cell); c++) {
    for (let r = 0; r < Math.ceil(vh / cell); r++) {
      spots.push({ x: (c + 0.5 + rand(-0.3, 0.3)) * cell, y: (r + 0.5 + rand(-0.3, 0.3)) * cell });
    }
  }
  const perMs = spots.length / (SANTA_MS * 0.7);

  const emitTrailFlake = (from: { x: number; y: number }, spot: { x: number; y: number }, elapsed: number) => {
    // Mostly delicate crystals, plus some small dots; each at its own see-through level.
    const crystal = Math.random() < 0.6;
    const size = crystal ? rand(cell * 0.55, cell * 1.3) : rand(14, 40);
    const peak = rand(0.55, 0.95);
    const flake = document.createElement('div');
    flake.className = 'xms-flake';
    flake.style.width = `${size}px`;
    flake.innerHTML = crystal ? CRYSTAL_SVG : DOT_SVG;
    trail.appendChild(flake);
    const sx = from.x - size / 2;
    const sy = from.y - size / 2;
    const tx = spot.x - size / 2;
    const ty = spot.y - size / 2;
    const spin = rand(-240, 240);
    // Every flake clears at (about) the same moment, however early it was shed.
    const clearIn = Math.max(TRAIL_TRAVEL_MS + 50, TRAIL_CLEAR_AT_MS - elapsed + rand(-120, 120));
    const life = clearIn + TRAIL_FADE_MS;
    const anim = flake.animate(
      [
        { transform: `translate(${sx}px, ${sy}px) scale(.25) rotate(0deg)`, opacity: 0, easing: 'cubic-bezier(.15,.8,.3,1)' },
        { transform: `translate(${tx}px, ${ty}px) scale(1) rotate(${spin}deg)`, opacity: peak, offset: TRAIL_TRAVEL_MS / life, easing: 'linear' },
        { transform: `translate(${tx - 14}px, ${ty + 18}px) scale(1.05) rotate(${spin + 20}deg)`, opacity: peak, offset: clearIn / life },
        { transform: `translate(${tx - 24}px, ${ty + 40}px) scale(.9) rotate(${spin + 40}deg)`, opacity: 0 },
      ],
      { duration: life, fill: 'forwards' },
    );
    anim.onfinish = () => flake.remove();
  };

  const MAX_PER_FRAME = 12;
  const t0 = performance.now();
  let last = t0;
  let budget = 0;
  let tailPos = { x: -9999, y: 0 };
  const tick = (now: number) => {
    const elapsed = now - t0;
    // A little past the flight so spots on the far right still get filled once he has gone.
    if (!root.isConnected || elapsed > SANTA_MS + 300 || spots.length === 0) return;
    budget = Math.min(MAX_PER_FRAME, budget + (now - last) * perMs);
    last = now;
    const r = tail.getBoundingClientRect();
    if (r.right > -40) tailPos = { x: r.left, y: r.top }; // keeps the last spot once he's off the right edge
    if (tailPos.x > -40) {
      const n = Math.floor(budget);
      budget -= n;
      for (let k = 0; k < n; k++) {
        const reachable: number[] = [];
        spots.forEach((sp, i) => {
          if (sp.x <= tailPos.x + cell * 2) reachable.push(i);
        });
        if (!reachable.length) break;
        const [spot] = spots.splice(reachable[Math.floor(Math.random() * reachable.length)], 1);
        emitTrailFlake(tailPos, spot, elapsed);
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  window.setTimeout(() => root.remove(), TRAIL_CLEAR_AT_MS + TRAIL_FADE_MS + 200 + 150);
}
