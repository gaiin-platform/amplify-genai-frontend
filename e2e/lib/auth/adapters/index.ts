import { identifierFirstExample } from './identifierFirst.ts';
import type { LoginAdapter } from './types.ts';

export type { IdpScreen, LoginAdapter } from './types.ts';

/** Register your own adapter here (one import, one line). */
const ADAPTERS: Record<string, LoginAdapter> = {
  [identifierFirstExample.name]: identifierFirstExample,
};

/** Used when an environment names none, so setups made before adapters existed keep working. */
export const DEFAULT_ADAPTER = identifierFirstExample.name;
/** Set `"login": { "adapter": "manual" }` to turn automated sign-in off: an expired session then asks a person to sign in. */
export const MANUAL = 'manual';

export const adapterNames = (): string[] => [...Object.keys(ADAPTERS), MANUAL];

/** The adapter for a configured name, or undefined for "manual". Throws for a name nobody registered. */
export function getAdapter(name: string | undefined): LoginAdapter | undefined {
  const wanted = name ?? DEFAULT_ADAPTER;
  if (wanted === MANUAL) return undefined;
  const a = ADAPTERS[wanted];
  if (!a) throw new Error(`Unknown login adapter "${wanted}". Known: ${adapterNames().join(', ')}.`);
  return a;
}
