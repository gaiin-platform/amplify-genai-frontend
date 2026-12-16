/**
 * Action sets, as reached from the Scheduled page (Task Type "Action" > "Action Set" / "+ Create Action Set"), for the scheduled-task
 * test and for the janitor.
 *
 * Measured facts this is built around (probe against the dev app, 2026-12-16):
 *  - "+ Create Action Set" builds a set from the tools it lists. A set that wraps ONE harmless built-in agent tool ("Think", which does
 *    nothing) is enough. "Save Action Set & Use" saves it to the account (user-data put) and selects it as the task's target.
 *  - The "Action Set" list shows each saved set as a row (first span = its name) with a trash button (title "Delete action set") that is
 *    hidden until the pointer is in the row. Deleting asks with the browser's NATIVE confirm, whose text does NOT name the set
 *    ("Are you sure you want to delete this action set?"), so the message cannot prove which set is being deleted.
 *
 * Because the dialog cannot be checked, safety is built differently here: only a run-prefixed name is ever accepted, the click is
 * inside the one row with exactly that name, the confirm is answered only while that click is in flight, and afterwards the sets that
 * are NOT ours must be exactly what they were (one that vanished means the wrong one was deleted, and that is reported).
 * Nothing opens, edits or deletes a set this suite did not create.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { PREFIX_RE } from '../runId.ts';
import { runAndWaitForBackend } from './backend.ts';
import { openScheduled, runsAs } from './scheduled.ts';

const rows = (page: Page): Locator => runsAs(page).locator('div.group');
/** The row of the saved set with exactly this name. */
const setRow = (page: Page, name: string): Locator => rows(page).filter({ has: page.getByText(name, { exact: true }) });

/** Names of the saved action sets in the "Action Set" list (reading only). */
export async function listActionSetNames(page: Page): Promise<string[]> {
  return (await rows(page).evaluateAll((els) => els.map((e) => (e.querySelector('span')?.textContent ?? '').trim()))).filter(Boolean);
}

/** Open the Scheduled page on Task Type "Action" > "Action Set" and wait for the saved sets to have loaded and settled. */
export async function openActionSets(page: Page): Promise<void> {
  await openScheduled(page);
  await page.getByRole('combobox', { name: 'Task Type' }).selectOption({ label: 'Action' });
  await runsAs(page).getByRole('button', { name: /^Action Set/ }).click();
  await expect(runsAs(page).getByText('Loading action sets...'), 'the action sets never finished loading').toBeHidden({ timeout: 20_000 });
  let last = '';
  await expect.poll(async () => { const now = (await listActionSetNames(page)).join('\n') + '|' + (await runsAs(page).getByText('No saved action sets found').isVisible().catch(() => false)); const stable = now === last; last = now; return stable; }, { timeout: 20_000, intervals: [700], message: 'the action set list never settled' }).toBe(true);
}

/**
 * Wait, re-reading the list from the server on each lap, until `predicate` holds. A single read is never a verdict: the list can lag.
 */
export async function waitForActionSetNames(page: Page, predicate: (names: string[]) => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let names = await listActionSetNames(page);
  while (!predicate(names)) {
    if (Date.now() > deadline) throw new Error(`${what} (still not true after ${timeoutMs / 1000}s; the list was: ${JSON.stringify(names.slice(0, 5))}${names.length > 5 ? ' ...' : ''})`);
    await page.waitForTimeout(2_500);
    await openActionSets(page);
    names = await listActionSetNames(page);
  }
}

/**
 * Build an action set with this name from one built-in tool, save it, and leave the New Task form open with it selected as the target.
 * Continue with createScheduledTask({ target: { kind: 'selected-action-set', name } }).
 */
export async function createActionSet(page: Page, name: string, tool = 'Think'): Promise<void> {
  if (!PREFIX_RE.test(name)) throw new Error(`Refusing to create the action set "${name}": a test's action sets must start with a run prefix.`);
  await page.getByRole('button', { name: 'New Task', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New Task', level: 2 }), 'the New Task form did not open').toBeVisible();
  await page.getByRole('combobox', { name: 'Task Type' }).selectOption({ label: 'Action' });
  const section = runsAs(page);
  await section.getByRole('button', { name: /Create Action Set/ }).click();
  await section.getByRole('button', { name: 'Browse raw actions' }).click();
  const item = section.getByText(tool, { exact: true }).first();
  await expect(item, `the tool "${tool}" is not offered`).toBeVisible({ timeout: 20_000 });
  await item.click();
  await section.getByPlaceholder('Action set name (required)').fill(name);
  await runAndWaitForBackend(page, async () => { await section.getByRole('button', { name: 'Save Action Set & Use' }).click(); }, 'action set create');
  await expect(section.getByText(name, { exact: true }), `the action set "${name}" was not selected after saving`).toBeVisible({ timeout: 20_000 });
}

/**
 * Delete the action set called exactly `name` (it must start with a run prefix). One copy per call: copies of our own name are all
 * ours. Returns only after a FRESH read shows one fewer copy and every set that is not ours unchanged.
 */
export async function deleteActionSet(page: Page, name: string): Promise<void> {
  if (!PREFIX_RE.test(name)) throw new Error(`Refusing to delete the action set "${name}": only run-prefixed action sets are ever deleted.`);
  const before = await listActionSetNames(page);
  const copies = before.filter((n) => n === name).length;
  if (copies < 1) throw new Error(`Expected an action set named "${name}", found none. Nothing was deleted.`);
  const othersBefore = before.filter((n) => !PREFIX_RE.test(n)).sort();

  let armed = false;
  let refused = false;
  const said: string[] = [];
  const onDialog = async (d: { type(): string; message(): string; accept(): Promise<void>; dismiss(): Promise<void> }) => {
    said.push(d.message());
    if (armed && d.type() === 'confirm' && /delete this action set/i.test(d.message())) { armed = false; await d.accept(); } else { refused = true; await d.dismiss(); }
  };
  page.on('dialog', onDialog);
  try {
    const row = setRow(page, name).first();
    await row.scrollIntoViewIfNeeded();
    const at = await row.boundingBox();
    if (!at) throw new Error(`The action set "${name}" has no position.`);
    // The row's trash button only appears once the pointer is in the row: approach the way a person does.
    await page.mouse.move(at.x - 150, at.y + at.height / 2, { steps: 5 });
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 6 });
    const trash = row.locator('button[title="Delete action set"]');
    armed = true;
    try {
      await runAndWaitForBackend(page, async () => {
        await trash.click({ timeout: 10_000 });
        await page.waitForTimeout(500);
        if (refused) throw new Error('a confirmation other than the expected one was dismissed');
      }, 'action set delete');
    } catch (e) {
      throw new Error(`Deleting the action set "${name}" did not go through (dialogs seen: ${JSON.stringify(said)}): ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
  } finally {
    armed = false;
    page.off('dialog', onDialog);
  }
  const changed = (others: string[]) => `Deleting "${name}" changed the action sets that are not ours (before: ${JSON.stringify(othersBefore)}, after: ${JSON.stringify(others)}). The wrong set may have been deleted.`;
  await openActionSets(page);
  await waitForActionSetNames(page, (names) => {
    // A list that lags still shows what was deleted; it never hides something that was not. So a set that is not ours and is missing now is an error at once.
    const others = names.filter((n) => !PREFIX_RE.test(n)).sort();
    if (othersBefore.some((n) => !others.includes(n))) throw new Error(changed(others));
    return names.filter((n) => n === name).length <= copies - 1;
  }, `a copy of the action set "${name}" is still listed after deleting it`);
}
