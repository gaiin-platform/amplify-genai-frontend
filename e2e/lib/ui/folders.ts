/**
 * Sidebar folders (New UI). Folder controls appear on hover, and the row button's accessible name is
 * "<name> <chat count>", e.g. "e2e-20261215-ab12-folder 0".
 *
 * Observed on dev: a folder is NOT visible to a brand-new browser context (no request is sent when one is
 * created), so folders live in the browser. The spec checks that with a fresh context instead of assuming it.
 */
import { expect, type Locator, type Page } from '@playwright/test';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The row for a folder with exactly this name. */
export const folderRow = (page: Page, name: string): Locator => page.getByRole('button', { name: new RegExp(`^${esc(name)} \\d+$`) });

const controls = (page: Page, name: string): Locator => folderRow(page, name).locator('xpath=..');

export async function createFolder(page: Page, name: string): Promise<void> {
  const nf = page.getByRole('button', { name: 'New folder' }).first();
  await nf.hover({ force: true }); // the control sits under another element until the Recents header is hovered
  await nf.click({ force: true });
  const input = page.locator('input:focus');
  await expect(input, 'the new-folder name box did not take focus').toBeVisible();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(folderRow(page, name), 'the new folder is not in the sidebar').toBeVisible();
}

export async function renameFolder(page: Page, from: string, to: string): Promise<void> {
  await folderRow(page, from).hover();
  await controls(page, from).getByRole('button', { name: 'Rename folder' }).click({ force: true });
  const input = page.locator('input:focus');
  await expect(input, 'the rename box did not take focus').toBeVisible();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(to);
  await page.keyboard.press('Enter');
  await expect(folderRow(page, to), 'the renamed folder is not in the sidebar').toBeVisible();
  await expect(folderRow(page, from), 'the old name is still in the sidebar').toHaveCount(0);
}

/** Toggle pinning; returns whether it is pinned afterwards (the button flips between "Pin folder" and "Unpin folder"). */
export async function togglePin(page: Page, name: string): Promise<boolean> {
  await folderRow(page, name).hover();
  const c = controls(page, name);
  const wasPinned = await c.getByRole('button', { name: 'Unpin folder' }).isVisible().catch(() => false);
  await c.getByRole('button', { name: wasPinned ? 'Unpin folder' : 'Pin folder' }).click({ force: true });
  await expect(c.getByRole('button', { name: wasPinned ? 'Pin folder' : 'Unpin folder' })).toBeVisible();
  return !wasPinned;
}

/** Delete a folder through its confirmation, which must name exactly this folder. */
export async function deleteFolder(page: Page, name: string): Promise<void> {
  await folderRow(page, name).hover();
  await controls(page, name).getByRole('button', { name: 'Delete folder' }).click({ force: true });
  const dlg = page.getByRole('dialog', { name: 'Delete folder' });
  await expect(dlg, 'the delete confirmation did not appear').toBeVisible();
  const named = ((await dlg.locator('strong').first().innerText()) ?? '').trim();
  if (named !== name) {
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    throw new Error(`The delete dialog names "${named}", not the folder we meant; cancelled.`);
  }
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(folderRow(page, name), 'the folder is still in the sidebar after deleting').toHaveCount(0);
}

/** Names of folders in the sidebar that start with `prefix`. */
export async function foldersStartingWith(page: Page, prefix: string): Promise<string[]> {
  const labels = await page.getByRole('button', { name: new RegExp(`^${esc(prefix)}.* \\d+$`) }).evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
  return labels.map((l) => l.replace(/\s+\d+$/, ''));
}
