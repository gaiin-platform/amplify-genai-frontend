/**
 * The Scheduled page (sidebar "Scheduled"), for tests that create their own scheduled task and for the janitor.
 *
 * Measured facts this is built around (probe against the dev app, 2026-12-15):
 *  - It is a full page, not a Settings dialog. The left list has one role=button row per task, whose accessible name is the task name
 *    and which holds a button named "Delete <task name>". The right pane is the New Task / Edit form.
 *  - Saving a task needs a target (Task Type + an assistant, action or workflow). The account's own assistants are not ours to use, so
 *    a test creates an assistant of its own and points the task at that one.
 *  - Delete has NO confirmation (no native dialog, no in-app dialog): one click on "Delete <name>" removes the row at once and sends
 *    delete-scheduled-task. The only protection is therefore that this file clicks the button whose name is exactly "Delete <name>".
 *  - The list is read once when the page mounts and starts out showing "No scheduled tasks yet" until that read returns, so an empty
 *    list that has not heard back yet is NOT a verdict. A delete only edits the page's own copy of the list, so only a fresh read
 *    (leave the page and come back) shows whether the server really dropped the task.
 *
 * SAFETY, not just style:
 *  - "Run Task" (spends model money) and "View Logs" exist only on a saved task. Nothing in this file clicks either, and `guardRuns`
 *    additionally aborts any execute-task request the page makes.
 *  - Every task this file saves has the Active switch OFF. The backend's 3-minute poller runs only active tasks, so an inactive task
 *    can never run. There is deliberately no option to save an active one.
 *  - The account may hold tasks this suite did not create. Nothing opens, edits or deletes one: every function takes a NAME.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { PREFIX_RE } from '../runId.ts';
import { opOfRequest, runAndWaitForBackend, watchOps, type OpSeen } from './backend.ts';
import { goToArea } from './nav.ts';

class DialogMismatch extends Error {}

const isListRead = (url: string, method: string, post: string | null): boolean => opOfRequest(url, method, post)?.op === '/list-scheduled-tasks';

/** A row of the task list, found by its own Delete button so a similar name never matches. */
export const taskRow = (page: Page, name: string): Locator => page.locator('[role=button]').filter({ has: page.getByRole('button', { name: `Delete ${name}`, exact: true }) });
const allRows = (page: Page): Locator => page.locator('[role=button]').filter({ has: page.getByRole('button', { name: /^Delete / }) });

/** Names of the tasks in the list (reading only). */
export async function listTaskNames(page: Page): Promise<string[]> {
  return (await allRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''))).filter(Boolean);
}

/**
 * Open the Scheduled page and wait for the list to have really loaded. If the page is already open it is left first (via "Back to
 * chat") so that coming back makes the page read the list again.
 */
export async function openScheduled(page: Page): Promise<void> {
  const back = page.getByRole('button', { name: 'Back to chat', exact: true });
  if (await back.isVisible().catch(() => false)) {
    await back.click();
    await expect(back, 'could not leave the Scheduled page').toBeHidden();
  }
  const read = page.waitForResponse((r) => isListRead(r.url(), r.request().method(), r.request().postData()), { timeout: 30_000 });
  await goToArea(page, 'Scheduled');
  const res = await read;
  if (res.status() >= 400) throw new Error(`The scheduled tasks list could not be read (HTTP ${res.status()}).`);
  await expect(page.getByRole('button', { name: 'New Task', exact: true }), 'the Scheduled page did not open').toBeVisible();
  let last = '';
  await expect
    .poll(async () => { const now = (await listTaskNames(page)).join('\n') + '|' + (await page.getByText('No scheduled tasks yet').isVisible().catch(() => false)); const stable = now === last; last = now; return stable; }, { timeout: 20_000, intervals: [700], message: 'the scheduled tasks list never settled' })
    .toBe(true);
}

/**
 * Wait, re-reading the list from the server on each lap, until `predicate` holds for the task names. A single read is never a verdict:
 * the list the page shows can be one that was read before a create, or edited locally by a delete.
 */
export async function waitForTaskNames(page: Page, predicate: (names: string[]) => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let names = await listTaskNames(page);
  while (!predicate(names)) {
    if (Date.now() > deadline) throw new Error(`${what} (still not true after ${timeoutMs / 1000}s; the list was: ${JSON.stringify(names.slice(0, 5))}${names.length > 5 ? ' ...' : ''})`);
    await page.waitForTimeout(2_500);
    await openScheduled(page);
    names = await listTaskNames(page);
  }
}

