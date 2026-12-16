/**
 * The nested features inside Settings, beyond "the section opens". Nothing here connects, creates, saves or
 * deletes anything on the account: forms are opened and cancelled, lists are read, filters are used. The two
 * tests that change a preference (Sidebar Items, Appearance) put it back in a `finally` and prove it.
 *
 * The account holds API keys, library files and assistants this suite did not create. These tests read lists
 * of them but never open, edit or delete one.
 */
import { expect, test, type App } from '../../fixtures/test.ts';
import { readSpend } from '../../lib/api/spend.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { closeSettings, openSettings, openSettingsSection, type SettingsSection } from '../../lib/ui/nav.ts';

const TAGS = ['@areas', '@readonly'];

/** Open Settings on a section and wait until its own "Loading ..." status has gone. */
async function section(app: App, name: SettingsSection) {
  const { page } = app;
  await openSettings(page);
  await app.requireSettingsSection(name);
  const dlg = await openSettingsSection(page, name);
  await expect(dlg.getByRole('heading', { name, exact: true }).first()).toBeVisible();
  await expect(dlg.getByRole('status').filter({ hasText: /^Loading/ }), `${name} never finished loading`).toHaveCount(0, { timeout: 30_000 });
  return dlg;
}

test.describe('settings, nested features', () => {
  test.beforeEach(async ({ app }) => {
    await app.open();
  });

  test('Connectors lists the connectors, each with a Connect or Disconnect control (none is clicked)', { tag: TAGS, annotation: [{ type: 'svc', description: 'assistants-api' }, ...covers('connectors.list@reads')] }, async ({ app }) => {
    const dlg = await section(app, 'Connectors');
    const controls = dlg.getByRole('button', { name: /^(Connect|Disconnect)$/ });
    await expect(controls.first(), 'no connector offers a Connect or Disconnect control').toBeVisible();
    // A deployment may offer any number of connectors (one is legitimate). The visibility check above already proves the list loaded.
    expect(await controls.count(), 'the connector list is empty').toBeGreaterThan(0);
    await closeSettings(app.page);
  });

  test('MCP Servers: the list state is shown, and the Add form opens, cannot be submitted empty, and cancels without adding', { tag: TAGS, annotation: covers('connectors.mcp@reads') }, async ({ app }) => {
    const dlg = await section(app, 'MCP Servers');
    const rows = () => dlg.getByRole('listitem').count();
    const empty = dlg.getByText('No MCP servers yet.');
    const before = (await empty.isVisible()) ? 0 : await rows();
    await dlg.getByRole('button', { name: 'Add server' }).first().click();
    const form = dlg.getByRole('region', { name: 'Add MCP server' });
    await expect(form).toBeVisible();
    for (const f of ['Server name', 'Server URL', 'Authorization header (optional)']) await expect(form.getByRole('textbox', { name: f })).toBeVisible();
    await expect(form.getByRole('combobox', { name: 'Transport' })).toBeVisible();
    await expect(form.getByRole('button', { name: 'Add server' }), 'an empty form must not be submittable').toBeDisabled();
    await expect(form.getByRole('button', { name: 'Test connection' }), 'there is nothing to test yet').toBeDisabled();
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toBeHidden();
    const after = (await empty.isVisible()) ? 0 : await rows();
    expect(after, 'cancelling the form changed the server list').toBe(before);
    await closeSettings(app.page);
  });

  test('Skills: both tabs, search, the category filter, and the New Skill form that opens and closes without saving', { tag: TAGS, annotation: covers('customize.skills@reads') }, async ({ app }) => {
    const dlg = await section(app, 'Skills');
    await expect(dlg.getByRole('button', { name: /^My Skills \(\d+\)$/ })).toBeVisible();
    await expect(dlg.getByRole('button', { name: /^Discover \(\d+\)$/ })).toBeVisible();
    await expect(dlg.getByRole('textbox', { name: 'Search skills...' })).toBeVisible();
    const categories = dlg.getByRole('combobox').first().getByRole('option');
    expect(await categories.count(), 'the category filter lost its options').toBeGreaterThanOrEqual(8);
    await expect(categories.first()).toHaveText('All Categories');
    await dlg.getByRole('button', { name: /^Discover/ }).click();
    await dlg.getByRole('button', { name: /^My Skills/ }).click();
    await dlg.getByRole('button', { name: 'New Skill' }).click();
    const form = dlg.getByRole('heading', { name: 'Create New Skill' });
    await expect(form).toBeVisible();
    await expect(dlg.getByRole('textbox', { name: 'Skill name' })).toBeVisible();
    await dlg.getByRole('button', { name: 'Close' }).last().click();
    await expect(form, 'the New Skill form did not close').toBeHidden();
    await closeSettings(app.page);
  });

  test('API Access: the key list can be filtered by status, and the Create form opens and cancels without creating a key', { tag: TAGS, annotation: [{ type: 'svc', description: 'api' }, ...covers('settings.api-keys@flow')] }, async ({ app }) => {
    const dlg = await section(app, 'API Access');
    const list = dlg.getByRole('region', { name: 'Your API keys' });
    const keys = list.getByRole('article');
    // Each key's own button says "<name>, Active" or "<name>, Inactive". Read counts only, never open one.
    const status = (s: 'Active' | 'Inactive') => list.getByRole('button', { name: new RegExp(`, ${s}$`) });
    const all = await keys.count();
    // The section has finished loading (section() waited for its status to go) and the list region is there: an account with no
    // API keys is a normal account, but then there is nothing to filter. Say so instead of failing on someone else's account.
    await expect(list, 'the "Your API keys" list is missing from API Access').toBeVisible();
    test.skip(all === 0, 'This test account holds no API keys, so the Active/Inactive filters have nothing to filter. Create one by hand (the suite never creates keys) to run this check.');

    await list.getByRole('tab', { name: 'Inactive', exact: true }).click();
    await expect(list.getByRole('tab', { name: 'Inactive', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(status('Active'), 'the Inactive filter still shows an active key').toHaveCount(0);
    const inactive = await keys.count();
    await list.getByRole('tab', { name: 'Active', exact: true }).click();
    await expect(status('Inactive'), 'the Active filter still shows an inactive key').toHaveCount(0);
    const active = await keys.count();
    expect(active + inactive, 'Active plus Inactive should account for every key').toBe(all);
    await list.getByRole('tab', { name: 'All', exact: true }).click();
    await expect(keys).toHaveCount(all);

    await list.getByRole('button', { name: 'Create key' }).click();
    const form = dlg.getByRole('region', { name: 'Create API key' });
    await expect(form.getByRole('textbox', { name: 'Application name' })).toBeVisible();
    await expect(form.getByRole('combobox', { name: 'Bill to' })).toBeVisible();
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form.getByRole('textbox', { name: 'Application name' })).toBeHidden();
    await expect(keys, 'cancelling the form changed the key list').toHaveCount(all);
    await closeSettings(app.page);
  });

  test('Usage: today and month-to-date spend match what the billing API reports', { tag: TAGS, annotation: [{ type: 'svc', description: 'amplify-js' }, ...covers('settings.usage@reads')] }, async ({ app, request }) => {
    const dlg = await section(app, 'Usage');
    const money = async (label: string) => {
      const tile = dlg.getByText(new RegExp(`${label}\\s*\\$[\\d,]+\\.\\d{2}`)).first();
      await expect(tile, `the "${label}" figure is missing`).toBeVisible();
      return Number.parseFloat(((await tile.innerText()).match(/\$([\d,]+\.\d{2})/) as RegExpMatchArray)[1].replace(/,/g, ''));
    };
    const today = await money('Today');
    const prior = await money('Prior Days');
    const month = await money('MTD Total');
    const api = await readSpend(request);
    expect(month, 'month-to-date cannot be less than today').toBeGreaterThanOrEqual(today);
    expect(Math.abs(today + prior - month), 'the page\'s own figures do not add up: today + prior days should be the month-to-date total').toBeLessThan(0.02);
    // The page rounds to cents and the meter can move between the two reads, so allow a couple of cents.
    expect(Math.abs(today - api.daily), `UI today ${today} vs API ${api.daily}`).toBeLessThan(0.03);
    expect(Math.abs(prior - api.prior), `UI prior days ${prior} vs API ${api.prior}`).toBeLessThan(0.03);
    expect(Math.abs(month - api.monthly), `UI month-to-date ${month} vs API ${api.monthly}`).toBeLessThan(0.03);
    await expect(dlg.getByText(/Account Breakdown/)).toBeVisible();
    await closeSettings(app.page);
  });

  test('Account: the accounts, the default-account choice and the Add Account form are shown; nothing is added or saved', { tag: TAGS, annotation: [{ type: 'svc', description: 'lambda' }, ...covers('settings.account@reads', 'settings.billing-accounts@reads')] }, async ({ app }) => {
    const dlg = await section(app, 'Account');
    await expect(dlg.getByRole('heading', { name: 'Default Account' })).toBeVisible();
    await expect(dlg.getByRole('heading', { name: 'Your Accounts' })).toBeVisible();
    await expect(dlg.getByRole('heading', { name: 'Add New Account' })).toBeVisible();
    await expect(dlg.getByRole('textbox', { name: 'Enter account name' })).toBeVisible();
    await expect(dlg.getByRole('textbox', { name: 'Enter COA string' })).toBeVisible();
    expect(await dlg.getByRole('combobox').first().getByRole('option').count(), 'the default-account list is empty').toBeGreaterThan(0);
    await expect(dlg.getByRole('button', { name: 'Save Changes' }), 'nothing was changed, so there is nothing to save').toBeDisabled();
    await closeSettings(app.page);
  });

  test('Settings search narrows the sections to the match, and clearing it brings them all back', { tag: TAGS, annotation: covers('settings.search@flow') }, async ({ app }) => {
    const { page } = app;
    const dlg = await openSettings(page);
    const nav = (name: string) => dlg.getByRole('button', { name, exact: true });
    const search = dlg.getByRole('textbox', { name: 'Search settings' });
    await search.fill('skill');
    await expect(nav('Skills')).toBeVisible();
    await expect(nav('Usage'), 'a section that does not match is still listed').toBeHidden();
    await search.fill('');
    await expect(nav('Usage')).toBeVisible();
    await expect(nav('Skills')).toBeVisible();
    await closeSettings(page);
  });

  test('Sidebar Items: turning an item off removes it from the sidebar, and it is put back', { tag: ['@areas', '@side-effect'], annotation: covers('customize.sidebar-items@flow') }, async ({ app }) => {
    const { page } = app;
    const sidebarItem = () => page.getByRole('button', { name: 'Notebook', exact: true });
    const toggle = async () => {
      const dlg = await section(app, 'Sidebar Items');
      const sw = dlg.getByRole('switch', { name: 'Notebook' });
      await sw.click();
      await closeSettings(page);
    };
    const dlg0 = await section(app, 'Sidebar Items');
    const initial = (await dlg0.getByRole('switch', { name: 'Notebook' }).getAttribute('aria-checked')) === 'true';
    await closeSettings(page);
    expect(initial, 'Notebook starts switched off: an earlier run did not put it back, or someone turned it off').toBe(true);
    let changed = false;
    try {
      await toggle();
      changed = true;
      await expect(sidebarItem(), 'switching Notebook off did not remove it from the sidebar').toBeHidden();
    } finally {
      if (changed) await toggle();
    }
    await expect(sidebarItem(), 'Notebook was not put back').toBeVisible();
    // The preference is saved, so prove the restore survived a reload.
    await app.open();
    await expect(sidebarItem(), 'Notebook is missing after a reload').toBeVisible();
  });

  test('Appearance: choosing the other theme changes the page theme, and the original choice is restored', { tag: ['@areas', '@side-effect'], annotation: covers('settings.general@flow') }, async ({ app }) => {
    const { page } = app;
    // The app marks the theme with a class on <html> ("light" or "dark") and recolours everything from it.
    const theme = () => page.evaluate(() => document.documentElement.className.split(/\s+/).filter((c) => c === 'light' || c === 'dark').join(' '));
    const dlg = await section(app, 'General');
    const pressed = async () => {
      for (const name of ['System', 'Light', 'Dark']) if ((await dlg.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')) === 'true') return name;
      throw new Error('none of System, Light, Dark is marked as chosen');
    };
    const original = await pressed();
    const target = original === 'Dark' ? 'Light' : 'Dark';
    const before = await theme();
    expect(['light', 'dark'], 'the page has no light or dark class on <html>').toContain(before);
    try {
      await dlg.getByRole('button', { name: target, exact: true }).click();
      await expect(dlg.getByRole('button', { name: target, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(theme, { message: `choosing ${target} did not change the page theme`, timeout: 5_000 }).toBe(target.toLowerCase());
    } finally {
      await dlg.getByRole('button', { name: original, exact: true }).click();
    }
    await expect(dlg.getByRole('button', { name: original, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(theme, { message: 'the original appearance was not restored', timeout: 5_000 }).toBe(before);
    await closeSettings(page);
  });
});
