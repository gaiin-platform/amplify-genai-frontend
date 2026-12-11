/**
 * userChristmasEffects — per-user opt-outs for the seasonal Christmas theme.
 *
 *   theme — the whole thing: tree, snowfall, string lights and snow drift
 *   snow  — just Santa's-sleigh send transition (only meaningful while theme is on)
 *
 * Both default ON. Stored in localStorage as 'off' when disabled — a cosmetic,
 * seasonal preference, so it is intentionally not synced to the server.
 * Mirrors userHalloweenEffects / userThanksgivingEffects.
 *
 * No React imports — safe to call from NewHome or the settings modal.
 */

export type ChristmasPart = 'theme' | 'snow';

const KEYS: Record<ChristmasPart, string> = {
  theme: 'amplify_christmas_effects',
  snow: 'amplify_christmas_snow_flurry',
};

/** Fired on `window` after any stored preference changes, so mounted views update live. */
export const USER_CHRISTMAS_EFFECTS_CHANGED_EVENT = 'amplifyChristmasEffectsChanged';

export function getChristmasPartEnabled(part: ChristmasPart): boolean {
  try {
    return localStorage.getItem(KEYS[part]) !== 'off';
  } catch {
    return true;
  }
}

export function setChristmasPartEnabled(part: ChristmasPart, enabled: boolean): void {
  try {
    if (enabled) localStorage.removeItem(KEYS[part]);
    else localStorage.setItem(KEYS[part], 'off');
  } catch {
    // storage unavailable — silently ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(USER_CHRISTMAS_EFFECTS_CHANGED_EVENT));
  }
}
