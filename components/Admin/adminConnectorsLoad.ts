import type { Integration, IntegrationProviders, IntegrationsMap } from '@/types/integrations';

// The admin panel asks every connector provider for its list (one request each). That is only
// needed to render the Connectors tab, so it waits until the tab is first opened.

export type ConnectorsLoadStatus = 'idle' | 'loading' | 'loaded';

export const CONNECTORS_TAB = 'Integrations';

// True when the provider requests should be sent now. `status` is the caller's record of what it
// already did, so an in-flight or finished load is never started a second time.
export const shouldLoadConnectors = ({
  activeTab,
  fastLoaded,
  enabled,
  status,
}: {
  activeTab: string;
  fastLoaded: boolean;
  enabled: boolean;
  status: ConnectorsLoadStatus;
}): boolean =>
  activeTab === CONNECTORS_TAB && fastLoaded && enabled && status === 'idle';

const mergeIntegrationLists = (
  supported: Integration[] | undefined,
  base: Integration[] | undefined,
): Integration[] => {
  if (!supported) return base || [];
  if (!base) return [];
  const lookup = new Map(supported.map((i) => [i.id, i]));
  return base.map((i) => lookup.get(i.id) ?? i);
};

// The providers say which integrations exist; the saved admin config (`supported`) overrides the
// entries both know about (for example `isAvailable`).
export const mergeSupportedIntegrations = (
  reported: IntegrationsMap,
  supported: IntegrationsMap | null,
): IntegrationsMap => {
  if (!supported) return reported;
  const merged: IntegrationsMap = { ...reported };
  Object.keys(merged).forEach((k) => {
    const key = k as IntegrationProviders;
    merged[key] = mergeIntegrationLists(supported[key], merged[key]);
  });
  return merged;
};
