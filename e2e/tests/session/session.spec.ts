/**
 * Inactivity sign-out. The app signs a user out after an hour with no activity (app/components/SessionActivityTracker.tsx
 * checks every 30 s). Waiting an hour is not practical, so this runs in a THROWAWAY browser context with Playwright's fake
 * clock and jumps 61 minutes ahead.
 *
 * Safe for the saved session: NextAuth signs out by clearing the cookie in that one context; nothing is revoked
 * upstream, and the test proves it by checking the real session still works afterwards. It never types a password,
 * and never uses a wrong one.
 *
 * Tagged @side-effect, not @readonly: it runs the app's own sign-out flow, so it does not run on a read-only (production)
 * environment, whatever the reasoning above says about how safe it is.
 */
import { test, expect } from '../../fixtures/test.ts';
import { ACCOUNT_BUTTON } from '../../lib/settle.ts';
import { covers } from '../../lib/coverage/annotate.ts';

test.describe('session', () => {
  test('the app signs the user out after an hour of inactivity, in a throwaway browser only', { tag: ['@session', '@side-effect'], annotation: [ { type: 'svc', description: 'amplify-js' }, ...covers('auth.session-timeout@flow') ] }, async ({ app, browser, context, request, baseURL }, testInfo) => {
    test.setTimeout(120_000);
    // Make sure the real session is good before we start, so a later failure cannot be blamed on the throwaway.
    await app.open();

    const throwaway = await browser.newContext({ storageState: await context.storageState(), baseURL });
    try {
      const page = await throwaway.newPage();
      await page.clock.install(); // fake timers, including Date; time still flows normally until we jump
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await expect(page.locator(ACCOUNT_BUTTON).first(), 'the throwaway browser did not start signed in').toBeVisible({ timeout: 45_000 });

      await page.clock.fastForward('01:01:00'); // 61 minutes with no activity
      await page.waitForURL(/reason=inactivity/, { timeout: 60_000 });
      await expect(page.locator(ACCOUNT_BUTTON).first(), 'still signed in after an hour of inactivity').toBeHidden();
      const session = await (await throwaway.request.get('/api/auth/session')).json();
      expect(session?.user, 'the throwaway context still has a session after the inactivity sign-out').toBeFalsy();
    } finally {
      await throwaway.close();
    }

    // The real saved session must be untouched.
    const real = await (await request.get('/api/auth/session')).json();
    expect(real?.user?.name, 'signing out the throwaway browser also ended the real session').toBeTruthy();
  });
});
