/**
 * Create, edit and delete an assistant of our own. The name carries the run prefix, so the janitor can remove it if
 * this test is killed, and every action is on a card with exactly that name. Any assistants the account already
 * holds, which this suite did not create, are listed before and after and must be unchanged; none is opened.
 */
import { expect, test } from '../../fixtures/test.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { createAssistant, deleteAssistant, listAssistantNames, openEditForm, openMyAssistants } from '../../lib/ui/assistants.ts';

const CLEANUP_RESERVE_MS = 60_000;

test.describe('assistants (creates and deletes its own)', () => {
  test('a private assistant can be created, edited and deleted, survives a reload, and no other assistant changes', { tag: ['@assistants', '@side-effect'], annotation: [{ type: 'svc', description: 'assistants' }, ...covers('assistants.create-delete@flow', 'assistants.list@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = app;
    const name = `${app.prefix}assistant`;
    const description = 'automated test, safe to delete';
    await app.open();
    await openMyAssistants(page);
    const others = (await listAssistantNames(page)).sort();
    expect(others.some((n) => n.startsWith('e2e-')), `an earlier test assistant is still on the account: ${others.filter((n) => n.startsWith('e2e-')).join(', ')}. Run "npm run janitor -- --apply".`).toBe(false);

    app.track('assistant', name, 'assistant create/delete test; matched by exact name');
    let failure: unknown;
    let created = false;
    try {
      app.phase('create');
      await createAssistant(page, { name, description, instructions: 'Reply with exactly one word: pong' });
      created = true;
      const card = () => page.locator('[role=button]').filter({ has: page.getByRole('button', { name: `Delete ${name}`, exact: true }) });
      await expect(card()).toHaveAttribute('aria-label', new RegExp(`^${name}: ${description}`));

      app.phase('persists across a reload');
      await app.open();
      await openMyAssistants(page);
      await expect(card(), 'the new assistant is gone after a reload, so it was not saved to the account').toHaveCount(1);

      app.phase('edit');
      const form = await openEditForm(page, name);
      await expect(form.getByRole('textbox', { name: 'Name *' }), 'the edit form should show the saved name').toHaveValue(name);
      await form.getByRole('textbox', { name: 'Description' }).fill('edited by the test');
      await form.getByRole('button', { name: /^(Save|Update)/ }).last().click();
      await expect(form, 'the edit form did not close after saving').toBeHidden({ timeout: 30_000 });
      await expect(card(), 'the edit is not shown in the list').toHaveAttribute('aria-label', /edited by the test/);
    } catch (e) {
      failure = e;
    } finally {
      // Cleanup has its own time: a test timeout would otherwise kill it and leave the assistant behind.
      app.phase('cleanup');
      try {
        if (created || failure) {
          await app.open().catch(() => undefined);
          await openMyAssistants(page);
          if ((await listAssistantNames(page)).includes(name)) await deleteAssistant(page, name);
        }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: String(cleanupError).slice(0, 300) });
        failure ??= cleanupError;
      }
    }
    if (failure) throw failure;

    app.phase('verify clean');
    await app.open();
    await openMyAssistants(page);
    const after = (await listAssistantNames(page)).sort();
    expect(after, 'the account\'s own assistants changed: something other than the test assistant was added or removed').toEqual(others);
    expect(testInfo.timeout - CLEANUP_RESERVE_MS, 'sanity: the test must leave time for cleanup').toBeGreaterThan(0);
  });
});
