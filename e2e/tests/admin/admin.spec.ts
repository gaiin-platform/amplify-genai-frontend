/**
 * Admin tier. Runs ONLY when ~/.amplify-e2e/config.json says "role": "admin" for the environment. With a regular
 * test account everything here is reported as SKIPPED with that reason, never as passed.
 *
 * To add an admin scenario: put it in this folder, tag it @admin, and start the describe block with `requireAdmin()`.
 * Nothing else needs to change: the report lists skipped admin tests under "NOT run" with the reason below.
 *
 * STATUS: written but not yet executed anywhere: it needs a test account with the admin role. Treat it as a template until it has run.
 */
import { test, expect } from '../../fixtures/test.ts';
import { resolveEnvironment } from '../../lib/config.ts';
import { ACCOUNT_BUTTON } from '../../lib/settle.ts';
import { covers } from '../../lib/coverage/annotate.ts';

/** Skip every test in the enclosing describe unless the local config says the test account is an admin. */
export function requireAdmin(): void {
  test.skip(resolveEnvironment().role !== 'admin', 'needs "role": "admin" in ~/.amplify-e2e/config.json; the test account is a regular user');
}

test.describe('admin', () => {
  requireAdmin();

  test('the account menu offers the Admin Panel', { tag: ['@admin', '@readonly'], annotation: [ { type: 'svc', description: 'admin' }, ...covers('admin.panel@reads') ] }, async ({ app }) => {
    await app.open();
    await app.page.locator(ACCOUNT_BUTTON).first().click();
    await expect(app.page.getByRole('menuitem', { name: 'Admin Panel' }), 'an admin account does not see the Admin Panel').toBeVisible();
    await app.page.keyboard.press('Escape');
  });
});
