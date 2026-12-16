/**
 * Assistants (the "My Assistants" tab), for tests that create their own and for the janitor.
 *
 * The account may hold assistants this suite did not create. Nothing
 * here ever opens, edits, shares or deletes one: every function takes a NAME and acts only on a card with exactly that
 * name, deletion refuses unless the app's own confirmation dialog names that same assistant, and the janitor passes
 * only names that start with a run prefix.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { runAndWaitForBackend } from './backend.ts';
import { goToArea } from './nav.ts';

/** Cards in the list: each is a role=button whose accessible name is "<name>: <description>". */
const cards = (page: Page): Locator => page.locator('[role=button][aria-label*=":"]').filter({ has: page.getByRole('button', { name: 'Chat', exact: true }) });

/** Open the Assistants area on "My Assistants" and wait for the list to be there. */
export async function openMyAssistants(page: Page): Promise<void> {
  await goToArea(page, 'Assistants');
  await page.getByRole('button', { name: 'My Assistants', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Search assistants…' }), 'the assistants list did not open').toBeVisible();
  // The list fills in after the search box appears; wait until it has stopped changing.
  let last = -1;
  await expect.poll(async () => { const n = await cards(page).count(); const stable = n === last; last = n; return stable; }, { timeout: 15_000, intervals: [400] }).toBe(true);
}

/** Names of every assistant card ("<name>" from "<name>: <description>"), for reading only. */
export async function listAssistantNames(page: Page): Promise<string[]> {
  const labels = await cards(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  return labels.map((l) => l.split(': ')[0]);
}

/** The card with exactly this name (found by its own Delete button, so a similar name never matches). */
export const cardNamed = (page: Page, name: string): Locator => page.locator('[role=button]').filter({ has: page.getByRole('button', { name: `Delete ${name}`, exact: true }) });

/** Create an assistant that only the account owner can see, with the given name, and wait until it is in the list. */
export async function createAssistant(page: Page, a: { name: string; description: string; instructions: string }): Promise<void> {
  await page.getByRole('button', { name: 'New Assistant' }).click();
  const form = page.getByRole('dialog', { name: 'New Assistant' });
  await expect(form.getByRole('radio', { name: /Just for me/ }), 'the form should default to a private assistant').toBeChecked();
  await form.getByRole('textbox', { name: 'Name *' }).fill(a.name);
  await form.getByRole('textbox', { name: 'Description' }).fill(a.description);
  await form.getByRole('textbox', { name: 'Instructions / System Prompt' }).fill(a.instructions);
  await runAndWaitForBackend(page, async () => { await form.getByRole('button', { name: 'Create', exact: true }).click(); }, 'assistant create');
  await expect(form, 'the New Assistant form did not close after Create').toBeHidden({ timeout: 30_000 });
  await expect(cardNamed(page, a.name), `the new assistant "${a.name}" never appeared in the list`).toHaveCount(1, { timeout: 30_000 });
}

/** Open the edit form of the assistant called exactly `name`. */
export async function openEditForm(page: Page, name: string): Promise<Locator> {
  const card = cardNamed(page, name);
  expect(await card.count(), `expected exactly one assistant named "${name}"`).toBe(1);
  await card.hover();
  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  const form = page.getByRole('dialog').last();
  await expect(form, 'the edit form did not open').toBeVisible();
  return form;
}

/**
 * Delete the assistant called exactly `name`. Throws, deleting nothing, unless exactly one card has that name and
 * the app's confirmation dialog names that same assistant.
 */
export async function deleteAssistant(page: Page, name: string): Promise<void> {
  const card = cardNamed(page, name);
  const n = await card.count();
  if (n !== 1) throw new Error(`Expected exactly one assistant named "${name}", found ${n}. Nothing was deleted.`);
  await card.hover();
  // The card's own buttons only take clicks while it is hovered; a forced click would land on the card and start a chat.
  await page.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog, 'the delete confirmation did not appear').toContainText('Delete assistant?');
  const text = (await dialog.innerText()).replace(/\s+/g, ' ');
  if (!text.includes(`delete ${name}?`)) {
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    throw new Error(`The confirmation dialog did not name "${name}" (it said: ${text.slice(0, 120)}). It was cancelled and nothing was deleted.`);
  }
  await runAndWaitForBackend(page, async () => { await dialog.getByRole('button', { name: 'Delete', exact: true }).click(); await expect(dialog).toBeHidden(); }, 'assistant delete');
  await expect(card, `"${name}" is still listed after deleting it`).toHaveCount(0);
}
