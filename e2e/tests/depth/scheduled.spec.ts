/**
 * Create a scheduled task of our own and delete it. A task has to point at an assistant, and the account's own assistants are not ours
 * to use, so the test first creates an assistant of its own and schedules THAT one.
 *
 * SAFETY (read before changing anything here):
 *  - The task is saved INACTIVE (createScheduledTask enforces it). The backend's scheduler runs only active tasks, so this task can never
 *    run on its own, and nothing here clicks "Run Task" or "View Logs".
 *  - guardRuns aborts any execute-task request the page makes, and the test fails if it saw one. A run spends model money.
 *  - The names carry the run prefix, so the janitor can remove both items if this test is killed. Deleting a task has no confirmation in
 *    the app; the helper clicks only the button named exactly "Delete <name>".
 *  - The tasks and assistants the account already holds (not ours) are read (names only), never opened, edited or deleted, and must be
 *    the same before and after.
 */
import { expect, test } from '../../fixtures/test.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { PREFIX_RE } from '../../lib/runId.ts';
import { createAssistant, deleteAssistant, listAssistantNames, openMyAssistants } from '../../lib/ui/assistants.ts';
import { activeSwitch, closeLogs, createScheduledTask, deleteScheduledTask, editScheduledTask, farFutureStart, guardRuns, listTaskNames, noRunsYet, openLogs, openScheduled, openTask, runsAs, scheduleSummary, targetPicker, taskNameBox, taskRow, waitForTaskNames } from '../../lib/ui/scheduled.ts';
import { createActionSet, deleteActionSet, listActionSetNames, openActionSets, waitForActionSetNames } from '../../lib/ui/scheduledActionSets.ts';

const notOurs = (names: string[]) => names.filter((n) => !PREFIX_RE.test(n)).sort();

/** Delete every copy of our own task, bounded: 5 attempts. Throws if one is still listed (the janitor can then remove it). */
async function removeTask(page: import('@playwright/test').Page, name: string): Promise<void> {
  await openScheduled(page);
  const copies = async () => (await listTaskNames(page)).filter((n) => n === name).length;
  for (let attempt = 0; attempt < 5 && (await copies()) > 0; attempt++) await deleteScheduledTask(page, name);
  if ((await copies()) > 0) throw new Error(`the scheduled task "${name}" is still listed after 5 delete attempts. Run "npm run janitor -- --apply".`);
}

