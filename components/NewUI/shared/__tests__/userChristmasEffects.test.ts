import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getChristmasPartEnabled,
  setChristmasPartEnabled,
  USER_CHRISTMAS_EFFECTS_CHANGED_EVENT,
} from '@/components/NewUI/shared/userChristmasEffects';

function makeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('userChristmasEffects', () => {
  const dispatched: string[] = [];
  beforeEach(() => {
    dispatched.length = 0;
    vi.stubGlobal('localStorage', makeStorage());
    vi.stubGlobal('window', { dispatchEvent: (e: Event) => void dispatched.push(e.type) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('defaults both parts to on', () => {
    expect(getChristmasPartEnabled('theme')).toBe(true);
    expect(getChristmasPartEnabled('snow')).toBe(true);
  });

  it('opts out per part and restores on re-enable', () => {
    setChristmasPartEnabled('snow', false);
    expect(getChristmasPartEnabled('snow')).toBe(false);
    expect(getChristmasPartEnabled('theme')).toBe(true);
    setChristmasPartEnabled('snow', true);
    expect(getChristmasPartEnabled('snow')).toBe(true);
  });

  it('notifies listeners on every change', () => {
    setChristmasPartEnabled('theme', false);
    setChristmasPartEnabled('theme', true);
    expect(dispatched).toEqual([USER_CHRISTMAS_EFFECTS_CHANGED_EVENT, USER_CHRISTMAS_EFFECTS_CHANGED_EVENT]);
  });

  it('falls back to on when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    });
    expect(getChristmasPartEnabled('theme')).toBe(true);
    expect(() => setChristmasPartEnabled('theme', false)).not.toThrow();
  });
});
