/**
 * seasonalTheme — decides which seasonal landing-page theme (if any) is active.
 *
 * Each theme is gated by its own admin feature flag (admin → Feature Flags →
 * Add Feature). Only an explicit `true` turns a theme on.
 *
 * Only one theme ever renders at a time. If an admin leaves an earlier holiday's
 * flag on and turns on the next one, the theme whose month it currently is wins
 * (October → Halloween, November → Thanksgiving, December → winter holidays). Outside
 * every enabled theme's month, the earliest holiday in the calendar wins
 * (Halloween, then Thanksgiving, then holidays).
 */

export type SeasonalTheme = 'halloween' | 'thanksgiving' | 'holidays' | null;

type Holiday = Exclude<SeasonalTheme, null>;

/** Calendar order — also the fallback precedence when no enabled theme is in its month. */
const HOLIDAYS: readonly Holiday[] = ['halloween', 'thanksgiving', 'holidays'];

/**
 * Previous key of the `holidays` flag. Still honoured so a deployment that already enabled it keeps its
 * theme until an admin recreates the flag as `holidays`; remove once no deployment uses it.
 */
const LEGACY_HOLIDAYS_FLAG = 'christmas';

/** The month (Date#getMonth, 0-based) each theme is "in season". */
const SEASON_MONTH: Record<Holiday, number> = {
  halloween: 9,
  thanksgiving: 10,
  holidays: 11,
};

export function activeSeasonalTheme(
  featureFlags?: { [key: string]: boolean } | null,
  now: Date = new Date(),
): SeasonalTheme {
  const enabled = HOLIDAYS.filter((h) => featureFlags?.[h] === true || (h === 'holidays' && featureFlags?.[LEGACY_HOLIDAYS_FLAG] === true));
  if (enabled.length <= 1) return enabled[0] ?? null;
  return enabled.find((h) => SEASON_MONTH[h] === now.getMonth()) ?? enabled[0];
}
