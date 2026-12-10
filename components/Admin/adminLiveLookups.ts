// The admin config load is two requests. The fast one returns every saved config as stored; the slow one also returns
// the live look-ups that two tabs need, under their own keys: the SNS subscription status for critical-error emails and
// the masked web search key from SSM. This merges those into the already-loaded config state.

import { AdminConfigTypes } from '@/types/admin';

type Update<T> = (updater: (current: T) => T) => void;

export const applyAdminLiveLookups = <C extends object, W extends object>(
  slowData: Record<string, any> | undefined,
  setCriticalErrorsConfig: Update<C>,
  setWebSearchConfig: Update<W | null>,
) => {
  const status = slowData?.[AdminConfigTypes.CRITICAL_ERRORS_STATUS];
  if (status) setCriticalErrorsConfig((config) => ({ ...config, subscription_status: status }));

  const key = slowData?.[AdminConfigTypes.WEB_SEARCH_KEY];
  // Nothing to merge when no provider is configured; never create a config out of the look-up alone.
  if (key && Object.keys(key).length) setWebSearchConfig((config) => (config ? { ...config, ...key } : config));
};
