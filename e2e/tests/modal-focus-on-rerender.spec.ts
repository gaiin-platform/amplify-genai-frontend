import { type Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.ts';
import { covers } from '../lib/coverage/annotate.ts';

/**
 * Same bug class as custom-instructions-focus.spec.ts (#415), for the other modals that move
 * focus into themselves when they open.
 *
 * Their callers pass an inline `onClose={() => ...}`, so every re-render of the owner gives the
 * modal a new `onClose`. If the "focus me on open" call lives in an effect that depends on
 * `onClose`, it runs again on every re-render and yanks focus back. Rather than depending on a
 * text field being present, these tests count calls to `HTMLElement.focus()` on the modal itself:
 * once on open is correct, again after a re-render is the bug.
 *
 * Non-destructive: nothing is uploaded or saved.
 */

/** Count focus() calls per element description from now on. Must be called before navigation. */
async function installFocusCounter(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __focusCalls: string[] };
    w.__focusCalls = [];
    const original = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (...args) {
      const role = this.getAttribute('role');
      const label = this.getAttribute('aria-label');
      w.__focusCalls.push(
        `${this.tagName.toLowerCase()}${role ? `[role=${role}]` : ''}${label ? `[aria-label="${label}"]` : ''}`,
      );
      return original.apply(this, args);
    };
  });
}

const resetFocusCalls = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __focusCalls: string[] }).__focusCalls = [];
  });

const focusCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __focusCalls: string[] }).__focusCalls);

/**
 * `updateFeatureSettings` is a real app event. Home stores a fresh settings object in state, so
 * Home and everything under it re-render and inline callback props are rebuilt.
 */
async function rerenderHome(page: Page, times = 3) {
  for (let i = 0; i < times; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('updateFeatureSettings')));
    await page.waitForTimeout(600);
  }
}

async function loadApp(page: Page) {
  await installFocusCounter(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('button[aria-controls="account-menu"]').waitFor();
}

test.describe('Modals do not re-grab focus when their owner re-renders (#415)', () => {
  test('attachment preview', { tag: ['@regression', '@readonly'], annotation: covers('chat.attachments@loads') }, async ({ page }) => {
    await loadApp(page);
    await page.getByRole('button', { name: 'New chat' }).first().click();

    // A large paste becomes a client-only attachment chip (nothing is uploaded).
    const editor = page.locator('[contenteditable="true"]').first();
    await editor.click();
    await editor.evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'lorem ipsum dolor sit amet '.repeat(200)); // > 4,000 chars
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.getByRole('button', { name: /Open preview\.$/ }).first().click();
    await expect(page.getByRole('dialog').first()).toBeVisible();

    // Opening focuses the close button...
    await expect(page.getByRole('button', { name: 'Close preview' })).toBeFocused();

    // ...and re-renders afterwards must not do it again.
    await page.waitForTimeout(6000); // let load-time re-renders finish
    await resetFocusCalls(page);
    await rerenderHome(page);
    expect(await focusCalls(page), 'focus() was called again after the owner re-rendered').toEqual([]);
  });

  test('shared assistant preview', { tag: ['@regression', '@readonly'], annotation: covers('assistants.shared-preview@loads') }, async ({ page }) => {
    await loadApp(page);
    await page.getByRole('button', { name: 'Assistants', exact: true }).first().click();
    await page.getByRole('button', { name: 'Shared with Me' }).click();

    const viewPrompt = page.getByRole('button', { name: /^View prompt for / }).first();
    const hasShared = await viewPrompt
      .waitFor({ state: 'attached', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    test.skip(!hasShared, 'This account has no assistants shared with it, so there is no preview to open.');

    await viewPrompt.click({ force: true }); // row actions only show on hover
    await expect(page.getByRole('button', { name: 'Close assistant preview' })).toBeVisible();
    await expect(page.getByRole('dialog')).toBeFocused();

    await page.waitForTimeout(6000);
    await resetFocusCalls(page);
    await rerenderHome(page);
    expect(await focusCalls(page), 'focus() was called again after the owner re-rendered').toEqual([]);
  });
});
