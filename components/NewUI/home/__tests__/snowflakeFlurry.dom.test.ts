// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLAKE_COUNT, FLURRY_ROOT_ID as ROOT_ID, releaseSnowflakeFlurry } from '@/components/NewUI/home/snowflakeFlurry';

/** jsdom has no Web Animations API, so stub `animate` and record what gets animated. */
function stubAnimate() {
  const animate = vi.fn(() => ({}) as Animation);
  Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true, writable: true });
  return animate;
}

function stubReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({ matches: reduce, media: query })) as unknown as typeof window.matchMedia;
}

describe('releaseSnowflakeFlurry (DOM)', () => {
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

  it('mounts a non-interactive, aria-hidden overlay of animated snowflakes on document.body', () => {
    const animate = stubAnimate();
    releaseSnowflakeFlurry({ x: 100, y: 200 });

    const root = document.getElementById(ROOT_ID);
    expect(root).not.toBeNull();
    expect(root!.parentElement).toBe(document.body);
    expect(root!.getAttribute('aria-hidden')).toBe('true');
    // Injected stylesheet keeps the overlay from ever blocking clicks.
    expect(root!.querySelector('style')?.textContent).toContain('pointer-events: none');
    expect(root!.querySelectorAll('.hdf-flake')).toHaveLength(FLAKE_COUNT);
    expect(root!.querySelectorAll('.hdf-flake svg')).toHaveLength(FLAKE_COUNT);
    expect(animate).toHaveBeenCalledTimes(FLAKE_COUNT);
  });

  it('ignores a second call while a flurry is already in progress', () => {
    const animate = stubAnimate();
    releaseSnowflakeFlurry({ x: 10, y: 10 });
    const callsAfterFirst = animate.mock.calls.length;

    releaseSnowflakeFlurry({ x: 20, y: 20 });

    expect(document.querySelectorAll(`#${ROOT_ID}`)).toHaveLength(1);
    expect(animate).toHaveBeenCalledTimes(callsAfterFirst);
  });

  it('removes the overlay once the animation has finished, and can then run again', () => {
    stubAnimate();
    releaseSnowflakeFlurry({ x: 10, y: 10 });
    expect(document.getElementById(ROOT_ID)).not.toBeNull();

    vi.advanceTimersByTime(1500);
    expect(document.getElementById(ROOT_ID)).not.toBeNull();

    vi.advanceTimersByTime(2000);
    expect(document.getElementById(ROOT_ID)).toBeNull();

    releaseSnowflakeFlurry({ x: 10, y: 10 });
    expect(document.getElementById(ROOT_ID)).not.toBeNull();
  });

  it('is a no-op under prefers-reduced-motion', () => {
    const animate = stubAnimate();
    stubReducedMotion(true);
    releaseSnowflakeFlurry({ x: 10, y: 10 });

    expect(document.getElementById(ROOT_ID)).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it('is a no-op when the Web Animations API is unavailable', () => {
    // animate is not stubbed here, so jsdom has no Element.prototype.animate
    expect('animate' in Element.prototype).toBe(false);
    expect(() => releaseSnowflakeFlurry({ x: 10, y: 10 })).not.toThrow();
    expect(document.getElementById(ROOT_ID)).toBeNull();
  });

  describe('burst origin', () => {
    /** Each flake's first keyframe is the launch point (translate of its top-left corner, scaled .2 about its centre). */
    function launchPoints(animate: ReturnType<typeof stubAnimate>) {
      return animate.mock.calls.map((c) => {
        const [frames] = c as unknown as [Array<{ transform?: string }>];
        const [x, y] = frames[0].transform!.match(/-?\d+(\.\d+)?(?=px)/g)!.map(Number);
        return { x, y };
      });
    }
    const centreOf = (pt: { x: number; y: number }, el: HTMLElement) => ({
      x: pt.x + parseFloat(el.style.width) / 2,
      y: pt.y + parseFloat(el.style.height) / 2,
    });

    it('starts from the centre of the composer card when there is one', () => {
      const animate = stubAnimate();
      const card = document.createElement('div');
      card.className = 'new-ui-composer-card';
      card.getBoundingClientRect = () => ({ left: 100, top: 400, width: 200, height: 100 }) as DOMRect;
      document.body.appendChild(card);

      releaseSnowflakeFlurry();

      const flakes = [...document.querySelectorAll<HTMLElement>('.hdf-flake')];
      launchPoints(animate).forEach((pt, i) => {
        const o = centreOf(pt, flakes[i]);
        expect(o.x).toBeCloseTo(200, 1);
        expect(o.y).toBeCloseTo(450, 1);
      });
    });

    it('falls back to lower-middle of the screen without a composer card', () => {
      const animate = stubAnimate();

      releaseSnowflakeFlurry();

      const flakes = [...document.querySelectorAll<HTMLElement>('.hdf-flake')];
      const o = centreOf(launchPoints(animate)[0], flakes[0]);
      expect(o.x).toBeCloseTo(window.innerWidth / 2, 1);
      expect(o.y).toBeCloseTo(window.innerHeight * 0.6, 1);
    });
  });
});
