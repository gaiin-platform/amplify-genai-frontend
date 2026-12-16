import type { Page } from '@playwright/test';
import type { LoginAdapter, IdpScreen } from './types.ts';

/**
 * EXAMPLE ADAPTER for one kind of identity provider: an "identifier-first" form (username -> Next -> password ->
 * Verify) with an optional "choose how to verify" list. It is written against that provider's markup and is the
 * adapter an environment gets by default so that existing setups keep working. It is NOT generic: if your identity
 * provider looks different, copy this file, change the selectors, register it in ./index.ts and name it in your local
 * config (`"login": { "adapter": "your-name" }`). Or skip automation and sign in by hand once (README: "Signing in").
 */
const USERNAME = 'input[name="identifier"], input[name="username"], input[name="email"]';
const PASSWORD = 'input[type="password"]';
const AUTHENTICATOR_LIST = '[data-se="authenticator-verify-list"], [data-se="okta_password"]';
const PASSWORD_CHOICE = '[data-se="okta_password"]';
const SUBMIT = 'input[type="submit"]:visible, button[type="submit"]:visible';

const visible = (page: Page, selector: string) => page.locator(selector).first().isVisible().catch(() => false);

export const identifierFirstExample: LoginAdapter = {
  name: 'identifier-first-example',
  errorSelector: '[role="alert"], .okta-form-infobox-error, .o-form-error-container',

  async detect(page): Promise<IdpScreen> {
    if (await visible(page, PASSWORD)) return 'idp-password';
    if (await visible(page, USERNAME)) return 'idp-username';
    if (await visible(page, AUTHENTICATOR_LIST)) return 'idp-authenticator-list';
    return 'unknown';
  },

  async submitUsername(page, username) {
    await page.locator(USERNAME).first().fill(username);
    await page.locator(SUBMIT).first().click({ timeout: 10_000 });
  },

  async submitPassword(page, password) {
    await page.locator(`${PASSWORD}:visible`).first().fill(password);
    await page.locator(SUBMIT).first().click({ timeout: 10_000 });
  },

  async chooseAuthenticator(page) {
    const choice = page.locator(PASSWORD_CHOICE).first();
    if (!(await choice.isVisible().catch(() => false))) return false;
    await choice.locator('a, button').first().click();
    return true;
  },
};
