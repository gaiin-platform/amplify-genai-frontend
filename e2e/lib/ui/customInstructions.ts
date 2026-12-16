/**
 * Settings > Custom Instructions (New UI). Unlike folders and prompt templates, instructions are saved to the
 * account, and the one marked Active is added to EVERY conversation. So a leftover here changes unrelated tests
 * and real chats, and these helpers are built around never leaving one behind.
 *
 * Rows are matched through the app's own "Delete instruction" confirmation, which names the instruction it
 * will delete: a delete is only confirmed when that name is the one we meant.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { closeSettings, goToArea, openSettingsSection, settingsDialog } from './nav.ts';
import { runAndWaitForBackend } from './backend.ts';

const group = (page: Page): Locator => settingsDialog(page).getByRole('group', { name: /Active custom instruction/ });
const deleteButtons = (page: Page): Locator => group(page).getByRole('button', { name: 'Delete', exact: true });
const confirmDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Delete instruction' });

/** Open Settings (the sidebar's Customize button) on the Custom Instructions section and wait for it to load. */
export async function openCustomInstructions(page: Page): Promise<void> {
  await goToArea(page, 'Customize');
  await openSettingsSection(page, 'Custom Instructions');
  const dlg = settingsDialog(page);
  await expect(dlg.getByRole('heading', { name: 'Custom Instructions', level: 2 })).toBeVisible();
  await expect(group(page), 'the instruction list did not load').toBeVisible();
}

export { closeSettings };

/** True when "None" is the active instruction (nothing is being added to chats). */
export async function noneIsActive(page: Page): Promise<boolean> {
  return group(page).getByRole('radio', { name: /^None\b/ }).isChecked();
}

/** The name an instruction row would be deleted under, read from the app's own confirmation (then cancelled). */
async function peekName(page: Page, index: number): Promise<string> {
  await deleteButtons(page).nth(index).click();
  const dlg = confirmDialog(page);
  await expect(dlg, 'the delete confirmation did not appear').toBeVisible();
  const name = ((await dlg.locator('strong').first().innerText()) ?? '').trim();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  return name;
}

/** Names of every instruction on the account, in list order. Throws if the list cannot be read. */
export async function listInstructionNames(page: Page): Promise<string[]> {
  const n = await deleteButtons(page).count();
  const names: string[] = [];
  for (let i = 0; i < n; i++) names.push(await peekName(page, i));
  return names;
}

/** Create an instruction. Waits until the server has saved it and the list shows it. NOTE: the new one becomes Active. */
export async function createInstruction(page: Page, name: string, content: string): Promise<void> {
  const dlg = settingsDialog(page);
  await dlg.getByRole('button', { name: /^(New Instruction|New)$/ }).first().click();
  await dlg.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await dlg.getByRole('textbox', { name: 'Instructions', exact: true }).fill(content);
  await runAndWaitForBackend(page, () => dlg.getByRole('button', { name: 'Create', exact: true }).click(), 'save');
  await expect(group(page).getByRole('radio', { name: new RegExp(`^${escapeRe(name)}\\b`) }), 'the new instruction is not in the list').toBeVisible();
}

/**
 * Delete every instruction whose name satisfies `match`, highest row first. Each one is confirmed only if the
 * app's dialog names exactly the instruction we read. Returns the names deleted.
 */
export async function deleteInstructionsWhere(page: Page, match: (name: string) => boolean): Promise<string[]> {
  const deleted: string[] = [];
  for (let i = (await deleteButtons(page).count()) - 1; i >= 0; i--) {
    await deleteButtons(page).nth(i).click();
    const dlg = confirmDialog(page);
    await expect(dlg, 'the delete confirmation did not appear').toBeVisible();
    const name = ((await dlg.locator('strong').first().innerText()) ?? '').trim();
    if (!match(name)) {
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      await expect(dlg).toBeHidden();
      continue;
    }
    await runAndWaitForBackend(
      page,
      async () => {
        await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(dlg).toBeHidden();
      },
      'delete',
    );
    deleted.push(name);
  }
  return deleted;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