/** What the task runs. Only things THIS test made, or a harmless built-in tool, may be the target. */
export type Target =
  /** An assistant this test created (name starts with a run prefix). */
  | { kind: 'assistant'; name: string }
  /** A built-in agent tool from the catalogue, e.g. "Think" (does nothing). Saved inactive or not-yet-started, it never runs. */
  | { kind: 'api-action'; tool: string }
  /** An action set this test just built with createActionSet: the form already has it selected, so nothing is picked here. */
  | { kind: 'selected-action-set'; name: string };

export interface NewTask {
  name: string;
  description: string;
  instructions: string;
  /** One of the Frequency options, e.g. 'Weekly'. */
  frequency: 'Daily' | 'Weekly' | 'Biweekly' | 'Monthly' | 'Quarterly';
  /** Only for Weekly and Biweekly. */
  dayOfWeek?: string;
  target: Target;
  /**
   * Save the task ACTIVE, but only with a date range that starts at least a year from now (YYYY-MM-DD, see farFutureStart): the
   * scheduler skips a task until its start date (checked in the backend source), so it cannot run. Omit to save INACTIVE.
   */
  activeFrom?: string;
}

export const runsAs = (page: Page): Locator => page.getByRole('region', { name: 'Runs as' });
/** The select that picks the assistant. It has no accessible name; it is the second select under "Runs as", after Task Type. */
export const targetPicker = (page: Page): Locator => runsAs(page).getByRole('combobox').nth(1);
export const activeSwitch = (page: Page): Locator => page.getByRole('switch', { name: 'Active', exact: true });
/** The schedule sentence under the Schedule section, e.g. "Runs every Friday at 9:00 AM CST". */
export const scheduleSummary = (page: Page): Locator => page.getByText(/^Runs (every|on)/);
export const taskNameBox = (page: Page): Locator => page.getByRole('textbox', { name: 'Task Name' });
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const DAY_MS = 86_400_000;
/** A start date three years from now, as YYYY-MM-DD. */
export const farFutureStart = (now = new Date()): string => new Date(now.getTime() + 3 * 365 * DAY_MS).toISOString().slice(0, 10);
/** Throws unless `iso` is a YYYY-MM-DD date at least a year away: the only kind of start date that makes an active task safe. */
export function assertFarFuture(iso: string, now = Date.now()): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !(Date.parse(iso) - now >= 365 * DAY_MS)) throw new Error(`Refusing to make a task active with start date "${iso}": it must be YYYY-MM-DD and at least a year from now, or the scheduler could run it.`);
}

/** Give the open task a date range starting `iso` (checked far in the future) BEFORE anything can turn it active. */
async function setFutureStart(page: Page, iso: string): Promise<void> {
  assertFarFuture(iso);
  const range = page.getByRole('checkbox', { name: 'Set a date range' });
  if (!(await range.isChecked())) await range.check();
  const start = page.getByLabel('Start date', { exact: true });
  await start.fill(iso);
  await expect(start, 'the start date was not accepted').toHaveValue(iso);
}

/** Put the Active switch in the wanted state and prove it. Turning it ON requires a far-future start date to be set already. */
async function setActive(page: Page, on: boolean): Promise<void> {
  const active = activeSwitch(page);
  if (on) {
    const start = page.getByLabel('Start date', { exact: true });
    if (!(await page.getByRole('checkbox', { name: 'Set a date range' }).isChecked())) throw new Error('Refusing to turn Active on without a date range.');
    assertFarFuture(await start.inputValue());
  }
  if (((await active.getAttribute('aria-checked')) === 'true') !== on) await active.click();
  await expect(active, on ? 'the Active switch did not turn on' : 'the Active switch must be OFF before saving: an active task can be run by the scheduler').toHaveAttribute('aria-checked', String(on));
}

/** Click Save Task, wait for the backend to answer, and fail if the form refused (it shows a red alert) or the save was rejected. */
async function saveTask(page: Page, what: string): Promise<void> {
  await runAndWaitForBackend(page, async () => { await page.getByRole('button', { name: 'Save Task', exact: true }).click(); }, what);
  const refused = page.getByRole('alert').filter({ hasText: /\S/ });
  await page.waitForTimeout(600);
  if ((await refused.count()) > 0) throw new Error(`The ${what} was refused: ${(await refused.first().innerText()).slice(0, 120)}`);
  if ((await page.getByText(/^Failed to (save|update) task/).count()) > 0) throw new Error(`The ${what} failed (the app said so).`);
}

/**
 * Create a scheduled task and wait for the save to finish. It is saved INACTIVE unless `activeFrom` (a far-future start date) is
 * given. The task may take a moment to be listed: use waitForTaskNames. Throws, saving nothing, if the target is not ours.
 */
