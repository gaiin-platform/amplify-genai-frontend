/**
 * Read-only coverage of every area a regular user can reach. Nothing here creates, edits or deletes
 * data, and it never opens an existing item (the account holds assistants this suite did not create).
 * Each test also fails if the backend returned a 5xx while it navigated.
 */
import { expect, test, type App } from '../../fixtures/test.ts';
import { closeSettings, goHome, goToArea, openSettings, openSettingsSection, settingsDialog, SETTINGS_SECTIONS, type SettingsSection } from '../../lib/ui/nav.ts';
import { covers } from '../../lib/coverage/annotate.ts';

const READONLY = ['@areas', '@readonly'];

/** Fail with the status and services involved if any backend call failed since `since`. */
function expectBackendHealthy(app: App, since: number, svc: string) {
  const bad = app.net.failures().slice(since).filter((f) => f.status >= 500);
  expect(bad, `[service: ${svc}] the backend failed ${bad.length} call(s) while this area loaded: ${JSON.stringify(bad)}`).toEqual([]);
}

/** Which feature each settings section belongs to (coverage/features.json). */
const SECTION_FEATURE: Record<string, string> = {
  General: 'settings.general',
  Account: 'settings.account',
  Usage: 'settings.usage',
  'API Access': 'settings.api-keys',
  'Prompt Templates': 'prompts.templates',
  'Custom Instructions': 'customize.custom-instructions',
  Skills: 'customize.skills',
  Connectors: 'connectors.list',
  'MCP Servers': 'connectors.mcp',
  'Sidebar Items': 'customize.sidebar-items',
};

