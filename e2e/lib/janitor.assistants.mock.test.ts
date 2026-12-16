/**
 * The janitor's assistants kind against a FAKE Assistants page (no network, no real account). It proves the
 * safety properties that matter on an account that holds assistants this suite did not create: only a name that
 * starts with a run prefix is ever deleted, the others are counted and left alone, a confirmation dialog that
 * names someone else aborts, a duplicated name is refused, and the limit holds.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { runJanitor, type JanitorOptions } from './janitor.ts';

const run = (page: Page, o: Omit<JanitorOptions, 'kinds'>) => runJanitor(page, { ...o, kinds: ['assistants'] });
const MINE_A = 'e2e-20261214-ab12-assistant-one';
const MINE_B = 'e2e-20261213-cd34-assistant-two';
const EXISTING = ['Existing Assistant A', 'Existing {{7*7}} B', 'Existing Assistant C'];
const serverDeletes: string[] = [];

async function fakeAssistants(page: Page, names: string[], opts: { wrongDialog?: boolean } = {}) {
  serverDeletes.length = 0;
  await page.route('**/api/requestOp', async (route) => {
    serverDeletes.push(route.request().postData() ?? '');
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":"e30="}' });
  });
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.goto('https://app.test/');
  await page.setContent(`
  <nav><button id="area">Assistants</button></nav>
  <main id="main"></main>
  <div id="dlg" role="dialog" hidden><h2>Delete assistant?</h2><p id="who"></p><button id="cancel">Cancel</button><button id="confirm">Delete</button></div>
  <script>
    let names = ${JSON.stringify(names)}; let target = null; const wrong = ${JSON.stringify(!!opts.wrongDialog)};
    function render() {
      document.getElementById('main').innerHTML = '<button>My Assistants</button><button>Shared with Me</button><input aria-label="Search assistants…" placeholder="Search assistants…">';
      names.forEach((n) => {
        const card = document.createElement('div'); card.setAttribute('role', 'button'); card.tabIndex = 0; card.setAttribute('aria-label', n + ': a description');
        const chat = document.createElement('button'); chat.textContent = 'Chat';
        const del = document.createElement('button'); del.setAttribute('aria-label', 'Delete ' + n); del.title = 'Delete';
        del.onclick = (e) => { e.stopPropagation(); target = n; document.getElementById('who').textContent = 'Are you sure you want to delete ' + (wrong ? 'Some Other Assistant' : n) + '? This cannot be undone.'; document.getElementById('dlg').hidden = false; };
        card.append(chat, del); document.getElementById('main').append(card);
      });
    }
    document.getElementById('area').onclick = render;
    document.getElementById('cancel').onclick = () => { document.getElementById('dlg').hidden = true; };
    document.getElementById('confirm').onclick = () => { const i = names.indexOf(target); if (i >= 0) names.splice(i, 1); document.getElementById('dlg').hidden = true; render(); fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ deleted: target }) }); };
    window.__names = () => names.slice();
  </script>`);
}
const remaining = (page: Page) => page.evaluate(() => (window as unknown as { __names: () => string[] }).__names());

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });
async function withPage<T>(fn: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext();
  try { return await fn(await ctx.newPage()); } finally { await ctx.close(); }
}
const OPTS = { apply: true, max: 50, force: false };

test('dry run lists only the prefixed assistants, counts the others, and deletes nothing', () =>
  withPage(async (page) => {
    await fakeAssistants(page, [EXISTING[0], MINE_A, EXISTING[1], MINE_B, EXISTING[2]]);
    const r = await run(page, { ...OPTS, apply: false });
    assert.deepEqual(r.assistants.found, [MINE_A, MINE_B]);
    assert.equal(r.assistants.leftAlone, 3);
    assert.equal(r.assistants.deleted, 0);
    assert.equal((await remaining(page)).length, 5);
  }));

test('apply deletes only the prefixed ones: the three assistants the suite did not create are untouched', () =>
  withPage(async (page) => {
    await fakeAssistants(page, [EXISTING[0], MINE_A, EXISTING[1], MINE_B, EXISTING[2]]);
    const r = await run(page, OPTS);
    assert.equal(r.assistants.deleted, 2);
    assert.deepEqual(await remaining(page), EXISTING);
    assert.equal(serverDeletes.length, 2, 'both deletes must have reached the server');
  }));

test('a name that only looks like a prefix is not ours', () =>
  withPage(async (page) => {
    await fakeAssistants(page, ['e2e-explore-0000-hand-made', 'my e2e-20261214-ab12- assistant', MINE_A]);
    const r = await run(page, OPTS);
    assert.deepEqual(r.assistants.found, [MINE_A]);
    assert.deepEqual(await remaining(page), ['e2e-explore-0000-hand-made', 'my e2e-20261214-ab12- assistant']);
  }));

test('--run restricts the janitor to one run id', () =>
  withPage(async (page) => {
    await fakeAssistants(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, runId: 'e2e-20261213-cd34' });
    assert.equal(r.assistants.deleted, 1);
    assert.deepEqual(await remaining(page), [MINE_A]);
  }));

test('a confirmation dialog that names a different assistant aborts, is cancelled, and nothing is deleted', () =>
  withPage(async (page) => {
    await fakeAssistants(page, [EXISTING[0], MINE_A], { wrongDialog: true });
    await assert.rejects(run(page, OPTS), /did not name/);
    assert.deepEqual(await remaining(page), [EXISTING[0], MINE_A]);
    assert.equal(serverDeletes.length, 0);
    assert.equal(await page.getByRole('dialog').isVisible(), false, 'a refused dialog must be cancelled, not left open');
  }));

test('two assistants with the same name are refused rather than guessing which one to delete', () =>
  withPage(async (page) => {
    await fakeAssistants(page, [MINE_A, MINE_A, EXISTING[0]]);
    await assert.rejects(run(page, OPTS), /exactly one assistant named/);
    assert.equal((await remaining(page)).length, 3);
  }));

test('refuses to delete more than the limit without force', () =>
  withPage(async (page) => {
    await fakeAssistants(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, max: 1 });
    assert.match(r.assistants.refused ?? '', /refusing to delete 2/);
    assert.equal((await remaining(page)).length, 2);
    assert.equal((await run(page, { ...OPTS, max: 1, force: true })).assistants.deleted, 2);
  }));

test('an account with no assistants is clean', () =>
  withPage(async (page) => {
    await fakeAssistants(page, []);
    const r = await run(page, OPTS);
    assert.deepEqual({ found: r.assistants.found.length, deleted: r.assistants.deleted }, { found: 0, deleted: 0 });
  }));
