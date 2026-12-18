import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SeasonalControls } from '@/components/NewUI/home/SeasonalControls';
import { HALLOWEEN_CONTROLS, THANKSGIVING_CONTROLS, HOLIDAYS_CONTROLS } from '@/components/NewUI/home/seasonalControlsConfig';
import { isAnimationReady } from '@/components/NewUI/home/thanksgivingLottie';
import { releaseSnowflakeFlurry, snowflakeSvg } from '@/components/NewUI/home/snowflakeFlurry';
import { HolidaysBackdrop, HolidaysGreeting } from '@/components/NewUI/home/HolidaysHero';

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

  it('keeps the winter holidays separate from the other holidays', () => {
    const others = [HALLOWEEN_CONTROLS, THANKSGIVING_CONTROLS];
    others.forEach((o) => {
      expect(HOLIDAYS_CONTROLS.idPrefix).not.toBe(o.idPrefix);
      expect(HOLIDAYS_CONTROLS.changedEvent).not.toBe(o.changedEvent);
    });

    HOLIDAYS_CONTROLS.setEnabled('send', false);
    expect(HOLIDAYS_CONTROLS.getEnabled('send')).toBe(false);
    expect(HOLIDAYS_CONTROLS.getEnabled('theme')).toBe(true);
    others.forEach((o) => {
      expect(o.getEnabled('send')).toBe(true);
      expect(o.getEnabled('theme')).toBe(true);
    });
  });

  it('renders the holiday pill with its title and a snowflake icon', () => {
    const html = renderToStaticMarkup(<SeasonalControls config={HOLIDAYS_CONTROLS} />);
    expect(html).toContain('Holiday effects');
    expect(html).toContain('❄️');
    expect(html).not.toContain('Thanksgiving');
    expect(html).not.toContain('Halloween');
  });
});

describe('Winter holidays theme', () => {
  it('renders the backdrop with snow, lights and no external resources', () => {
    const html = renderToStaticMarkup(<HolidaysBackdrop />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('hd-flake');
    expect(html).toContain('hd-bulb');
    expect(html).not.toMatch(/@import|https?:\/\//);
  });

  it('renders a minimal "Happy Holidays" greeting with a snowflake and nothing else', () => {
    const html = renderToStaticMarkup(<HolidaysGreeting />);
    expect(html).toContain('Happy Holidays');
    expect(html).toContain('aria-label="Snowflake"');
    // Minimal: one headline, no subtitle / wish-list copy.
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toMatch(/<p[\s>]/);
    expect(html).not.toMatch(/wish/i);
  });

  it('snowflake send transition is a safe no-op without a DOM', () => {
    expect(() => releaseSnowflakeFlurry()).not.toThrow();
    expect(() => releaseSnowflakeFlurry({ x: 10, y: 10 })).not.toThrow();
  });

  it('describes the send effect as snowflakes', () => {
    expect(HOLIDAYS_CONTROLS.sendLabel).toMatch(/snowflake/i);
    expect(HOLIDAYS_CONTROLS.settings.sendLabel).toMatch(/snowflake/i);
  });

  it('draws a well-formed snowflake', () => {
    const svg = snowflakeSvg();
    expect(svg).toMatch(/^<svg viewBox="0 0 24 24"/);
    expect(svg).toContain('<path d="M');
    expect(svg).not.toMatch(/NaN|undefined/);
    // Six identical arms 60 degrees apart, so the flake is symmetric by construction.
    expect(svg.match(/<path /g)).toHaveLength(6);
    expect([...svg.matchAll(/rotate\((\d+) 12 12\)/g)].map((m) => Number(m[1]))).toEqual([0, 60, 120, 180, 240, 300]);
    expect(renderToStaticMarkup(<HolidaysGreeting />).match(/<path /g)).toHaveLength(6);
  });

  it('is religion-agnostic: no religious figures, tree or gift imagery anywhere users can see or hear it', () => {
    const c = HOLIDAYS_CONTROLS;
    const labels = [c.title, c.themeLabel, c.themeHint, c.sendLabel, c.sendHint, ...Object.values(c.settings), c.icon].join(' | ');
    const markup =
      renderToStaticMarkup(<SeasonalControls config={c} />) +
      renderToStaticMarkup(<HolidaysBackdrop />) +
      renderToStaticMarkup(<HolidaysGreeting />);
    expect(c.title).toBe('Holiday effects');
    expect(labels + markup).not.toMatch(/xmas|santa|sleigh|reindeer|ornament|wish|tree|🎄|🎁|🎅/i);
  });
});

describe('thanksgivingLottie readiness', () => {
  it('reports not ready before any animation has been mounted', () => {
    expect(isAnimationReady('falling-leaves')).toBe(false);
    expect(isAnimationReady('turkey-walking')).toBe(false);
  });
});
