import type { NotRunItem } from './types.ts';

/**
 * Things that are NOT features, so they have no row in coverage/features.json, and that no automated test
 * exercises. Per-feature gaps now come from that table (a feature with no test shows as NO CHECK in every report
 * and is listed under "NOT run"), so they are no longer listed here by hand. Keep this honest: it is printed on
 * every run so that a green result is never read as "everything works".
 */
export const NOT_COVERED: NotRunItem[] = [
  { what: 'Real session expiry (3 hours) and the real one-hour idle wait', why: 'not run: the inactivity test uses a fake browser clock (61 minutes jumped in a throwaway context), so it proves the app\'s sign-out logic but not real-time behaviour or server-side cookie expiry.' },
  { what: 'Anything that needs a second user', why: 'there is one test account. Sharing that is actually delivered to someone else, group membership seen from the other side, and per-user isolation are not exercised end to end.' },
  { what: 'Other browsers, mobile viewports, visual regression, accessibility audits, load', why: 'out of scope for this suite: Chromium at 1440x900 only.' },
  { what: 'Writes on a production environment', why: 'refused by default: a prod environment runs only @readonly tests unless E2E_ALLOW_PROD_WRITES=<name> is set.' },
];