export async function createScheduledTask(page: Page, t: NewTask): Promise<void> {
  const g = t.target;
  if (g.kind === 'assistant' && !PREFIX_RE.test(g.name)) throw new Error(`Refusing to schedule "${g.name}": a test may only point a task at an assistant it created (name starts with a run prefix).`);
  if (g.kind === 'selected-action-set' && !PREFIX_RE.test(g.name)) throw new Error(`Refusing to schedule "${g.name}": a test may only point a task at an action set it created (name starts with a run prefix).`);
  if (g.kind === 'api-action' && !/^[A-Za-z_ ]+$/.test(g.tool)) throw new Error(`Refusing to pick the tool "${g.tool}".`);
  if (t.activeFrom) assertFarFuture(t.activeFrom);

  if (g.kind !== 'selected-action-set') { // the action-set builder has already opened the form
    await page.getByRole('button', { name: 'New Task', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New Task', level: 2 }), 'the New Task form did not open').toBeVisible();
  }
  await taskNameBox(page).fill(t.name);
  await page.getByRole('textbox', { name: 'Description' }).fill(t.description);
  await page.getByRole('textbox', { name: 'Task Instructions' }).fill(t.instructions);
  await page.getByRole('combobox', { name: 'Frequency' }).selectOption({ label: t.frequency });
  if (t.dayOfWeek) await page.getByRole('combobox', { name: 'Day of week' }).selectOption({ label: t.dayOfWeek });

  if (g.kind === 'assistant') {
    await expect(page.getByRole('combobox', { name: 'Task Type' })).toHaveValue('assistant');
    const picker = targetPicker(page);
    const matching = picker.locator('option').filter({ hasText: new RegExp(`^${escapeRe(g.name)}$`) });
    await expect(matching, `the assistant "${g.name}" is not offered as a target`).not.toHaveCount(0, { timeout: 15_000 });
    await picker.selectOption({ label: g.name });
  } else if (g.kind === 'api-action') {
    await page.getByRole('combobox', { name: 'Task Type' }).selectOption({ label: 'Action' });
    const tool = runsAs(page).getByText(g.tool, { exact: true }).first();
    await expect(tool, `the tool "${g.tool}" is not offered`).toBeVisible({ timeout: 20_000 });
    await tool.click();
    await expect(runsAs(page).getByText('Select Action', { exact: true }), 'no tool was selected').toHaveCount(0);
  } else {
    await expect(runsAs(page), `the action set "${g.name}" is not the selected target`).toContainText(g.name);
  }

  // Safety. Inactive by default (the form starts Active). Active only with a far-future start, set BEFORE the switch is turned on.
  if (t.activeFrom) { await setFutureStart(page, t.activeFrom); await setActive(page, true); } else await setActive(page, false);

  await saveTask(page, 'scheduled task create');
  // After a successful create the form turns into the editor of the saved task: its heading is the task name.
  await expect(page.getByRole('heading', { name: t.name, level: 2, exact: true }), 'the scheduled task was not saved').toBeVisible({ timeout: 20_000 });
}

/** Open the saved task called exactly `name` in the editor (reading only), and prove it is that one. */
export async function openTask(page: Page, name: string): Promise<void> {
  const row = taskRow(page, name);
  const n = await row.count();
  if (n !== 1) throw new Error(`Expected exactly one scheduled task named "${name}", found ${n}. Nothing was opened.`);
  await row.getByText(name, { exact: true }).click();
  await expect(page.getByText('Edit scheduled task'), 'the saved task did not open for editing').toBeVisible();
  await expect(taskNameBox(page), 'a different task opened').toHaveValue(name);
}

/**
 * Edit the task that is open in the editor (open it with openTask or create it first): change its description and/or make it ACTIVE
 * with a far-future start date. Throws if the editor is not showing `name`.
 */
export async function editScheduledTask(page: Page, name: string, changes: { description?: string; activeFrom?: string }): Promise<void> {
  await expect(taskNameBox(page), `the editor is not showing "${name}"`).toHaveValue(name);
  if (changes.description !== undefined) await page.getByRole('textbox', { name: 'Description' }).fill(changes.description);
  if (changes.activeFrom) { await setFutureStart(page, changes.activeFrom); await setActive(page, true); }
  await saveTask(page, 'scheduled task update');
}

/** The "no runs yet" message of the logs panel. */
export const noRunsYet = (page: Page): Locator => page.getByText('No execution logs found for this task');

/** Open View Logs of the task in the editor (read-only: it re-reads the task). This is the only button in this file named for the logs panel. */
export async function openLogs(page: Page): Promise<void> {
  await runAndWaitForBackend(page, async () => { await page.getByRole('button', { name: 'View Logs', exact: true }).click(); }, 'scheduled task logs');
  await expect(page.getByRole('button', { name: 'Manage Task', exact: true }), 'the logs panel did not open').toBeVisible();
  await expect(page.getByText('Loading execution logs…')).toBeHidden({ timeout: 20_000 });
}

/** Leave the logs panel and return to the task's editor. */
export async function closeLogs(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Manage Task', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save Task', exact: true })).toBeVisible();
}