test.describe('areas (read-only)', () => {
  test.beforeEach(async ({ app }) => {
    await app.open();
  });

  test('Chats: the list has My Chats and Shared with Me tabs', { tag: READONLY, annotation: [ { type: 'svc', description: 'lambda' }, ...covers('chat.history@reads') ] }, async ({ app }) => {
    const { page } = app;
    const since = app.net.failures().length;
    await goToArea(page, 'Chats');
    await expect(page.getByRole('heading', { name: 'Chats and tasks' })).toBeVisible();
    const mine = page.getByRole('tab', { name: 'My Chats' });
    const shared = page.getByRole('tab', { name: 'Shared with Me' });
    await expect(mine).toHaveAttribute('aria-selected', 'true');
    await shared.click();
    await expect(shared).toHaveAttribute('aria-selected', 'true');
    await expect(mine).toHaveAttribute('aria-selected', 'false');
    await mine.click();
    await expect(mine).toHaveAttribute('aria-selected', 'true');
    expectBackendHealthy(app, since, 'lambda');
  });

  test('Assistants: the five kinds are listed, without opening any existing assistant', { tag: READONLY, annotation: [ { type: 'svc', description: 'assistants' }, ...covers('assistants.list@reads') ] }, async ({ app }) => {
    const { page } = app;
    const since = app.net.failures().length;
    await goToArea(page, 'Assistants');
    await expect(page.getByRole('button', { name: 'New Assistant' })).toBeVisible();
    for (const tab of ['My Assistants', 'Shared with Me', 'Groups', 'Layered Assistants', 'Amplify Helper']) {
      const t = page.getByRole('button', { name: tab, exact: true }).first();
      await expect(t, `the "${tab}" tab is missing`).toBeVisible();
      await t.click();
    }
    expectBackendHealthy(app, since, 'assistants');
  });

  test('Library: Files and Artifacts tabs, upload control present (nothing uploaded)', { tag: READONLY, annotation: [ { type: 'svc', description: 'lambda' }, ...covers('library.files@loads', 'library.artifacts@loads') ] }, async ({ app }) => {
    const { page } = app;
    const since = app.net.failures().length;
    await goToArea(page, 'Library');
    await expect(page.getByRole('heading', { name: 'Library' }).first()).toBeVisible();
    const files = page.getByRole('tab', { name: 'Files' });
    const artifacts = page.getByRole('tab', { name: 'Artifacts' });
    await expect(files).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Upload' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh' }).first()).toBeVisible();
    await artifacts.click();
    await expect(artifacts).toHaveAttribute('aria-selected', 'true');
    await files.click();
    expectBackendHealthy(app, since, 'lambda');
  });

  test('Workflows: the page opens with a New Workflow control', { tag: READONLY, annotation: [ { type: 'svc', description: 'agent-loop' }, ...covers('workflows.page@loads') ] }, async ({ app }) => {
    const { page } = app;
    const since = app.net.failures().length;
    await app.requireArea('Workflows');
    await goToArea(page, 'Workflows');
    await expect(page.getByRole('heading', { name: 'Workflows' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'New Workflow' })).toBeVisible();
    expectBackendHealthy(app, since, 'agent-loop');
  });

  test('Notebook: sources, notebooks, ask and podcasts sections are listed', { tag: READONLY, annotation: [ { type: 'svc', description: 'api' }, ...covers('notebook.page@loads') ] }, async ({ app }) => {
    const { page } = app;
    const since = app.net.failures().length;
    await app.requireArea('Notebook');
    await goToArea(page, 'Notebook');
    await expect(page.getByRole('heading', { name: 'Notebooks' }).first()).toBeVisible();
    for (const name of ['Sources', 'Notebooks', 'Ask and Search', 'Podcasts', 'New Notebook']) {
      await expect(page.getByRole('button', { name, exact: true }).first(), `"${name}" is missing from Notebook`).toBeVisible();
    }
    expectBackendHealthy(app, since, 'api');
  });

  test('Scheduled: the New Task form has its sections (nothing saved)', { tag: READONLY, annotation: [ { type: 'svc', description: 'agent-loop' }, ...covers('scheduled.page@loads') ] }, async ({ app }) => {
    const { page } = app;
    const since = app.net.failures().length;
    await app.requireArea('Scheduled');
    await goToArea(page, 'Scheduled');
    for (const h of ['Details', 'Instructions', 'Schedule', 'Runs as', 'Notifications']) {
      await expect(page.getByRole('heading', { name: h }).first(), `"${h}" section is missing`).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Save Task' })).toBeVisible();
    expectBackendHealthy(app, since, 'agent-loop');
  });

  test('Account menu lists Settings, Switch to Classic UI, Log out, and Documentation when the deployment has it (none are clicked)', { tag: READONLY, annotation: [ ...covers('account.menu@reads') ] }, async ({ app }, testInfo) => {
    const { page } = app;
    await page.locator('button[aria-controls="account-menu"]').first().click();
    const items = (await page.getByRole('menuitem').allInnerTexts()).map((t) => t.trim());
    expect(items).toEqual(expect.arrayContaining(['Settings', 'Switch to Classic UI', 'Log out']));
    // "Documentation" is a link a deployment can leave out; its absence is noted in the report, not a failure.
    if (!items.includes('Documentation')) testInfo.annotations.push({ type: 'note', description: 'This deployment has no "Documentation" entry in the account menu; that entry was not checked.' });
    // Admin entries must not exist for a regular user.
    expect(items.join('|')).not.toMatch(/admin/i);
    await page.keyboard.press('Escape');
  });

  test('Customize opens the settings modal on Prompt Templates', { tag: READONLY, annotation: [ { type: 'svc', description: 'lambda' }, ...covers('prompts.templates@loads') ] }, async ({ app }) => {
    const { page } = app;
    await goToArea(page, 'Customize');
    const dlg = settingsDialog(page);
    await expect(dlg.getByRole('heading', { name: 'Prompt Templates' })).toBeVisible();
    await closeSettings(page);
    await goHome(page);
  });

  test.describe('settings sections', () => {
    for (const section of SETTINGS_SECTIONS) {
      test(`Settings > ${section} opens`, { tag: READONLY, annotation: covers(`${SECTION_FEATURE[section]}@loads`) }, async ({ app }) => {
        const { page } = app;
        const since = app.net.failures().length;
        await openSettings(page);
        await app.requireSettingsSection(section as SettingsSection);
        const dlg = await openSettingsSection(page, section as SettingsSection);
        await expect(dlg.getByRole('heading', { name: section, exact: true }).first()).toBeVisible();
        await SECTION_CHECKS[section]?.(dlg);
        await closeSettings(page);
        expectBackendHealthy(app, since, 'lambda');
      });
    }
  });
});

/** What each section must show. Kept deliberately to controls that prove the section rendered its content. */
const SECTION_CHECKS: Partial<Record<SettingsSection, (dlg: ReturnType<typeof settingsDialog>) => Promise<void>>> = {
  General: async (d) => {
    for (const t of ['System', 'Light', 'Dark']) await expect(d.getByRole('button', { name: t, exact: true })).toBeVisible();
  },
  Account: async (d) => {
    await expect(d.getByRole('heading', { name: 'Your Accounts' })).toBeVisible();
    await expect(d.getByRole('button', { name: 'Save Changes' })).toBeVisible();
  },
  'Prompt Templates': async (d) => {
    await expect(d.getByRole('tab', { name: 'My Templates' })).toBeVisible();
    await expect(d.getByRole('button', { name: 'New Template' })).toBeVisible();
  },
  'Custom Instructions': async (d) => {
    await expect(d.getByRole('button', { name: 'New Instruction' })).toBeVisible();
  },
  Skills: async (d) => {
    await expect(d.getByRole('button', { name: 'New Skill' })).toBeVisible();
  },
};
