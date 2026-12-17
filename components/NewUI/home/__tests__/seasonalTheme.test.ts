import { describe, expect, it } from 'vitest';
import { activeSeasonalTheme } from '@/components/NewUI/home/seasonalTheme';

const oct = new Date(2026, 9, 20);
const nov = new Date(2026, 10, 19);
const dec = new Date(2026, 11, 5);
const jan = new Date(2027, 0, 10);

describe('activeSeasonalTheme', () => {
  it('is off when no flags are set', () => {
    expect(activeSeasonalTheme(undefined, nov)).toBeNull();
    expect(activeSeasonalTheme(null, nov)).toBeNull();
    expect(activeSeasonalTheme({}, nov)).toBeNull();
  });

  it('only turns on for an explicit true', () => {
    expect(activeSeasonalTheme({ thanksgiving: false, halloween: false, christmas: false }, nov)).toBeNull();
    expect(activeSeasonalTheme({ thanksgiving: true }, oct)).toBe('thanksgiving');
    expect(activeSeasonalTheme({ halloween: true }, nov)).toBe('halloween');
    expect(activeSeasonalTheme({ christmas: true }, oct)).toBe('christmas');
  });

  it('never shows two: the theme in its own month wins, else the earliest holiday', () => {
    const both = { halloween: true, thanksgiving: true };
    expect(activeSeasonalTheme(both, nov)).toBe('thanksgiving');
    expect(activeSeasonalTheme(both, oct)).toBe('halloween');
    expect(activeSeasonalTheme(both, dec)).toBe('halloween');
  });

  it('prefers Christmas in December when other seasonal flags are left on', () => {
    expect(activeSeasonalTheme({ thanksgiving: true, christmas: true }, dec)).toBe('christmas');
    expect(activeSeasonalTheme({ halloween: true, christmas: true }, dec)).toBe('christmas');
    expect(activeSeasonalTheme({ halloween: true, thanksgiving: true, christmas: true }, dec)).toBe('christmas');
  });

  it('hands back to the earlier holiday outside December', () => {
    expect(activeSeasonalTheme({ thanksgiving: true, christmas: true }, nov)).toBe('thanksgiving');
    expect(activeSeasonalTheme({ halloween: true, christmas: true }, oct)).toBe('halloween');
    const all = { halloween: true, thanksgiving: true, christmas: true };
    expect(activeSeasonalTheme(all, oct)).toBe('halloween');
    expect(activeSeasonalTheme(all, nov)).toBe('thanksgiving');
    expect(activeSeasonalTheme(all, jan)).toBe('halloween');
  });
});