/**
 * Delete the task called exactly `name`. A name that starts with a run prefix may be listed more than once (a retried test creates it
 * again): every copy is ours, so one is deleted per call; any other name must be listed exactly once. Returns only after a FRESH read
 * of the list no longer shows that copy. The app used to delete on the click; newer builds ask first in an in-page dialog, which is
 * confirmed only when it names this exact task (a native confirm too).
 */
export async function deleteScheduledTask(page: Page, name: string): Promise<void> {
  const copies = (await listTaskNames(page)).filter((n) => n === name).length;
  if (copies < 1) throw new Error(`Expected a scheduled task named "${name}", found none. Nothing was deleted.`);
  if (copies > 1 && !PREFIX_RE.test(name)) throw new Error(`Expected exactly one scheduled task named "${name}", found ${copies}. Nothing was deleted.`);

  let dismissed: string | undefined;
  const onDialog = async (d: { message(): string; accept(): Promise<void>; dismiss(): Promise<void> }) => {
    if (d.message().includes(`"${name}"`)) await d.accept();
    else { dismissed = d.message(); await d.dismiss(); }
  };
  page.on('dialog', onDialog);
  try {
    const row = taskRow(page, name).first();
    const button = row.getByRole('button', { name: `Delete ${name}`, exact: true });
    await row.scrollIntoViewIfNeeded();
    // The row's buttons only take clicks once the pointer has entered it: approach the way a person does.
    const at = await button.boundingBox();
    if (!at) throw new Error(`The Delete button of the scheduled task "${name}" has no position.`);
    await page.mouse.move(at.x - 200, at.y + at.height / 2, { steps: 5 });
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 6 });
    // Today's app deletes on the click itself. A newer app asks first, in an in-page dialog (ConfirmDialog, "Delete scheduled task?"):
    // that is answered only when it names THIS task; one that names another is cancelled. A native confirm we had to dismiss also cancels.
    const sent = runAndWaitForBackend(page, async () => {
      await button.click({ timeout: 10_000 });
      const ask = page.getByRole('dialog').filter({ hasText: 'Delete scheduled task?' });
      if (await ask.isVisible().catch(() => false) || await ask.waitFor({ state: 'visible', timeout: 1_500 }).then(() => true, () => false)) {
        const said = (await ask.innerText()).replace(/\s+/g, ' ');
        if (!said.includes(`"${name}"`)) { dismissed = said; await ask.getByRole('button', { name: 'Cancel', exact: true }).click(); throw new DialogMismatch(); }
        await ask.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(ask, 'the delete confirmation did not close').toBeHidden();
      }
      await page.waitForTimeout(400);
      if (dismissed !== undefined) throw new DialogMismatch();
    }, 'scheduled task delete');
    try { await sent; } catch (e) { if (e instanceof DialogMismatch) throw new Error(`The delete confirmation did not name "${name}" (it said: ${String(dismissed).slice(0, 120)}). It was dismissed and nothing was deleted.`); throw e; }
  } finally {
    page.off('dialog', onDialog);
  }
  // The page only removed the row from its own copy: ask the server again.
  await openScheduled(page);
  await waitForTaskNames(page, (names) => names.filter((n) => n === name).length <= copies - 1, `a copy of the scheduled task "${name}" is still listed after deleting it`);
}

/**
 * Make it impossible for this page to run a task: any execute-task request ("Run Task") is recorded and aborted. Returns what it
 * stopped, plus the full list of operations seen, so a test can show that no run was asked for. Call `stop()` when done.
 */
export async function guardRuns(page: Page): Promise<{ blocked: () => OpSeen[]; seen: () => OpSeen[]; stop: () => Promise<void> }> {
  const watch = watchOps(page);
  const blocked: OpSeen[] = [];
  const handler = async (route: { request(): { url(): string; method(): string; postData(): string | null }; abort(): Promise<void>; fallback(): Promise<void> }) => {
    const r = route.request();
    const op = opOfRequest(r.url(), r.method(), r.postData());
    if (op && /execute-task/i.test(op.path + op.op)) { blocked.push(op); await route.abort(); } else await route.fallback();
  };
  await page.route('**/api/requestOp', handler);
  return { blocked: () => [...blocked], seen: watch.seen, stop: async () => { watch.stop(); await page.unroute('**/api/requestOp', handler); } };
}
