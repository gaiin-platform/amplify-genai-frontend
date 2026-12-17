import { describe, expect, it } from 'vitest';
import { applyAdminLiveLookups } from '../adminLiveLookups';

const run = <T,>(initial: T) => {
  let value = initial;
  return { set: (updater: (c: T) => T) => { value = updater(value); }, get: () => value };
};

describe('applyAdminLiveLookups', () => {
  it('adds the subscription status and the web search key to the loaded configs', () => {
    const critical = run<any>({ isActive: true, email: 'a@x.edu' });
    const web = run<any>({ provider: 'tavily' });
    applyAdminLiveLookups(
      { criticalErrorsStatus: { status: 'confirmed' }, webSearchKey: { isEnabled: true, maskedKey: 'sk-a...wxyz' } },
      critical.set, web.set,
    );
    expect(critical.get()).toEqual({ isActive: true, email: 'a@x.edu', subscription_status: { status: 'confirmed' } });
    expect(web.get()).toEqual({ provider: 'tavily', isEnabled: true, maskedKey: 'sk-a...wxyz' });
  });

  it('never creates a web search config when none is saved, and ignores an empty look-up', () => {
    const web = run<any>(null);
    applyAdminLiveLookups({ webSearchKey: { isEnabled: true } }, run<any>({}).set, web.set);
    expect(web.get()).toBeNull();
    const saved = run<any>({ provider: 'tavily' });
    applyAdminLiveLookups({ webSearchKey: {} }, run<any>({}).set, saved.set);
    expect(saved.get()).toEqual({ provider: 'tavily' });
  });

  it('does nothing when the slow load failed or returned no look-ups', () => {
    const critical = run<any>({ isActive: true });
    const web = run<any>({ provider: 'x' });
    applyAdminLiveLookups(undefined, critical.set, web.set);
    applyAdminLiveLookups({ criticalErrorsStatus: null, webSearchKey: null }, critical.set, web.set);
    expect(critical.get()).toEqual({ isActive: true });
    expect(web.get()).toEqual({ provider: 'x' });
  });
});
