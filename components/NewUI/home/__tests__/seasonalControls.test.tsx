import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SeasonalControls } from '@/components/NewUI/home/SeasonalControls';
import { CHRISTMAS_CONTROLS, HALLOWEEN_CONTROLS, THANKSGIVING_CONTROLS } from '@/components/NewUI/home/seasonalControlsConfig';
import { isAnimationReady } from '@/components/NewUI/home/thanksgivingLottie';
import { releaseSantaSleigh } from '@/components/NewUI/home/santaSleigh';
import { ChristmasBackdrop, ChristmasGreeting } from '@/components/NewUI/home/ChristmasHero';

const store = new Map<string, string>();

describe('seasonal controls config', () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.stubGlobal('window', { dispatchEvent: () => true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the two holidays fully separate', () => {
    expect(HALLOWEEN_CONTROLS.idPrefix).not.toBe(THANKSGIVING_CONTROLS.idPrefix);
    expect(HALLOWEEN_CONTROLS.changedEvent).not.toBe(THANKSGIVING_CONTROLS.changedEvent);
  });

  it('maps "send" to each holiday\'s own transition without touching the other', () => {
    THANKSGIVING_CONTROLS.setEnabled('send', false);
    expect(THANKSGIVING_CONTROLS.getEnabled('send')).toBe(false);
    expect(THANKSGIVING_CONTROLS.getEnabled('theme')).toBe(true);
    expect(HALLOWEEN_CONTROLS.getEnabled('send')).toBe(true);

    HALLOWEEN_CONTROLS.setEnabled('theme', false);
    expect(HALLOWEEN_CONTROLS.getEnabled('theme')).toBe(false);
    expect(THANKSGIVING_CONTROLS.getEnabled('theme')).toBe(true);
  });

  it('renders the pill with the holiday title and icon', () => {
    const html = renderToStaticMarkup(<SeasonalControls config={THANKSGIVING_CONTROLS} />);
    expect(html).toContain('Thanksgiving effects');
    expect(html).toContain('🦃');
    expect(html).not.toContain('Halloween');
  });

  it('keeps Christmas separate from the other holidays', () => {
    const others = [HALLOWEEN_CONTROLS, THANKSGIVING_CONTROLS];
    others.forEach((o) => {
      expect(CHRISTMAS_CONTROLS.idPrefix).not.toBe(o.idPrefix);
      expect(CHRISTMAS_CONTROLS.changedEvent).not.toBe(o.changedEvent);
    });

    CHRISTMAS_CONTROLS.setEnabled('send', false);
    expect(CHRISTMAS_CONTROLS.getEnabled('send')).toBe(false);
    expect(CHRISTMAS_CONTROLS.getEnabled('theme')).toBe(true);
    others.forEach((o) => {
      expect(o.getEnabled('send')).toBe(true);
      expect(o.getEnabled('theme')).toBe(true);
    });
  });

  it('renders the Christmas pill with its title and icon', () => {
    const html = renderToStaticMarkup(<SeasonalControls config={CHRISTMAS_CONTROLS} />);
    expect(html).toContain('Christmas effects');
    expect(html).toContain('🎄');
    expect(html).not.toContain('Thanksgiving');
    expect(html).not.toContain('Halloween');
  });
});

describe('Christmas theme', () => {
  it('renders the backdrop with snow, lights and no external resources', () => {
    const html = renderToStaticMarkup(<ChristmasBackdrop />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('xm-flake');
    expect(html).toContain('xm-bulb');
    expect(html).not.toMatch(/@import|https?:\/\//);
  });

  it('renders an accessible greeting', () => {
    const html = renderToStaticMarkup(<ChristmasGreeting />);
    expect(html).toContain('wish list');
    expect(html).toContain('Merry Christmas');
    expect(html).toContain('aria-label="Amplify Christmas tree"');
  });

  it('Santa sleigh send transition is a safe no-op without a DOM', () => {
    expect(() => releaseSantaSleigh()).not.toThrow();
    expect(() => releaseSantaSleigh({ x: 10, y: 10 })).not.toThrow();
  });

  it('describes the send effect as Santa’s sleigh, not a snow flurry', () => {
    expect(CHRISTMAS_CONTROLS.sendLabel).toMatch(/Santa/);
    expect(CHRISTMAS_CONTROLS.settings.sendLabel).toMatch(/Santa/);
    expect(JSON.stringify(CHRISTMAS_CONTROLS)).not.toMatch(/flurry/i);
  });
});

describe('thanksgivingLottie readiness', () => {
  it('reports not ready before any animation has been mounted', () => {
    expect(isAnimationReady('falling-leaves')).toBe(false);
    expect(isAnimationReady('turkey-walking')).toBe(false);
  });
});
