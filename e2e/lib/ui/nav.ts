import { expect, type Locator, type Page } from '@playwright/test';

/** Sidebar areas (New UI). Customize opens the settings modal rather than a page. */
export type Area = 'Chats' | 'Assistants' | 'Library' | 'Customize' | 'Workflows' | 'Notebook' | 'Scheduled';

export const SETTINGS_SECTIONS = [
  'General',
  'Account',
  'Usage',
  'API Access',
  'Prompt Templates',
  'Custom Instructions',
  'Skills',
  'Connectors',
  'MCP Servers',
  'Sidebar Items',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const becomes = (l: Locator, timeout: number) => l.first().waitFor({ state: 'visible', timeout }).then(() => true, () => false);

/**
 * Does the signed-in app offer this sidebar area? `undefined` means "cannot tell" (the app shell never came up), which
 * must fail a test, not skip it. `false` means the shell is up and the area is not offered: a deployment can switch a
 * feature off.
 */
export async function areaOffered(page: Page, area: Area, timeouts = { shell: 15_000, area: 5_000 }): Promise<boolean | undefined> {
  if (!(await becomes(page.locator('button[aria-controls="account-menu"]'), timeouts.shell))) return undefined;
  return becomes(page.getByRole('button', { name: area, exact: true }), timeouts.area);
}

/** The same for a Settings section, looked for inside the open settings dialog. */
export async function sectionOffered(dialog: Locator, section: SettingsSection, timeout = 5_000): Promise<boolean> {
  return becomes(dialog.getByRole('button', { name: section, exact: true }), timeout);
}

export async function goToArea(page: Page, area: Area): Promise<void> {
  await page.getByRole('button', { name: area, exact: true }).first().click();
}

/** The settings dialog (also what "Customize" opens). */
export const settingsDialog = (page: Page): Locator => page.getByRole('dialog').first();

export async function openSettings(page: Page): Promise<Locator> {
  await page.locator('button[aria-controls="account-menu"]').first().click();
  await page.getByRole('menuitem', { name: /settings/i }).first().click();
  const dlg = settingsDialog(page);
  await expect(dlg.getByRole('heading', { level: 2 }).first(), 'the settings dialog did not open').toBeVisible();
  return dlg;
}

export async function openSettingsSection(page: Page, section: SettingsSection): Promise<Locator> {
  const dlg = settingsDialog(page);
  await dlg.getByRole('button', { name: section, exact: true }).first().click();
  return dlg;
}

/** Close the settings dialog with its own Close button and wait for it to go. */
export async function closeSettings(page: Page): Promise<void> {
  const dlg = settingsDialog(page);
  if (await dlg.isVisible().catch(() => false)) {
    await dlg.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(dlg).toBeHidden();
  }
}

/** Return to the empty "new chat" home screen. */
export async function goHome(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New chat' }).first().click();
}
