import type { Page } from '@playwright/test';

/** What an identity provider's own page is showing. The app's own screens are recognised by the login core. */
export type IdpScreen = 'idp-username' | 'idp-password' | 'idp-authenticator-list' | 'unknown';

/**
 * The only IdP-specific part of the automated sign-in. The core (lib/auth/login.ts) owns the state machine and every
 * safety rule (one attempt, no retries, redaction); an adapter only knows how ITS identity provider's pages look.
 *
 * Rules for an adapter:
 *   - detect() is pure observation: no clicks, no typing.
 *   - submitUsername / submitPassword are each called AT MOST ONCE per sign-in. Never retry inside them.
 *   - Never log, return or throw a value you were given. The core redacts errors, but do not rely on it.
 *   - Do not start tracing, video or screenshots: they would record what is typed.
 * An IdP that needs a second factor cannot be automated; use the manual path instead (`npm run login -- <env> --test-account`).
 */
export interface LoginAdapter {
  /** Name used in config (`environments.<name>.login.adapter`) and in logs. */
  name: string;
  detect(page: Page): Promise<IdpScreen>;
  submitUsername(page: Page, username: string): Promise<void>;
  submitPassword(page: Page, password: string): Promise<void>;
  /** Called when detect() says 'idp-authenticator-list'. Pick the password option; return false if there is none. */
  chooseAuthenticator?(page: Page): Promise<boolean>;
  /** CSS selector for visible error banners. Used to tell "rejected" from "still loading". */
  errorSelector: string;
}
