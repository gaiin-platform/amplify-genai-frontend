/**
 * Automated sign-in for the test account.
 *
 * Amplify's "Log in" button sends the browser to an external identity provider. We drive it as a small state
 * machine that looks at what is on screen and does the next obvious thing, rather than assuming a fixed sequence,
 * because identity providers add and reorder steps. Everything that depends on the identity provider's own pages lives
 * in a LoginAdapter (lib/auth/adapters); this file only knows the app's screens and the safety rules.
 *
 * Safety rules, all enforced here:
 *   - ONE attempt. The password is typed at most once. If the IdP shows the password form again, or
 *     any screen we do not recognise, we stop. Retrying would risk locking the account.
 *   - Secrets never leave this function: every error is redacted before it is thrown, and the
 *     diagnostics we build contain element names and headings only, never field values.
 *   - The caller must NOT enable Playwright tracing, video or screenshots on this page: traces
 *     record the values passed to fill().
 */
import type { Page } from '@playwright/test';
import type { Credentials } from '../credentials.ts';
import { withRedaction } from '../redact.ts';
import { DEFAULT_ADAPTER, getAdapter, type LoginAdapter } from './adapters/index.ts';

export const ACCOUNT_MENU = 'button[aria-controls="account-menu"]';

export type Screen =
  | 'app-signed-in'
  | 'app-login'
  | 'idp-username'
  | 'idp-password'
  | 'idp-authenticator-list'
  | 'disclosure-gate'
  | 'unknown';

export class LoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoginError';
  }
}

const isVisible = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .isVisible()
    .catch(() => false);

/** Ask the app (same-origin, using the page's cookies) whether it has a signed-in user. */
export async function appReportsSignedIn(page: Page): Promise<boolean> {
  return page
    .evaluate(async () => {
      try {
        const r = await fetch('/api/auth/session', { credentials: 'same-origin' });
        const j = await r.json();
        return !!(j && j.user && !j.error);
      } catch {
        return false;
      }
    })
    .catch(() => false);
}

/** What is on screen right now? Pure observation, no side effects. */
export async function detectScreen(page: Page, appOrigin: string, adapter: LoginAdapter = getAdapter(DEFAULT_ADAPTER)!): Promise<Screen> {
  const onApp = (() => {
    try {
      return new URL(page.url()).origin === appOrigin;
    } catch {
      return false;
    }
  })();

  if (onApp) {
    if (await isVisible(page, ACCOUNT_MENU)) return 'app-signed-in';
    if (await isVisible(page, 'h1:has-text("Data Disclosure Agreement")')) return 'disclosure-gate';
    if (await isVisible(page, '#loginButton')) return 'app-login';
    // Some other shell (Classic UI, still loading...): trust the app's own answer about the session.
    if (await appReportsSignedIn(page)) return 'app-signed-in';
    return 'unknown';
  }
  // Off the app origin: the identity provider. Its own pages are the adapter's business.
  return adapter.detect(page);
}