test.describe('scheduled tasks (creates and deletes its own, never runs one)', () => {
  test('a task can be created inactive, found, kept across a reload and deleted; no run is asked for and nothing else changes', { tag: ['@scheduled', '@side-effect'], annotation: [{ type: 'svc', description: 'agent-loop' }, ...covers('scheduled.create-delete@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = app;
    await app.open();
    await app.requireArea('Scheduled'); // skips on a deployment without scheduled tasks, before anything is created
    const task = `${app.prefix}task`;
    const assistant = `${app.prefix}task-target`;
    const description = 'automated test, safe to delete';
    const instructions = 'Reply with exactly one word: pong';

    await app.open();
    const guard = await guardRuns(page);
    let failure: unknown;
    let assistantMade = false;
    let taskMade = false;
    let assistantsBefore: string[] | undefined;
    let tasksBefore: string[] | undefined;
    try {
      app.phase('before');
      // Lists lag: a prefixed item deleted a minute ago can still be listed, then vanish. Give it time before calling it a leftover.
      await expect.poll(async () => { await openMyAssistants(page); return (await listAssistantNames(page)).filter((n) => PREFIX_RE.test(n)); }, { timeout: 45_000, intervals: [3_000], message: 'a test assistant from an earlier run is still listed. Run "npm run janitor -- --apply"' }).toEqual([]);
      assistantsBefore = notOurs(await listAssistantNames(page));
      await openScheduled(page);
      await waitForTaskNames(page, (names) => !names.some((n) => PREFIX_RE.test(n)), 'a test scheduled task from an earlier run is still listed. Run "npm run janitor -- --apply"', 45_000);
      tasksBefore = notOurs(await listTaskNames(page));

      app.track('assistant', assistant, 'scheduled-task target; matched by exact name');
      app.track('scheduled-task', task, 'scheduled task create/delete test; matched by exact name; saved inactive');

      app.phase('create the target assistant');
      await openMyAssistants(page);
      await createAssistant(page, { name: assistant, description, instructions });
      assistantMade = true;

      app.phase('create the task (inactive)');
      await openScheduled(page);
      await createScheduledTask(page, { name: task, description, instructions, frequency: 'Weekly', dayOfWeek: 'Friday', target: { kind: 'assistant', name: assistant } });
      taskMade = true;
      await expect(scheduleSummary(page), 'the schedule sentence did not follow Weekly + Friday').toHaveText(/^Runs every Friday at 9:00 AM/);
      await waitForTaskNames(page, (names) => names.includes(task), `the new task "${task}" never appeared in the list`);
      await expect(taskRow(page, task), 'the new task should be listed as Inactive').toContainText('Inactive');

      app.phase('persists across a reload');
      await app.open();
      await openScheduled(page);
      await waitForTaskNames(page, (names) => names.includes(task), 'the task is gone after a reload, so it was not saved to the account');
      await taskRow(page, task).getByText(task, { exact: true }).click();
      await expect(page.getByText('Edit scheduled task'), 'the saved task did not open for editing').toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Task Name' })).toHaveValue(task);
      await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue(description);
      await expect(page.getByRole('textbox', { name: 'Task Instructions' })).toHaveValue(instructions);
      const selectedText = (sel: ReturnType<typeof page.getByRole>) => sel.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.text ?? '');
      expect(await selectedText(page.getByRole('combobox', { name: 'Frequency' })), 'the frequency was not kept').toBe('Weekly');
      expect(await selectedText(page.getByRole('combobox', { name: 'Day of week' })), 'the day of week was not kept').toBe('Friday');
      expect(await selectedText(targetPicker(page)), 'the target assistant was not kept').toBe(assistant);
      await expect(activeSwitch(page), 'the task came back active, but it was saved inactive').toHaveAttribute('aria-checked', 'false');
      await expect(scheduleSummary(page), 'the saved schedule sentence is wrong after a reload').toHaveText(/^Runs every Friday at 9:00 AM/);
    } catch (e) {
      if (e instanceof Error) e.message = `[during "${app.currentPhase()}"] ${e.message}`;
      failure = e;
    } finally {
      // Cleanup has its own time and its own bounded loops: a test timeout would otherwise kill it and leave the items behind.
      app.phase('cleanup');
      try {
        if (taskMade || failure) {
          await app.open().catch(() => undefined);
          await openScheduled(page);
          const copies = async () => (await listTaskNames(page)).filter((n) => n === task).length;
          for (let attempt = 0; attempt < 5 && (await copies()) > 0; attempt++) await deleteScheduledTask(page, task);
          if ((await copies()) > 0) throw new Error(`the scheduled task "${task}" is still listed after 5 delete attempts. Run "npm run janitor -- --apply".`);
        }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: `task: ${String(cleanupError).slice(0, 280)}` });
        failure ??= cleanupError;
      }
      try {
        if (assistantMade || failure) {
          await app.open().catch(() => undefined);
          await openMyAssistants(page);
          if ((await listAssistantNames(page)).includes(assistant)) await deleteAssistant(page, assistant);
        }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: `assistant: ${String(cleanupError).slice(0, 280)}` });
        failure ??= cleanupError;
      }
    }

    // What the page asked the backend for, whether or not the test passed.
    const asked = guard.seen().map((o) => `${o.path}${o.op}`);
    await guard.stop();
    expect(guard.blocked(), 'the page asked to RUN a task (execute-task); it was aborted').toEqual([]);
    expect(asked.filter((o) => /execute-task/.test(o)), 'a run request was sent').toEqual([]);
    if (failure) throw failure;
    expect(asked.filter((o) => o.endsWith('/create-scheduled-task')), 'the watcher did not see the create, so it proves nothing about runs').toHaveLength(1);
    expect(asked.filter((o) => o.endsWith('/delete-scheduled-task')).length, 'the watcher did not see the delete').toBeGreaterThanOrEqual(1);

    app.phase('verify clean');
    await app.open();
    await openScheduled(page);
    await waitForTaskNames(page, (names) => !names.includes(task), 'the task is still listed after it was deleted');
    // Only items that are NOT ours are compared: prefixed names from other runs can appear or vanish with the lag.
    expect(notOurs(await listTaskNames(page)), "the account's other scheduled tasks changed: something other than the test task was added or removed").toEqual(tasksBefore);
    await expect.poll(async () => { await openMyAssistants(page); return (await listAssistantNames(page)).includes(assistant); }, { timeout: 60_000, intervals: [3_000], message: 'the test assistant is still listed after it was deleted' }).toBe(false);
    expect(notOurs(await listAssistantNames(page)), "the account's own assistants changed: something other than the test assistant was added or removed").toEqual(assistantsBefore);
  });
  test('an action-set task: built from its own action set, edited, made ACTIVE with a far-future start, shown in View Logs with no runs, and deleted with its set', { tag: ['@scheduled', '@side-effect'], annotation: [{ type: 'svc', description: 'agent-loop' }, ...covers('scheduled.action-set-task@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(540_000);
    const { page } = app;
    await app.open();
    await app.requireArea('Scheduled'); // skips on a deployment without scheduled tasks, before anything is created
    const task = `${app.prefix}set-task`;
    const set = `${app.prefix}set`;
    const start = farFutureStart();
    const edited = 'edited by the test';

    await app.open();
    const guard = await guardRuns(page);
    let failure: unknown;
    let setMade = false;
    let taskMade = false;
    let setsBefore: string[] | undefined;
    let tasksBefore: string[] | undefined;
    try {
      app.phase('before');
      await openActionSets(page);
      await waitForActionSetNames(page, (names) => !names.some((n) => PREFIX_RE.test(n)), 'a test action set from an earlier run is still listed. Run "npm run janitor -- --apply"', 45_000);
      setsBefore = notOurs(await listActionSetNames(page));
      await openScheduled(page);
      await waitForTaskNames(page, (names) => !names.some((n) => PREFIX_RE.test(n)), 'a test scheduled task from an earlier run is still listed. Run "npm run janitor -- --apply"', 45_000);
      tasksBefore = notOurs(await listTaskNames(page));
      app.track('action-set', set, 'wraps the harmless built-in tool "Think"; matched by exact name');
      app.track('scheduled-task', task, 'action-set task; saved inactive, later active with a far-future start; matched by exact name');

      app.phase('build the action set');
      await openScheduled(page);
      await createActionSet(page, set);
      setMade = true;

      app.phase('create the task (inactive)');
      await createScheduledTask(page, { name: task, description: 'automated test, safe to delete', instructions: 'Think about nothing.', frequency: 'Daily', target: { kind: 'selected-action-set', name: set } });
      taskMade = true;
      await waitForTaskNames(page, (names) => names.includes(task), `the new task "${task}" never appeared in the list`);
      await expect(taskRow(page, task).getByText('Inactive', { exact: true }), 'the new task should be listed as Inactive').toBeVisible();

      app.phase('edit it');
      await openTask(page, task);
      await editScheduledTask(page, task, { description: edited });

      app.phase('make it active (start date years away, so the scheduler skips it)');
      await editScheduledTask(page, task, { activeFrom: start });
      await waitForTaskNames(page, (names) => names.includes(task), 'the task disappeared after editing');
      await expect(taskRow(page, task).getByText('Active', { exact: true }), 'the edited task should be listed as Active').toBeVisible();

      app.phase('edit and active survive a reload');
      await app.open();
      await openScheduled(page);
      await waitForTaskNames(page, (names) => names.includes(task), 'the task is gone after a reload');
      await openTask(page, task);
      await expect(page.getByRole('textbox', { name: 'Description' }), 'the edit was not saved').toHaveValue(edited);
      await expect(activeSwitch(page), 'the task did not come back active').toHaveAttribute('aria-checked', 'true');
      await expect(page.getByRole('checkbox', { name: 'Set a date range' })).toBeChecked();
      await expect(page.getByLabel('Start date', { exact: true }), 'the far-future start date was not kept').toHaveValue(start);
      await expect(scheduleSummary(page)).toHaveText(/^Runs every day at 9:00 AM from /);
      await expect(runsAs(page), 'the task does not point at its action set').toContainText(set);
      await expect(page.getByRole('combobox', { name: 'Task Type' })).toHaveValue('actions');

      app.phase('View Logs');
      await openLogs(page);
      await expect(noRunsYet(page), 'the active task has a run on record: it must never have been run').toBeVisible();
      await closeLogs(page);
      await expect(taskNameBox(page)).toHaveValue(task);
    } catch (e) {
      if (e instanceof Error) e.message = `[during "${app.currentPhase()}"] ${e.message}`;
      failure = e;
    } finally {
      app.phase('cleanup');
      try {
        if (taskMade || failure) { await app.open().catch(() => undefined); await removeTask(page, task); }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: `task: ${String(cleanupError).slice(0, 280)}` });
        failure ??= cleanupError;
      }
      try {
        if (setMade || failure) {
          await app.open().catch(() => undefined);
          await openActionSets(page);
          for (let attempt = 0; attempt < 5 && (await listActionSetNames(page)).includes(set); attempt++) await deleteActionSet(page, set);
          if ((await listActionSetNames(page)).includes(set)) throw new Error(`the action set "${set}" is still listed after 5 delete attempts. Run "npm run janitor -- --apply".`);
        }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: `action set: ${String(cleanupError).slice(0, 280)}` });
        failure ??= cleanupError;
      }
    }

    const asked = guard.seen().map((o) => `${o.path}${o.op}`);
    await guard.stop();
    expect(guard.blocked(), 'the page asked to RUN a task (execute-task); it was aborted').toEqual([]);
    expect(asked.filter((o) => /execute-task/.test(o)), 'a run request was sent').toEqual([]);
    if (failure) throw failure;
    expect(asked.filter((o) => o.endsWith('/create-scheduled-task')), 'the watcher did not see the create').toHaveLength(1);
    expect(asked.filter((o) => o.endsWith('/update-scheduled-task')).length, 'the watcher did not see both edits').toBeGreaterThanOrEqual(2);
    expect(asked.filter((o) => o.endsWith('/delete-scheduled-task')).length, 'the watcher did not see the task delete').toBeGreaterThanOrEqual(1);

    app.phase('verify clean');
    await app.open();
    await openScheduled(page);
    await waitForTaskNames(page, (names) => !names.includes(task), 'the task is still listed after it was deleted');
    expect(notOurs(await listTaskNames(page)), "the account's other scheduled tasks changed").toEqual(tasksBefore);
    await openActionSets(page);
    await waitForActionSetNames(page, (names) => !names.includes(set), 'the action set is still listed after it was deleted');
    expect(notOurs(await listActionSetNames(page)), "the account's other action sets changed").toEqual(setsBefore);
  });

  test('an API Action task: points at the built-in "Think" tool, is saved inactive, kept across a reload and deleted', { tag: ['@scheduled', '@side-effect'], annotation: [{ type: 'svc', description: 'agent-loop' }, ...covers('scheduled.api-action-task@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = app;
    await app.open();
    await app.requireArea('Scheduled'); // skips on a deployment without scheduled tasks, before anything is created
    const task = `${app.prefix}tool-task`;

    await app.open();
    const guard = await guardRuns(page);
    let failure: unknown;
    let taskMade = false;
    let tasksBefore: string[] | undefined;
    try {
      app.phase('before');
      await openScheduled(page);
      await waitForTaskNames(page, (names) => !names.some((n) => PREFIX_RE.test(n)), 'a test scheduled task from an earlier run is still listed. Run "npm run janitor -- --apply"', 45_000);
      tasksBefore = notOurs(await listTaskNames(page));
      app.track('scheduled-task', task, 'API Action task on the built-in tool "Think"; saved inactive; matched by exact name');

      app.phase('create the task (inactive)');
      await createScheduledTask(page, { name: task, description: 'automated test, safe to delete', instructions: 'Think about nothing.', frequency: 'Daily', target: { kind: 'api-action', tool: 'Think' } });
      taskMade = true;
      await waitForTaskNames(page, (names) => names.includes(task), `the new task "${task}" never appeared in the list`);
      await expect(taskRow(page, task).getByText('Inactive', { exact: true })).toBeVisible();

      app.phase('persists across a reload');
      await app.open();
      await openScheduled(page);
      await waitForTaskNames(page, (names) => names.includes(task), 'the task is gone after a reload');
      await openTask(page, task);
      await expect(page.getByRole('combobox', { name: 'Task Type' }), 'the task type was not kept').toHaveValue('actions');
      await expect(runsAs(page), 'the tool was not kept').toContainText(/think/i);
      await expect(activeSwitch(page), 'the task came back active, but it was saved inactive').toHaveAttribute('aria-checked', 'false');
    } catch (e) {
      if (e instanceof Error) e.message = `[during "${app.currentPhase()}"] ${e.message}`;
      failure = e;
    } finally {
      app.phase('cleanup');
      try {
        if (taskMade || failure) { await app.open().catch(() => undefined); await removeTask(page, task); }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: `task: ${String(cleanupError).slice(0, 280)}` });
        failure ??= cleanupError;
      }
    }
    const asked = guard.seen().map((o) => `${o.path}${o.op}`);
    await guard.stop();
    expect(guard.blocked(), 'the page asked to RUN a task (execute-task); it was aborted').toEqual([]);
    expect(asked.filter((o) => /execute-task/.test(o)), 'a run request was sent').toEqual([]);
    if (failure) throw failure;
    expect(asked.filter((o) => o.endsWith('/create-scheduled-task')), 'the watcher did not see the create').toHaveLength(1);

    app.phase('verify clean');
    await app.open();
    await openScheduled(page);
    await waitForTaskNames(page, (names) => !names.includes(task), 'the task is still listed after it was deleted');
    expect(notOurs(await listTaskNames(page)), "the account's other scheduled tasks changed").toEqual(tasksBefore);
  });
});
