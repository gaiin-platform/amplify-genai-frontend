/**
 * Sidebar folders: create, rename, pin and unpin, delete. Folders are kept in the browser, not on the account
 * (a brand-new context does not see them), so the end of the test opens a fresh context to prove nothing leaked.
 */
import { test, expect } from '../../fixtures/test.ts';
import { withCleanup } from '../../lib/ui/cleanup.ts';
import { createFolder, deleteFolder, folderRow, foldersStartingWith, renameFolder, togglePin } from '../../lib/ui/folders.ts';
import { ACCOUNT_BUTTON } from '../../lib/settle.ts';
import { covers } from '../../lib/coverage/annotate.ts';

test.describe('folders', () => {
  test('a folder can be created, renamed, pinned and deleted, and nothing leaks to a new browser', { tag: ['@settings', '@side-effect'], annotation: [ { type: 'svc', description: 'amplify-js' }, ...covers('chat.folders@flow') ] }, async ({ app, browser, context, baseURL }, testInfo) => {
    test.setTimeout(150_000);
    await app.open();
    const { page } = app;
    const first = `${app.prefix}folder`;
    const second = `${app.prefix}folder-renamed`;

    await withCleanup(
      app,
      (t, d) => testInfo.annotations.push({ type: t, description: d }),
      async () => {
        app.phase('creating');
        app.track('folder', first, 'folder test; removed at the end of the test');
        app.track('folder', second);
        await createFolder(page, first);
        app.phase('renaming');
        await renameFolder(page, first, second);
        app.phase('pinning');
        expect(await togglePin(page, second), 'the folder did not become pinned').toBe(true);
        expect(await togglePin(page, second), 'the folder did not become unpinned').toBe(false);

        app.phase('checking a brand-new browser does not see it');
        const fresh = await browser.newContext({ storageState: await context.storageState(), baseURL });
        try {
          const other = await fresh.newPage();
          await other.goto('/', { waitUntil: 'domcontentloaded' });
          await other.locator(ACCOUNT_BUTTON).first().waitFor();
          await other.waitForTimeout(6_000);
          expect(await foldersStartingWith(other, app.prefix), 'the folder reached the account (a new browser can see it); it needs a janitor kind').toEqual([]);
        } finally {
          await fresh.close();
        }

        app.phase('deleting');
        await deleteFolder(page, second);
        await expect(folderRow(page, second)).toHaveCount(0);
      },
      async () => {
        for (const name of await foldersStartingWith(page, app.prefix)) await deleteFolder(page, name);
        const left = await foldersStartingWith(page, app.prefix);
        if (left.length) throw new Error(`${left.length} folder(s) still exist after cleanup.`);
      },
    );
  });
});