/** Safe description of the current screen: location, headings, field names, button labels. No values. */
export async function describeScreen(page: Page, errorSelector = '[role="alert"]'): Promise<string> {
  let where = '(unknown location)';
  try {
    const u = new URL(page.url());
    where = `${u.host}${u.pathname}`;
  } catch {
    /* keep default */
  }
  const info = await page
    .evaluate((errSel) => {
      const vis = (e: Element) => !!((e as HTMLElement).offsetWidth || (e as HTMLElement).offsetHeight);
      const text = (e: Element) => (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      return {
        headings: [...document.querySelectorAll('h1,h2,h3')].filter(vis).map(text).filter(Boolean),
        errors: [...document.querySelectorAll(errSel)]
          .filter(vis)
          .map(text)
          .filter(Boolean),
        fields: [...document.querySelectorAll('input')]
          .filter(vis)
          .map((e) => `${(e as HTMLInputElement).type}:${(e as HTMLInputElement).name}`),
        buttons: [...document.querySelectorAll('button, input[type="submit"], a.button')]
          .filter(vis)
          .map((e) => ((e as HTMLInputElement).value || text(e)).slice(0, 40))
          .filter(Boolean),
      };
    }, errorSelector)
    .catch(() => null);
  if (!info) return where;
  return `${where} | headings=${JSON.stringify(info.headings)} errors=${JSON.stringify(info.errors)} fields=${JSON.stringify(info.fields)} buttons=${JSON.stringify(info.buttons)}`;
}

const SETTLE_MS = 12_000;

const hasVisibleError = (page: Page, adapter: LoginAdapter) => page.locator(adapter.errorSelector).first().isVisible().catch(() => false);

export interface LoginOptions {
  appUrl: string;
  /** Overall budget for the whole sign-in. */
  timeoutMs?: number;
  /** How long an unrecognised screen may persist before we give up (redirects look unknown briefly). */
  unknownGraceMs?: number;
  /** Progress lines. Contains no secrets. */
  log?: (line: string) => void;
  /** The identity-provider adapter. Defaults to the example adapter; pass your own for another provider. */
  adapter?: LoginAdapter;
  /**
   * REQUIRED. Called once, right before the password is typed. The caller takes its cross-process marker here (`claimLoginAttempt`);
   * if it throws, the password is NOT typed and the sign-in stops with that error. It is required so that no caller can type the
   * password without the cool-down rule: a caller that has nothing to claim must say so with an explicit `() => {}`.
   */
  onPasswordSubmitted: () => void;
}

/**
 * Sign in on `page` (a fresh, untraced page). Resolves once the signed-in app shell is visible.
 * Throws LoginError (already redacted) otherwise.
 */
export async function signIn(page: Page, creds: Credentials, opts: LoginOptions): Promise<void> {
  const log = opts.log ?? (() => {});
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  const appOrigin = new URL(opts.appUrl).origin;
  const adapter = opts.adapter ?? getAdapter(DEFAULT_ADAPTER)!;

  return withRedaction([creds.password, creds.username], async () => {
    // When each step was submitted. A form that is still on screen right after a submit is just the
    // old page not having navigated yet; only a form that is still there after SETTLE_MS, or one
    // that shows an error, counts as a repeat/rejection.
    let passwordSubmittedAt: number | undefined;
    let usernameSubmittedAt: number | undefined;
    let lastScreen: Screen | undefined;
    let unknownSince: number | undefined;

    await page.goto(opts.appUrl, { waitUntil: 'domcontentloaded' });

    while (Date.now() < deadline) {
      const screen = await detectScreen(page, appOrigin, adapter);
      if (screen !== lastScreen) {
        log(`screen: ${screen}`);
        lastScreen = screen;
      }

      switch (screen) {
        case 'app-signed-in':
          return;

        case 'disclosure-gate':
          throw new LoginError(
            'Signed in, but the app is showing the Data Disclosure Agreement. A person must accept it once as this ' +
              'account (it needs the account holder to type their email). Not automated on purpose.',
          );

        case 'app-login':
          // Only click if we have not started: after a failed attempt the app returns here too.
          if (usernameSubmittedAt && Date.now() - usernameSubmittedAt > SETTLE_MS) {
            throw new LoginError(`Returned to the app login page after submitting. ${await describeScreen(page, adapter.errorSelector)}`);
          }
          if (usernameSubmittedAt) break; // still arriving from the IdP
          unknownSince = undefined;
          await page.locator('#loginButton').click();
          await page.waitForTimeout(500);
          break;

        case 'idp-username':
          if (usernameSubmittedAt) {
            if (await hasVisibleError(page, adapter)) {
              throw new LoginError(`The identity provider rejected the username. ${await describeScreen(page, adapter.errorSelector)}`);
            }
            if (Date.now() - usernameSubmittedAt > SETTLE_MS) {
              throw new LoginError(`The identity provider asked for the username again. ${await describeScreen(page, adapter.errorSelector)}`);
            }
            break; // old page still showing; wait for it to move on
          }
          unknownSince = undefined;
          usernameSubmittedAt = Date.now();
          await adapter.submitUsername(page, creds.username);
          break;

        case 'idp-authenticator-list': {
          // Offered a list of ways to verify: choose the password one. Anything else is a stop.
          if (!adapter.chooseAuthenticator || !(await adapter.chooseAuthenticator(page))) {
            throw new LoginError(`Verification options shown, no password option. ${await describeScreen(page, adapter.errorSelector)}`);
          }
          break;
        }

        case 'idp-password':
          if (passwordSubmittedAt) {
            // Rejected, or an extra challenge re-used the form. Do NOT type again.
            if ((await hasVisibleError(page, adapter)) || Date.now() - passwordSubmittedAt > SETTLE_MS) {
              throw new LoginError(
                `Password form shown again after one submission (rejected, or a second factor is required). ` +
                  `Not retrying, to avoid locking the account. ${await describeScreen(page, adapter.errorSelector)}`,
              );
            }
            break; // just submitted; the old form is still on screen
          }
          unknownSince = undefined;
          passwordSubmittedAt = Date.now();
          opts.onPasswordSubmitted();
          await adapter.submitPassword(page, creds.password);
          break;

        case 'unknown':
        default:
          // Pages mid-redirect look unknown for a moment. Give them 15s, then report what we see.
          unknownSince ??= Date.now();
          if (Date.now() - unknownSince > (opts.unknownGraceMs ?? 15_000)) {
            throw new LoginError(`Stuck on a screen this login does not recognise. ${await describeScreen(page, adapter.errorSelector)}`);
          }
      }
      await page.waitForTimeout(400);
    }
    throw new LoginError(`Sign-in did not finish within the time limit. ${await describeScreen(page, adapter.errorSelector)}`);
  });
}
