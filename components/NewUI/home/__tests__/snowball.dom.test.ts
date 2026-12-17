// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { releaseSnowball } from '@/components/NewUI/home/snowball';

const ROOT_ID = 'xm-snowball';

/** jsdom has no Web Animations API, so stub `animate` and record what gets animated. */
function stubAnimate() {
  const animate = vi.fn(() => ({}) as Animation);
  Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true, writable: true });
  return animate;
}

function stubReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({ matches: reduce, media: query })) as unknown as typeof window.matchMedia;
}

describe('releaseSnowball (DOM)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
    stubReducedMotion(false);
  });

  afterEach(() => {
    document.getElementById(ROOT_ID)?.remove();
    // @ts-expect-error - remove the stub so other tests see jsdom's real (missing) animate
    delete Element.prototype.animate;
    vi.useRealTimers();
  });

  it('mounts a non-interactive, aria-hidden overlay on document.body and starts the animations', () => {
    const animate = stubAnimate();
    releaseSnowball({ x: 100, y: 200 });

    const root = document.getElementById(ROOT_ID);
    expect(root).not.toBeNull();
    expect(root!.parentElement).toBe(document.body);
    expect(root!.getAttribute('aria-hidden')).toBe('true');
    // Injected stylesheet keeps the overlay from ever blocking clicks.
    expect(root!.querySelector('style')?.textContent).toContain('pointer-events: none');
    // veil + streak + splat + 3 drips + 14 chunks + ball (outer + inner)
    expect(animate).toHaveBeenCalledTimes(1 + 1 + 1 + 3 + 14 + 2);
    expect(root!.querySelector('.xsb-splat svg')).not.toBeNull();
  });

  it('ignores a second call while a throw is already in progress', () => {
    const animate = stubAnimate();
    releaseSnowball({ x: 10, y: 10 });
    const callsAfterFirst = animate.mock.calls.length;

    releaseSnowball({ x: 20, y: 20 });

    expect(document.querySelectorAll(`#${ROOT_ID}`)).toHaveLength(1);
    expect(animate).toHaveBeenCalledTimes(callsAfterFirst);
  });

  it('removes the overlay once the animation has finished, and can then run again', () => {
    stubAnimate();
    releaseSnowball({ x: 10, y: 10 });
    expect(document.getElementById(ROOT_ID)).not.toBeNull();

    // Still there partway through (throw 420ms + hold 220ms + slide 1300ms = 1940ms).
    vi.advanceTimersByTime(1500);
    expect(document.getElementById(ROOT_ID)).not.toBeNull();

    vi.advanceTimersByTime(1000);
    expect(document.getElementById(ROOT_ID)).toBeNull();

    releaseSnowball({ x: 10, y: 10 });
    expect(document.getElementById(ROOT_ID)).not.toBeNull();
  });

  it('is a no-op under prefers-reduced-motion', () => {
    const animate = stubAnimate();
    stubReducedMotion(true);
    releaseSnowball({ x: 10, y: 10 });

    expect(document.getElementById(ROOT_ID)).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it('is a no-op when the Web Animations API is unavailable', () => {
    // animate is not stubbed here, so jsdom has no Element.prototype.animate
    expect('animate' in Element.prototype).toBe(false);
    expect(() => releaseSnowball({ x: 10, y: 10 })).not.toThrow();
    expect(document.getElementById(ROOT_ID)).toBeNull();
  });

  describe('throw origin', () => {
    /** Where the ball starts, recovered from the first keyframe of its 420ms flight (translate of its top-left corner). */
    function throwOrigin(animate: ReturnType<typeof stubAnimate>) {
      const flight = animate.mock.calls
        .map((c) => c as unknown as [Array<{ transform?: string }>, KeyframeAnimationOptions])
        .find(([frames, opts]) => opts.duration === 420 && frames.length === 4)!;
      const [x, y] = flight[0][0].transform!.match(/-?\d+(\.\d+)?(?=px)/g)!.map(Number);
      const ballSize = Math.min(340, Math.max(150, Math.min(window.innerWidth, window.innerHeight) * 0.36));
      return { x: x + ballSize / 2, y: y + ballSize / 2 };
    }

    it('starts from the centre of the composer card when there is one', () => {
      const animate = stubAnimate();
      const card = document.createElement('div');
      card.className = 'new-ui-composer-card';
      card.getBoundingClientRect = () => ({ left: 100, top: 400, width: 200, height: 100 }) as DOMRect;
      document.body.appendChild(card);

      releaseSnowball();

      const o = throwOrigin(animate);
      expect(o.x).toBeCloseTo(200, 1);
      expect(o.y).toBeCloseTo(450, 1);
    });

    it('falls back to lower-middle of the screen without a composer card', () => {
      const animate = stubAnimate();

      releaseSnowball();

      const o = throwOrigin(animate);
      expect(o.x).toBeCloseTo(window.innerWidth / 2, 1);
      expect(o.y).toBeCloseTo(window.innerHeight * 0.6, 1);
    });
  });
});
