import { type Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.ts';
import { covers } from '../lib/coverage/annotate.ts';

/**
 * Regression for gaiin-platform/amplify-genai-frontend#415:
 * "Intermittent: text inputs (e.g. Custom Instructions) lose focus and stop accepting input".
 *
 * Cause under test: NewSettingsModal's focus-trap effect calls `panelRef.current.focus()` and
 * depends on `onClose`, which NewSidebar passes as an inline arrow. Any NewSidebar re-render
 * (conversation sync finishing, streaming flag flipping, ...) re-runs the effect and yanks focus
 * from the field being typed in to the modal panel (`<div role="dialog" tabindex="-1">`).
 *
 * Non-destructive: opens the "New instruction" editor and types into it, but never saves.
 */

/** Open Settings -> Custom Instructions -> New, and return once the editor is on screen. */
async function openNewInstructionEditor(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  // The account menu trigger is the first interactive thing that proves the New UI is up.
  // (Don't wait on #messageChatInputText: a hidden legacy copy of it is always in the DOM.)
  const account = page.locator('button[aria-controls="account-menu"]');
  await account.click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();

  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Custom Instructions' }).click();
  await dialog.getByRole('button', { name: 'New', exact: true }).click();

  const instructions = page.locator('#ci-content');
  await expect(instructions).toBeVisible();
  return { dialog, instructions };
}

const activeElementId = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    return a?.id || a?.getAttribute('role') || a?.tagName || null;
  });

test.describe('Settings modal keeps focus in the field being typed in (#415)', () => {
  test('focus survives NewSidebar re-renders', { tag: ['@regression', '@readonly'], annotation: covers('customize.custom-instructions@flow') }, async ({ page }) => {
    const { instructions } = await openNewInstructionEditor(page);

    // Load-time re-renders (conversation sync etc.) steal focus for the first ~3s after the
    // page loads; that is covered by the next test. Here we want the page quiet so that the only
    // re-renders are the ones we cause below.
    await page.waitForTimeout(6000);

    await instructions.click();
    await expect(instructions).toBeFocused();

    // `updateArchiveThreshold` is a real app event (fired when the chat-archive setting changes).
    // NewSidebar listens for it and stores the value in state, so each *new* value re-renders
    // NewSidebar and hands NewSettingsModal a fresh inline `onClose`. Use different values each
    // time: setting the same value again would not re-render.
    for (const threshold of [30, 60, 90, 0]) {
      await page.evaluate(
        (t) => window.dispatchEvent(new CustomEvent('updateArchiveThreshold', { detail: { threshold: t } })),
        threshold,
      );
      await page.waitForTimeout(500);
      expect(await activeElementId(page), `focus left the textarea after re-render (threshold=${threshold})`).toBe(
        'ci-content',
      );
    }

    // And the thing the user actually cares about: keystrokes still land.
    await page.keyboard.type('still typing');
    await expect(instructions).toHaveValue('still typing');
  });

  test('typing right after opening Settings is not cut short by load-time re-renders', { tag: ['@regression', '@readonly'], annotation: covers('customize.custom-instructions@flow') }, async ({ page }) => {
    // No synthetic events here. Open Settings straight after page load, while the app is still
    // syncing and re-rendering, and type like a user would: click once, then just type.
    const { instructions } = await openNewInstructionEditor(page);
    await instructions.click();

    const text = 'The quick brown fox jumps over the lazy dog, again and again.';
    for (const ch of text) {
      await page.keyboard.type(ch);
      await page.waitForTimeout(60); // ~16 chars/s: spans the ~2-3s window where the steals happen
    }

    await expect(instructions).toHaveValue(text);
  });
});
