/**
 * Features of a conversation that need a real one: editing a sent message, and the Share dialog. Each test sends one
 * tiny prompt (on the default model, which is the cheap one) in a chat of its own, which is deleted afterwards by its
 * first message. The Share test never shares: it adds only the reserved address e2e-nobody@example.invalid, and it
 * fails if a share request is made.
 */
import { expect, test } from '../../fixtures/test.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { isShareSend, watchOps } from '../../lib/ui/backend.ts';
import { typeAndSend, waitForStreamed, withOwnChat } from '../../lib/ui/chat.ts';

const SVC = [{ type: 'svc', description: 'lambda' }, { type: 'svc', description: 'amplify-js' }, { type: 'svc', description: 'chat-billing' }];
const TAGS = ['@chat', '@costly', '@side-effect'];

test.describe('chat features that need a conversation', () => {
  test('a sent message can be edited and resubmitted, and Cancel leaves it alone', { tag: TAGS, annotation: [...SVC, ...covers('chat.edit-message@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = app;
    await app.open();
    const prompt = `${app.prefix}edit Reply with exactly one word: pong`;
    // Every reply is one POST to the chat proxy. Counting them proves a new reply was asked for, which the "streaming" flag cannot:
    // a one-word reply can finish before the flag is ever seen.
    let chatStarted = 0;
    let chatFinished = 0;
    const isChat = (r: { url(): string; method(): string }) => new URL(r.url()).pathname === '/api/chat/proxy' && r.method() === 'POST';
    page.on('request', (r) => void (isChat(r) && chatStarted++));
    page.on('requestfinished', (r) => void (isChat(r) && chatFinished++));
    page.on('requestfailed', (r) => void (isChat(r) && chatFinished++));
    await withOwnChat(app, (t, d) => testInfo.annotations.push({ type: t, description: d }), prompt, async (sent) => {
      await typeAndSend(page, prompt);
      sent();
      await waitForStreamed(page);
      testInfo.annotations.push({ type: 'cost', description: JSON.stringify({ tier: 'cheap', promptChars: prompt.length * 2, responseChars: 8 }) });

      // The message's action buttons live in an overlay that only takes pointer events while the mouse is over the message, and
      // synthetic mouse movement was unreliable about switching it on (it failed in roughly one run in four). This test is about the
      // editing, not the hover reveal, so it triggers the button's own click. That means the hover reveal is NOT covered here.
      const message = page.locator('[data-new-ui-msg-key].user-message').last();
      const openEditor = async () => {
        await message.hover();
        await page.getByRole('button', { name: 'Edit message' }).last().dispatchEvent('click');
        const box = page.getByRole('textbox', { name: 'Edit message' });
        await expect(box, 'the editor did not open').toBeVisible();
        return box;
      };

      // Cancel: the text typed into the editor is thrown away.
      let box = await openEditor();
      await expect(box, 'the editor should start with the sent text').toHaveValue(prompt);
      await box.fill(`${prompt} THIS-MUST-NOT-BE-SAVED`);
      await page.getByRole('button', { name: 'Cancel' }).first().click();
      await expect(page.getByRole('textbox', { name: 'Edit message' })).toBeHidden();
      await expect(page.getByText('THIS-MUST-NOT-BE-SAVED'), 'Cancel kept the edited text').toHaveCount(0);

      // Save & Submit: the message changes and a new reply is produced for it. The prefix stays first, so cleanup still finds the chat.
      const askedBefore = chatStarted;
      box = await openEditor();
      await box.fill(`${prompt} Thank you.`);
      await page.getByRole('button', { name: 'Save & Submit' }).click();
      await expect(page.locator('p').filter({ hasText: 'pong Thank you.' }).last(), 'the edited message is not shown').toBeVisible({ timeout: 30_000 });
      // A new reply was asked for, and it finished.
      await expect.poll(() => chatStarted, { timeout: 30_000, message: 'Save & Submit did not ask the model for a new reply' }).toBeGreaterThan(askedBefore);
      await expect.poll(() => chatFinished >= chatStarted, { timeout: 120_000, message: 'the new reply never finished' }).toBe(true);
      await expect(page.locator('[data-streaming="true"]')).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByText(/^\W*pong\W*$/i).last(), 'no reply followed the edited message').toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('THIS-MUST-NOT-BE-SAVED'), 'the cancelled text came back').toHaveCount(0);
    });
  });

  test('the Share dialog only allows sharing once a valid recipient is added, can be cancelled, and sends nothing', { tag: TAGS, annotation: [...SVC, ...covers('sharing.share-modal@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = app;
    await app.open();
    const prompt = `${app.prefix}share Reply with exactly one word: pong`;
    const ops = watchOps(page);
    await withOwnChat(app, (t, d) => testInfo.annotations.push({ type: t, description: d }), prompt, async (sent) => {
      await typeAndSend(page, prompt);
      sent();
      await waitForStreamed(page);
      testInfo.annotations.push({ type: 'cost', description: JSON.stringify({ tier: 'cheap', promptChars: prompt.length, responseChars: 8 }) });

      await page.getByRole('button', { name: 'Share this conversation' }).click();
      const dlg = page.getByRole('dialog', { name: 'Share this conversation' });
      await expect(dlg).toBeVisible();
      const share = dlg.getByRole('button', { name: /^Share/ , exact: false }).filter({ hasText: 'Share →' });
      const to = dlg.getByRole('combobox', { name: /Share with/ });
      await expect(share, 'Share must be refused with no recipient').toBeDisabled();

      await to.fill('not-an-email');
      await to.press('Enter');
      await expect(share, 'an address without an @ was accepted as a recipient').toBeDisabled();

      await to.fill('e2e-nobody@example.invalid');
      await to.press('Enter');
      await expect(dlg.getByText('e2e-nobody@example.invalid').first(), 'a valid address was not added as a recipient').toBeVisible();
      await expect(share, 'Share stayed disabled with a valid recipient').toBeEnabled();

      // Never share: cancel, and prove nothing was sent.
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      await expect(dlg).toBeHidden();
      expect(ops.seen().filter(isShareSend), 'a share request was sent').toEqual([]);
      expect(ops.seen().length, 'the watcher saw no backend operations at all, so it proves nothing').toBeGreaterThan(0);
    });
  });
});
