import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SeasonalControls } from '@/components/NewUI/home/SeasonalControls';
import { CHRISTMAS_CONTROLS, HALLOWEEN_CONTROLS, THANKSGIVING_CONTROLS } from '@/components/NewUI/home/seasonalControlsConfig';
import { isAnimationReady } from '@/components/NewUI/home/thanksgivingLottie';
import { releaseSnowball, splatSvg } from '@/components/NewUI/home/snowball';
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

  it('renders the holiday pill with its title and icon', () => {
    const html = renderToStaticMarkup(<SeasonalControls config={CHRISTMAS_CONTROLS} />);
    expect(html).toContain('Holiday effects');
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
    expect(html).toContain('Happy Holidays');
    expect(html).not.toContain('Merry Christmas');
    expect(html).toContain('aria-label="Amplify holiday tree"');
  });

  it('snowball send transition is a safe no-op without a DOM', () => {
    expect(() => releaseSnowball()).not.toThrow();
    expect(() => releaseSnowball({ x: 10, y: 10 })).not.toThrow();
  });

  it('describes the send effect as a snowball', () => {
    expect(CHRISTMAS_CONTROLS.sendLabel).toMatch(/snowball/i);
    expect(CHRISTMAS_CONTROLS.settings.sendLabel).toMatch(/snowball/i);
  });

  it('draws a different, well-formed splat each time', () => {
    const a = splatSvg();
    const b = splatSvg();
    expect(a).toMatch(/^<svg viewBox="0 0 200 200"/);
    expect(a).toContain('<path d="M');
    expect(a).not.toMatch(/NaN|undefined/);
    expect(a).not.toBe(b);
  });

  it('uses neutral "holiday" wording everywhere users can see or hear it', () => {
    const c = CHRISTMAS_CONTROLS;
    const labels = [c.title, c.themeLabel, c.themeHint, c.sendLabel, c.sendHint, ...Object.values(c.settings)].join(' | ');
    const markup =
      renderToStaticMarkup(<SeasonalControls config={c} />) +
      renderToStaticMarkup(<ChristmasBackdrop />) +
      renderToStaticMarkup(<ChristmasGreeting />);
    expect(c.title).toBe('Holiday effects');
    expect(labels + markup).not.toMatch(/christmas/i);
  });

  it('keeps the Christmas theme free of any figures: no Santa, sleigh or reindeer anywhere', () => {
    const copy = JSON.stringify(CHRISTMAS_CONTROLS);
    const markup = renderToStaticMarkup(<ChristmasBackdrop />) + renderToStaticMarkup(<ChristmasGreeting />);
    expect(copy + markup).not.toMatch(/santa|sleigh|reindeer/i);
  });
});

describe('thanksgivingLottie readiness', () => {
  it('reports not ready before any animation has been mounted', () => {
    expect(isAnimationReady('falling-leaves')).toBe(false);
    expect(isAnimationReady('turkey-walking')).toBe(false);
  });
});
