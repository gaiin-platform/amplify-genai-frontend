import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getHolidayPartEnabled,
  setHolidayPartEnabled,
  USER_HOLIDAY_EFFECTS_CHANGED_EVENT,
} from '@/components/NewUI/shared/userHolidayEffects';

function makeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('userHolidayEffects', () => {
  const dispatched: string[] = [];
  beforeEach(() => {
    dispatched.length = 0;
    vi.stubGlobal('localStorage', makeStorage());
    vi.stubGlobal('window', { dispatchEvent: (e: Event) => void dispatched.push(e.type) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('defaults both parts to on', () => {
    expect(getHolidayPartEnabled('theme')).toBe(true);
    expect(getHolidayPartEnabled('snow')).toBe(true);
  });

  it('opts out per part and restores on re-enable', () => {
    setHolidayPartEnabled('snow', false);
    expect(getHolidayPartEnabled('snow')).toBe(false);
    expect(getHolidayPartEnabled('theme')).toBe(true);
    setHolidayPartEnabled('snow', true);
    expect(getHolidayPartEnabled('snow')).toBe(true);
  });

  it('notifies listeners on every change', () => {
    setHolidayPartEnabled('theme', false);
    setHolidayPartEnabled('theme', true);
    expect(dispatched).toEqual([USER_HOLIDAY_EFFECTS_CHANGED_EVENT, USER_HOLIDAY_EFFECTS_CHANGED_EVENT]);
  });

  it('falls back to on when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    });
    expect(getHolidayPartEnabled('theme')).toBe(true);
    expect(() => setHolidayPartEnabled('theme', false)).not.toThrow();
  });
});
