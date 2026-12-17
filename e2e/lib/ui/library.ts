/**
 * Library files (the Files tab), for tests that upload their own file and for the janitor.
 *
 * The account holds files this suite did not create. Nothing here opens, renames, downloads or deletes one: every
 * function takes a NAME and acts only on the row with exactly that name, deletion refuses unless the app's own
 * confirmation dialog names that file, and the janitor passes only names that start with a run prefix.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { runAndWaitForBackend } from './backend.ts';
import { PREFIX_RE } from '../runId.ts';
import { goToArea } from './nav.ts';

const previewButtons = (page: Page): Locator => page.getByRole('button', { name: /^Preview / });
const deleteButton = (page: Page, name: string): Locator => page.getByRole('button', { name: `Delete ${name}`, exact: true });
const searchBox = (page: Page): Locator => page.getByRole('textbox', { name: /^Search files/ });

/**
 * Open the Library on its Files tab and wait for the list to arrive.
 *
 * The library shows "No files" the instant it opens and the real list arrives a moment later (measured: about 400 ms, longer on a slow
 * load), so an empty list is NOT proof that the library is empty. Wait for rows; only if none arrive in a patient 20 seconds is the
 * library taken to be genuinely empty. Then wait for the list to stop changing.
 */
export async function openFiles(page: Page): Promise<void> {
  await goToArea(page, 'Library');
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(searchBox(page), 'the library did not open').toBeVisible();
  await expect.poll(() => previewButtons(page).count(), { timeout: 20_000, intervals: [300] }).toBeGreaterThan(0).catch(() => undefined);
  let last = -1;
  await expect.poll(async () => { const n = await previewButtons(page).count(); const stable = n === last; last = n; return stable; }, { timeout: 15_000, intervals: [600] }).toBe(true);
}

/**
 * Use the library's own search, so a long list cannot hide a file. An empty term clears it.
 *
 * After Enter the list keeps showing the old rows for a moment, and "no change for a while" is NOT proof that the search has
 * been applied (measured: it returned the unfiltered 50 rows). So for a term, wait until every listed name contains it, and then
 * until the list has stopped changing. For an empty term there is nothing to match, so wait for a longer quiet period.
 */
export async function searchFiles(page: Page, term: string): Promise<void> {
  await searchBox(page).fill(term);
  await searchBox(page).press('Enter');
  const wanted = term.toLowerCase();
  if (wanted) {
    await expect.poll(async () => (await listFileNames(page)).every((n) => n.toLowerCase().includes(wanted)), { timeout: 20_000, intervals: [300], message: `the library's list never narrowed to names containing "${term}"` }).toBe(true);
  }
  let last = '';
  await expect.poll(async () => { const now = (await listFileNames(page)).join('\n'); const stable = now === last; last = now; return stable; }, { timeout: 20_000, intervals: [wanted ? 600 : 1200] }).toBe(true);
}

/** Names of the files currently listed ("Preview <name>"), for reading only. */
export async function listFileNames(page: Page): Promise<string[]> {
  const labels = await previewButtons(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  return labels.map((l) => l.replace(/^Preview /, ''));
}

/** Upload one local file through the library's Upload control and wait until it is stored and listed. */
export async function uploadFile(page: Page, localPath: string, name: string): Promise<void> {
  const stored = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/files/upload' && r.request().method() === 'POST', { timeout: 60_000 });
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await (await chooser).setFiles(localPath);
  const res = await stored;
  expect(res.status(), `the upload request answered HTTP ${res.status()}`).toBeLessThan(400);
  await expect(deleteButton(page, name), `the uploaded file "${name}" never appeared in the library`).toHaveCount(1, { timeout: 60_000 });
}

/**
 * Wait, refreshing the list, until `predicate` holds for the names the search for `term` lists. The library can lag behind an upload or a
 * delete (measured: a file was missing after a reload straight after uploading, and a deleted one was still listed), so a single read
 * is not a verdict. Fails with the last list it saw.
 */
export async function waitForNames(page: Page, term: string, predicate: (names: string[]) => boolean, what: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let names: string[] = [];
  for (;;) {
    await searchFiles(page, term);
    names = await listFileNames(page);
    if (predicate(names)) return;
    if (Date.now() > deadline) break;
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    if (await refresh.isVisible().catch(() => false)) await refresh.click().catch(() => undefined);
    await page.waitForTimeout(3_000);
  }
  throw new Error(`${what} (still not true after ${timeoutMs / 1000}s; the list for "${term}" was: ${JSON.stringify(names.slice(0, 5))}${names.length > 5 ? ' ...' : ''})`);
}

/**
 * Delete the file called exactly `name`. Throws, deleting nothing, unless the app's confirmation dialog names that same file.
 * A name that starts with a run prefix may be listed more than once (a retried test uploads the same name again): every copy is ours, so
 * one is deleted per call. Any other name must be listed exactly once, because which copy is meant would be a guess.
 */
export async function deleteFile(page: Page, name: string): Promise<void> {
  const del = deleteButton(page, name);
  const n = await del.count();
  if (n < 1) throw new Error(`Expected a library file named "${name}", found none. Nothing was deleted.`);
  if (n > 1 && !PREFIX_RE.test(name)) throw new Error(`Expected exactly one library file named "${name}", found ${n}. Nothing was deleted.`);
  const one = del.first();
  await one.scrollIntoViewIfNeeded();
  // A row's buttons take clicks only after the pointer has entered the row, so approach the way a person does: onto the row, then the button.
  const at = await one.boundingBox();
  if (!at) throw new Error(`The Delete button for "${name}" has no position.`);
  await page.mouse.move(at.x - 300, at.y + at.height / 2, { steps: 6 });
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 8 });
  await one.click({ timeout: 10_000 });
  const dialog = page.getByRole('dialog').last();
  await expect(dialog, 'the delete confirmation did not appear').toContainText('Delete file?');
  const text = (await dialog.innerText()).replace(/\s+/g, ' ');
  if (!text.includes(`delete ${name}?`)) {
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    throw new Error(`The confirmation dialog did not name "${name}" (it said: ${text.slice(0, 120)}). It was cancelled and nothing was deleted.`);
  }
  await runAndWaitForBackend(page, async () => { await dialog.getByRole('button', { name: /^Delete/ }).last().click(); await expect(dialog).toBeHidden(); }, 'file delete');
  await expect(del, `a copy of "${name}" is still listed after deleting it`).toHaveCount(n - 1, { timeout: 30_000 });
}
