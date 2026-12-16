/**
 * Upload a small file of our own to the Library and delete it. The file name carries the run prefix, so the janitor can
 * remove it if this test is killed, and every action is on the row with exactly that name. The files the account already
 * holds, which this suite did not create, are searched for but never opened, renamed, downloaded or deleted, and the
 * count of files that are not ours must be the same before and after.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../../fixtures/test.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { deleteFile, listFileNames, openFiles, searchFiles, uploadFile as upload, waitForNames } from '../../lib/ui/library.ts';

test.describe('library (uploads and deletes its own file)', () => {
  test('a file can be uploaded, found, kept across a reload and deleted, and no other file changes', { tag: ['@library', '@side-effect'], annotation: [{ type: 'svc', description: 'lambda' }, { type: 'svc', description: 'embedding' }, ...covers('library.files-write@flow', 'library.files@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = app;
    const name = `${app.prefix}note.txt`;
    const dir = testInfo.outputPath('upload');
    mkdirSync(dir, { recursive: true });
    const local = join(dir, name);
    writeFileSync(local, 'automated test file, safe to delete\n');

    await app.open();
    await openFiles(page);
    // Other people's files, for the before/after comparison. Searching for our own prefix keeps this independent of list length.
    await searchFiles(page, 'e2e-');
    const leftovers = (await listFileNames(page)).filter((n) => /^e2e-\d{8}-[0-9a-f]{4}-/.test(n));
    expect(leftovers, `an earlier test file is still in the library: ${leftovers.join(', ')}. Run "npm run janitor -- --apply".`).toEqual([]);
    await searchFiles(page, '');
    const before = (await listFileNames(page)).sort();

    app.track('file', name, 'library upload/delete test; matched by exact name');
    let failure: unknown;
    let uploaded = false;
    try {
      app.phase('upload');
      await upload(page, local, name);
      uploaded = true;

      app.phase('found by search');
      await waitForNames(page, app.prefix, (names) => names.length === 1 && names[0] === name, 'searching for the run prefix should find exactly the uploaded file');
      await searchFiles(page, '');

      app.phase('persists across a reload');
      await app.open();
      await openFiles(page);
      await waitForNames(page, app.prefix, (names) => names.length === 1 && names[0] === name, 'the file is gone after a reload, so it was not saved to the account');
    } catch (e) {
      failure = e;
    } finally {
      // Cleanup has its own time: a test timeout would otherwise kill it and leave the file behind.
      app.phase('cleanup');
      try {
        if (uploaded || failure) {
          await app.open().catch(() => undefined);
          await openFiles(page);
          await searchFiles(page, app.prefix);
          // Delete every copy of our own name (a retried test uploads it again), re-reading the list each time.
          const copies = async () => (await listFileNames(page)).filter((n) => n === name).length;
          for (let attempt = 0; attempt < 5 && (await copies()) > 0; attempt++) await deleteFile(page, name);
          if ((await copies()) > 0) throw new Error(`"${name}" is still in the library after 5 delete attempts. Run "npm run janitor -- --apply".`);
        }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: String(cleanupError).slice(0, 300) });
        failure ??= cleanupError;
      }
    }
    if (failure) throw failure;

    app.phase('verify clean');
    await app.open();
    await openFiles(page);
    await waitForNames(page, app.prefix, (names) => names.length === 0, 'the file is still listed after it was deleted');
    await searchFiles(page, '');
    expect((await listFileNames(page)).sort(), 'the library\'s other files changed: something other than the test file was added or removed').toEqual(before);
  });
});
