/**
 * Chat behaviours beyond "a model answers" (that is tests/models and the smoke tier): stopping a reply
 * mid-stream, and the per-message actions. Each test deletes the conversation it creates. They use the
 * deployment's default model at low effort, so they cost little.
 */
import { test, expect } from '../../fixtures/test.ts';
import { answerWord, composer, currentModel, setEffort, streaming, typeAndSend, waitForStreamed, withOwnChat } from '../../lib/ui/chat.ts';
import { covers } from '../../lib/coverage/annotate.ts';

const TAGS = ['@chat', '@costly', '@side-effect'];
const SVC = [
  { type: 'svc', description: 'lambda' },
  { type: 'svc', description: 'amplify-js' },
];

test.describe('chat behaviours', () => {
  test('Stop ends a long reply promptly and leaves the composer usable', { tag: TAGS, annotation: [...SVC, ...covers('chat.stop@flow', 'chat.send@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(180_000);
    await app.open();
    const { page } = app;
    await setEffort(page, 'Low');

    // A reply this long would run for minutes, so "it ended soon after Stop" can only be because Stop worked.
    const prompt = `${app.prefix}stop Count from 1 to 5000, one number per line, with no other text.`;
    const model = await currentModel(page);
    await withOwnChat(app, (t, d) => testInfo.annotations.push({ type: t, description: d }), prompt, async (sent) => {
      app.phase('sending the long prompt');
      await typeAndSend(page, prompt);
      sent();
      app.phase('waiting for the reply to start');
      await expect(streaming(page).first(), 'the reply never started').toBeVisible({ timeout: 45_000 });
      await page.waitForTimeout(2_000); // let some of it arrive

      app.phase('clicking Stop');
      const stop = page.getByRole('button', { name: 'Stop generating' }).first();
      await expect(stop, 'there is no Stop button while a reply is streaming').toBeVisible();
      const clickedAt = Date.now();
      await stop.click();
      await expect(streaming(page), 'the reply kept streaming after Stop').toHaveCount(0, { timeout: 15_000 });
      expect(Date.now() - clickedAt, 'Stop took too long to take effect').toBeLessThan(15_000);

      // The composer must accept a new message afterwards.
      await composer(page).click();
      await page.keyboard.type('still usable');
      await expect(page.getByRole('button', { name: 'Send message' }).first()).toBeVisible();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
    }).finally(() => {
      // The reply was cut off after a few seconds; 2000 characters is a generous allowance for what arrived.
      testInfo.annotations.push({ type: 'cost', description: JSON.stringify({ model, tier: 'mid', promptChars: prompt.length, responseChars: 2000 }) });
    });
  });

  test('a reply can be copied and regenerated', { tag: TAGS, annotation: [...SVC, ...covers('chat.copy-retry@flow')] }, async ({ app, context }, testInfo) => {
    test.setTimeout(240_000);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await app.open();
    const { page } = app;
    await setEffort(page, 'Low');

    const prompt = `${app.prefix}actions Reply with exactly one word: pong`;
    const model = await currentModel(page);
    await withOwnChat(app, (t, d) => testInfo.annotations.push({ type: t, description: d }), prompt, async (sent) => {
      app.phase('sending the prompt');
      await typeAndSend(page, prompt);
      sent();
      app.phase('waiting for the first reply');
      await waitForStreamed(page);
      await expect(answerWord(page, 'pong'), 'the model did not answer "pong"').toBeVisible({ timeout: 15_000 });

      app.phase('Copy message');
      // Copy: what lands on the clipboard is the reply, not the prompt.
      await page.evaluate(() => navigator.clipboard.writeText('sentinel-before-copy'));
      // The action buttons appear on hover, and the prompt has its own "Copy message", so take the LAST one (the reply's).
      await answerWord(page, 'pong').hover();
      await page.getByRole('button', { name: 'Copy message' }).last().click();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 5_000, message: 'Copy message did not put anything on the clipboard' })
        .not.toBe('sentinel-before-copy');
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied.trim(), 'the clipboard holds something other than the reply').toMatch(/^\W*pong\W*$/i);

      app.phase('Retry');
      // Retry: a second generation starts and finishes, and the conversation still answers.
      await answerWord(page, 'pong').hover();
      // Prove a NEW generation was requested: the old "pong" is still on screen, so the text alone cannot show it.
      const regenerate = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/api/chat/proxy'), { timeout: 20_000 });
      await page.getByRole('button', { name: /^Retry/ }).last().click();
      await regenerate;
      await waitForStreamed(page);
      await expect(answerWord(page, 'pong'), 'the regenerated reply is not a "pong"').toBeVisible({ timeout: 15_000 });
    }).finally(() => {
      // Two generations (the original and the retry), one word each.
      testInfo.annotations.push({ type: 'cost', description: JSON.stringify({ model, tier: 'mid', promptChars: prompt.length * 2, responseChars: 8 }) });
    });
  });
});
