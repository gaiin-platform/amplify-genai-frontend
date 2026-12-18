/**
 * userHolidayEffects — per-user opt-outs for the seasonal winter-holidays theme.
 *
 *   theme — the whole thing: snowfall, string lights and snow drift
 *   snow  — just the snowflake flurry send transition (only meaningful while theme is on)
 *
 * Both default ON. Stored in localStorage as 'off' when disabled — a cosmetic,
 * seasonal preference, so it is intentionally not synced to the server.
 * Mirrors userHalloweenEffects / userThanksgivingEffects.
 *
 * No React imports — safe to call from NewHome or the settings modal.
 */

export type HolidayPart = 'theme' | 'snow';

const KEYS: Record<HolidayPart, string> = {
  theme: 'amplify_holiday_effects',
  snow: 'amplify_holiday_snow_flurry',
};

/** Fired on `window` after any stored preference changes, so mounted views update live. */
export const USER_HOLIDAY_EFFECTS_CHANGED_EVENT = 'amplifyHolidayEffectsChanged';

export function getHolidayPartEnabled(part: HolidayPart): boolean {
  try {
    return localStorage.getItem(KEYS[part]) !== 'off';
  } catch {
    return true;
  }
}

export function setHolidayPartEnabled(part: HolidayPart, enabled: boolean): void {
  try {
    if (enabled) localStorage.removeItem(KEYS[part]);
    else localStorage.setItem(KEYS[part], 'off');
  } catch {
    // storage unavailable — silently ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(USER_HOLIDAY_EFFECTS_CHANGED_EVENT));
  }
}
