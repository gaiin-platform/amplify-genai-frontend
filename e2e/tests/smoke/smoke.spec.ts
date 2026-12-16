import { expect, test } from '../../fixtures/test.ts';
import { resolveEnvironment } from '../../lib/config.ts';
import { ACCOUNT_BUTTON } from '../../lib/settle.ts';
import { answerWord, currentModel, modelTrigger, typeAndSend, waitForStreamed, withOwnChat } from '../../lib/ui/chat.ts';
import { covers } from '../../lib/coverage/annotate.ts';

/**
 * Smoke tier: the shortest path that proves the app is up, signed in as the right user, talking to a
 * healthy backend, and able to answer a chat. Target: a couple of minutes, one tiny model call.
 *
 * Run:  npm run test:smoke      (skip the model call:  npm run test:smoke -- --grep-invert @costly)
 */

const NAV = ['Chats', 'Assistants', 'Library', 'Customize'] as const;

test.describe('smoke', () => {
  test('signed in as the expected test account', { tag: ['@smoke', '@readonly'], annotation: [ { type: 'svc', description: 'object-access' }, ...covers('auth.identity@reads') ] }, async ({ app, request }) => {
    await app.open();
    const session = await (await request.get('/api/auth/session')).json();
    expect(session.user?.name, 'the app reports no signed-in user').toBeTruthy();
    const { expectedUser } = resolveEnvironment();
    if (expectedUser) expect([session.user.email, session.user.username, session.user.name].map((v) => String(v).toLowerCase())).toContain(expectedUser.toLowerCase());
    // The account control on screen shows who the UI thinks is signed in.
    await expect(app.page.locator(ACCOUNT_BUTTON).first()).toContainText(session.user.name);
  });

  test('the app loads healthy: New UI shell, no error screen, no failed backend calls', { tag: ['@smoke', '@readonly'], annotation: [ { type: 'svc', description: 'admin' }, ...covers('platform.app-health@loads') ] }, async ({ app }) => {
    await app.open();
    const { page } = app;
    await expect(page.getByRole('heading', { name: 'How can I help?' })).toBeVisible();
    await expect(page.locator('[data-new-ui-shell]').first()).toBeVisible();
    await expect(page.getByText('Failed to Retrieve Models')).toHaveCount(0);
    for (const name of NAV) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    expect(app.net.failures(), 'backend calls failed while the app was loading').toEqual([]);
  });

  test('the model list is populated and one model is selected', { tag: ['@smoke', '@readonly'], annotation: [ { type: 'svc', description: 'chat-billing' }, ...covers('models.picker@reads') ] }, async ({ app }) => {
    await app.open();
    const { page } = app;
    const trigger = modelTrigger(page);
    await expect(trigger).not.toHaveAttribute('aria-label', /Select model/);
    await trigger.click();
    const rows = page.getByRole('menuitemradio');
    expect(await rows.count(), 'the model picker is empty').toBeGreaterThan(0);
    await expect(page.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
    await expect(page.getByRole('menuitem', { name: 'More models' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('sidebar navigation reaches Assistants, Library and Chats and returns to a new chat', { tag: ['@smoke', '@readonly'], annotation: [ ...covers('assistants.list@loads', 'library.files@loads', 'chat.history@loads') ] }, async ({ app }) => {
    await app.open();
    const { page } = app;
    for (const name of ['Assistants', 'Library', 'Chats'] as const) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await expect(page.getByRole('heading', { name: 'How can I help?' })).toBeVisible();
  });

  test('Settings opens, lists its sections, and a regular user has no Admin Panel', { tag: ['@smoke', '@readonly', '@role-user'], annotation: [ ...covers('auth.admin-boundary@reads') ] }, async ({ app }) => {
    await app.open();
    const { page } = app;
    await page.locator(ACCOUNT_BUTTON).first().click();
    if (resolveEnvironment().role !== 'admin') {
      await expect(page.getByRole('menuitem', { name: 'Admin Panel' }), 'a regular user can see the Admin Panel').toHaveCount(0);
    }
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (const section of ['General', 'Account', 'Custom Instructions', 'Prompt Templates']) {
      await expect(dialog.getByRole('button', { name: section })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test(
    'a tiny chat gets an answer, and the conversation is cleaned up',
    { tag: ['@smoke', '@costly', '@side-effect'], annotation: [ { type: 'svc', description: 'lambda' }, { type: 'svc', description: 'amplify-js' }, { type: 'svc', description: 'chat-billing' }, ...covers('chat.send@flow', 'chat.persistence@flow') ] },
    async ({ app }, testInfo) => {
      test.setTimeout(150_000);
      await app.open();
      const { page } = app;

      const prompt = `${app.prefix}smoke Reply with exactly one word: pong`;
      const model = await currentModel(page);
      let answer = '';
      await withOwnChat(app, (type, description) => testInfo.annotations.push({ type, description }), prompt, async (sent) => {
        await typeAndSend(page, prompt);
        sent(); // from here on a conversation may exist and must be cleaned up
        await waitForStreamed(page, { start: 30_000, end: 90_000 });
        const reply = answerWord(page, 'pong');
        await expect(reply, 'the model did not answer "pong"').toBeVisible();
        answer = (await reply.innerText()).trim();
      }).finally(() => {
        // Recorded even if an assertion failed, so cost reporting sees what was attempted.
        testInfo.annotations.push({ type: 'cost', description: JSON.stringify({ model, promptChars: prompt.length, responseChars: answer.length }) });
      });
    },
  );
});
