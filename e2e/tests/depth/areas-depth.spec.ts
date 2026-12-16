/**
 * The nested features inside each area, beyond "the page opens": tabs, search, sorting, and the New ... forms that
 * open, gate their submit button, and cancel. Nothing is saved, created, uploaded or connected.
 *
 * The account holds assistants and library files this suite did not create. These tests read and search those lists
 * but never open, edit, share, download or delete one: filtering is done with a string that matches nothing.
 */
import { expect, test } from '../../fixtures/test.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { goToArea } from '../../lib/ui/nav.ts';

const TAGS = ['@areas', '@readonly'];
const NOTHING = 'zzz-matches-nothing-0000';

test.describe('areas, nested features', () => {
  test.beforeEach(async ({ app }) => {
    await app.open();
  });

  test('Assistants: every tab the deployment offers opens, search filters the list and clearing it brings the list back, and the New Assistant form opens and cancels', { tag: TAGS, annotation: [{ type: 'svc', description: 'assistants' }, ...covers('assistants.list@flow', 'assistants.create-delete@loads')] }, async ({ app }, testInfo) => {
    const { page } = app;
    await goToArea(page, 'Assistants');
    // "My Assistants" is the core tab and must exist. The other four are features a deployment can switch off: each one that is
    // offered is opened and checked, each one that is not is named in the report instead of failing someone else's deployment.
    await expect(page.getByRole('button', { name: 'My Assistants', exact: true }), 'the "My Assistants" tab is missing').toBeVisible();
    const missingTabs: string[] = [];
    for (const tab of ['My Assistants', 'Shared with Me', 'Groups', 'Layered Assistants', 'Amplify Helper']) {
      if (tab !== 'My Assistants' && (await page.getByRole('button', { name: tab, exact: true }).count()) === 0) {
        missingTabs.push(tab);
        continue;
      }
      await page.getByRole('button', { name: tab, exact: true }).click();
      await expect(page.getByRole('button', { name: tab, exact: true })).toBeVisible();
      expect(app.net.failures().filter((f) => f.status >= 500), `the ${tab} tab made the backend fail`).toEqual([]);
    }
    if (missingTabs.length) testInfo.annotations.push({ type: 'note', description: `This deployment does not show the assistant tab(s): ${missingTabs.join(', ')}. They were not checked.` });
    await page.getByRole('button', { name: 'My Assistants', exact: true }).click();
    const cards = page.getByRole('button', { name: /^.+: .*$/ }).filter({ has: page.getByRole('button', { name: 'Chat', exact: true }) });
    const before = await cards.count();
    const search = page.getByRole('textbox', { name: 'Search assistants…' });
    await search.fill(NOTHING);
    await expect(cards, 'search did not hide assistants that do not match').toHaveCount(0);
    await search.fill('');
    await expect(cards, 'clearing the search did not bring the list back').toHaveCount(before);

    await page.getByRole('button', { name: 'New Assistant' }).click();
    const form = page.getByRole('dialog', { name: 'New Assistant' });
    await expect(form).toBeVisible();
    await expect(form.getByRole('radio', { name: /Just for me/ })).toBeChecked();
    await expect(form.getByRole('textbox', { name: 'Name *' })).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'Instructions / System Prompt' })).toBeVisible();
    await form.getByRole('button', { name: 'Close' }).first().click();
    await expect(form).toBeHidden();
    await expect(cards, 'closing the form changed the assistant list').toHaveCount(before);
  });

  test('Scheduled: the New Task form has its sections and options, and nothing is saved', { tag: TAGS, annotation: [{ type: 'svc', description: 'agent-loop' }, ...covers('scheduled.page@reads', 'scheduled.create@loads')] }, async ({ app }) => {
    const { page } = app;
    await app.requireArea('Scheduled');
    await goToArea(page, 'Scheduled');
    const frequency = page.getByRole('combobox', { name: 'Frequency' });
    expect(await frequency.getByRole('option').allInnerTexts()).toEqual(['Daily', 'Weekly', 'Biweekly', 'Monthly', 'Quarterly', 'Custom']);
    await frequency.selectOption('Weekly');
    await expect(page.getByRole('combobox', { name: 'Day of week' }), 'choosing Weekly should ask which day').toBeVisible();
    await expect(page.getByText(/Runs every (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) at/), 'the schedule summary did not follow the frequency').toBeVisible();
    await frequency.selectOption('Daily');
    await expect(page.getByText(/Runs every day at/), 'going back to Daily did not update the summary').toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Day of week' })).toBeHidden();
    await expect(page.getByRole('switch', { name: 'Active' })).toBeChecked();
    // Nothing is submitted here: this test is @readonly, so it must not even try to save (see the next test for that).
  });


  test('Scheduled: the New Task form has its sections and options, and saving the form empty creates nothing (tries to save, so not for production)', { tag: ['@scheduled', '@side-effect'], annotation: [{ type: 'svc', description: 'agent-loop' }, ...covers('scheduled.create@loads')] }, async ({ app }) => {
    const { page } = app;
    await app.requireArea('Scheduled');
    await goToArea(page, 'Scheduled');
    const none = page.getByText('No scheduled tasks yet');
    const emptyBefore = await none.isVisible();
    const frequency = page.getByRole('combobox', { name: 'Frequency' });
    expect(await frequency.getByRole('option').allInnerTexts()).toEqual(['Daily', 'Weekly', 'Biweekly', 'Monthly', 'Quarterly', 'Custom']);
    await frequency.selectOption('Weekly');
    await expect(page.getByRole('combobox', { name: 'Day of week' }), 'choosing Weekly should ask which day').toBeVisible();
    await expect(page.getByText(/Runs every (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) at/), 'the schedule summary did not follow the frequency').toBeVisible();
    await frequency.selectOption('Daily');
    await expect(page.getByText(/Runs every day at/), 'going back to Daily did not update the summary').toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Day of week' })).toBeHidden();
    await expect(page.getByRole('switch', { name: 'Active' })).toBeChecked();
    // "Save Task" with no name must not create a task. (It may show a message or be refused: either way nothing is added.)
    await page.getByRole('button', { name: 'Save Task' }).click();
    await page.waitForTimeout(1_500);
    await expect(page.getByRole('textbox', { name: 'Task Name' }), 'the form went away, so something may have been saved').toBeVisible();
    if (emptyBefore) {
      // Judge by a fresh load, not by what this page still shows: a task saved in the background would appear after a reload.
      await app.open();
      await goToArea(page, 'Scheduled');
      await expect(none, 'an empty save created a scheduled task').toBeVisible();
    }
  });

  test('Notebook: its four sections open, and the New Notebook form only allows Create once it has a name, and cancels', { tag: TAGS, annotation: [{ type: 'svc', description: 'api' }, ...covers('notebook.page@reads', 'notebook.use@loads')] }, async ({ app }) => {
    const { page } = app;
    await app.requireArea('Notebook');
    await goToArea(page, 'Notebook');
    const nav = page.getByRole('navigation').getByRole('button');
    for (const section of ['Sources', 'Notebooks', 'Ask and Search', 'Podcasts']) {
      await nav.filter({ hasText: new RegExp(`^${section}$`) }).click();
      expect(app.net.failures().filter((f) => f.status >= 500), `the ${section} section made the backend fail`).toEqual([]);
    }
    await nav.filter({ hasText: /^Notebooks$/ }).click();
    await page.getByRole('button', { name: 'New Notebook' }).click();
    const form = page.getByRole('dialog', { name: 'Create New Notebook' });
    await expect(form).toBeVisible();
    const create = form.getByRole('button', { name: 'Create New Notebook' });
    await expect(create, 'Create must be refused without a name').toBeDisabled();
    await form.getByRole('textbox', { name: 'Name *' }).fill('not saved');
    await expect(create, 'Create stayed disabled after a name was typed').toBeEnabled();
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toBeHidden();
  });

  test('Workflows: New Workflow offers the two ways to start, and closes without creating one', { tag: TAGS, annotation: [{ type: 'svc', description: 'agent-loop' }, ...covers('workflows.page@reads', 'workflows.create@loads')] }, async ({ app }) => {
    const { page } = app;
    await app.requireArea('Workflows');
    await goToArea(page, 'Workflows');
    await expect(page.getByRole('textbox', { name: 'Search workflows…' })).toBeVisible();
    await page.getByRole('button', { name: 'New Workflow' }).first().click();
    const dlg = page.getByRole('dialog').last();
    await expect(dlg.getByRole('button', { name: /AI Generate/ })).toBeVisible();
    await expect(dlg.getByRole('button', { name: /Build Workflow/ })).toBeVisible();
    await dlg.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(dlg).toBeHidden();
  });

  test('Library: Files and Artifacts tabs switch, file search filters, sort buttons respond, and Upload opens the file chooser without uploading', { tag: TAGS, annotation: [{ type: 'svc', description: 'lambda' }, ...covers('library.files@flow', 'library.artifacts@reads')] }, async ({ app }) => {
    const { page } = app;
    await goToArea(page, 'Library');
    await expect(page.getByRole('tab', { name: 'Files', selected: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Artifacts' }).click();
    await expect(page.getByRole('tab', { name: 'Artifacts', selected: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Files' }).click();
    await expect(page.getByRole('tab', { name: 'Files', selected: true })).toBeVisible();

    const rows = page.getByRole('button', { name: /^Preview / });
    const before = await rows.count();
    const search = page.getByRole('textbox', { name: /^Search files/ });
    await search.fill(NOTHING);
    await search.press('Enter');
    await expect(rows, 'file search did not hide files that do not match').toHaveCount(0);
    await search.fill('');
    await search.press('Enter');
    await expect(rows, 'clearing the file search did not bring the list back').toHaveCount(before);

    const sortName = page.getByRole('button', { name: /^Sort by Name/ });
    const labelBefore = await sortName.getAttribute('aria-label');
    await sortName.click();
    await expect.poll(() => sortName.getAttribute('aria-label'), { message: 'the Sort by Name button did not change state' }).not.toBe(labelBefore);

    // Upload opens the browser's file chooser. Intercept it and choose nothing, so no file leaves the machine.
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    expect((await chooser).isMultiple(), 'the upload control should accept several files').toBe(true);
    await expect(rows, 'opening the chooser changed the file list').toHaveCount(before);
  });
});
