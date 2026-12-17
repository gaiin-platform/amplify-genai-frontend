import { describe, expect, it } from 'vitest';
import {
  mergeSupportedIntegrations,
  shouldLoadConnectors,
} from '../adminConnectorsLoad';

const ready = {
  activeTab: 'Integrations',
  fastLoaded: true,
  enabled: true,
  status: 'idle' as const,
};

describe('shouldLoadConnectors', () => {
  it('asks the connector providers once the Connectors tab is open and the saved configs are in', () => {
    expect(shouldLoadConnectors(ready)).toBe(true);
  });

  it('does not touch the providers while any other tab is showing', () => {
    for (const activeTab of ['Configurations', 'Feature Flags', 'Deployment', 'Critical Errors', 'User Costs']) {
      expect(shouldLoadConnectors({ ...ready, activeTab })).toBe(false);
    }
  });

  it('waits for the saved configs and for the connectors feature to be on', () => {
    expect(shouldLoadConnectors({ ...ready, fastLoaded: false })).toBe(false);
    expect(shouldLoadConnectors({ ...ready, enabled: false })).toBe(false);
  });

  it('never fires a second time while a request is in flight or after it landed', () => {
    expect(shouldLoadConnectors({ ...ready, status: 'loading' })).toBe(false);
    expect(shouldLoadConnectors({ ...ready, status: 'loaded' })).toBe(false);
  });
});

const item = (id: string, isAvailable: boolean) => ({ id, name: id, isAvailable }) as any;

describe('mergeSupportedIntegrations', () => {
  it('keeps the provider-reported list and takes the saved entry for any integration both know', () => {
    const reported = { google: [item('a', true), item('b', true)], microsoft: [item('c', true)] } as any;
    const saved = { google: [item('b', false), item('z', false)], microsoft: [item('c', false)] } as any;
    const merged = mergeSupportedIntegrations(reported, saved);
    expect(merged.google).toEqual([item('a', true), item('b', false)]);
    expect(merged.microsoft).toEqual([item('c', false)]);
  });

  it('returns the provider lists untouched when nothing was saved', () => {
    const reported = { google: [item('a', true)] } as any;
    expect(mergeSupportedIntegrations(reported, null)).toEqual(reported);
  });

  it('keeps a provider the saved config does not mention, and does not mutate its inputs', () => {
    const reported = { google: [item('a', true)], microsoft: [item('c', true)] } as any;
    const saved = { microsoft: [item('c', false)] } as any;
    const merged = mergeSupportedIntegrations(reported, saved);
    expect(merged.google).toEqual([item('a', true)]);
    expect(merged.microsoft).toEqual([item('c', false)]);
    expect(reported.microsoft).toEqual([item('c', true)]);
  });
});
