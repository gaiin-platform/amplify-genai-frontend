/**
 * The janitor's library-files kind against a FAKE Library page (no network, no real account). It proves what matters on an
 * account that holds files this suite did not create: only a name that starts with a run prefix is ever deleted, the rest
 * are counted and left alone, files are found through the library's search (so a long list cannot hide one), a dialog that
 * names another file aborts, a duplicated name is refused, and the limit holds.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { runJanitor, type JanitorOptions } from './janitor.ts';
import { deleteFile } from './ui/library.ts';

const run = (page: Page, o: Omit<JanitorOptions, 'kinds'>) => runJanitor(page, { ...o, kinds: ['files'] });
const MINE_A = 'e2e-20261214-ab12-note.txt';
const MINE_B = 'e2e-20261213-cd34-data.csv';
const THEIRS = ['test|id.txt', 'test;id.txt', 'quarterly report.pdf'];
const serverDeletes: string[] = [];

async function fakeLibrary(page: Page, names: string[], opts: { wrongDialog?: boolean } = {}) {
  serverDeletes.length = 0;
  await page.route('**/api/requestOp', async (route) => {
    serverDeletes.push(route.request().postData() ?? '');
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":"e30="}' });
  });
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.goto('https://app.test/');
  await page.setContent(`
  <nav><button id="area">Library</button></nav>
  <main id="main" style="padding-left:420px"></main>
  <div id="dlg" role="dialog" hidden><h2>Delete file?</h2><p id="who"></p><button id="cancel">Cancel</button><button id="confirm">Delete</button></div>
  <script>
    let names = ${JSON.stringify(names)}; let target = null; let term = ''; const wrong = ${JSON.stringify(!!opts.wrongDialog)};
    function render() {
      const m = document.getElementById('main');
      m.innerHTML = '<div role="tablist"><button role="tab" aria-selected="true">Files</button><button role="tab">Artifacts</button></div><input id="q" aria-label="Search files… (Enter)" placeholder="Search files… (Enter)" value="' + term + '">';
      m.querySelector('#q').onkeydown = (e) => { if (e.key === 'Enter') { term = e.target.value; render(); } };
      names.filter((n) => n.includes(term)).slice(0, 50).forEach((n) => { // like the real list, only the first 50 rows are shown
        const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:12px;margin:4px 0';
        const prev = document.createElement('button'); prev.setAttribute('aria-label', 'Preview ' + n); prev.textContent = n;
        const del = document.createElement('button'); del.setAttribute('aria-label', 'Delete ' + n); del.title = 'Delete'; del.textContent = 'x';
        del.onclick = () => { target = n; document.getElementById('who').textContent = 'Are you sure you want to delete ' + (wrong ? 'another file.txt' : n) + '? This cannot be undone.'; document.getElementById('dlg').hidden = false; };
        row.append(prev, del); m.append(row);
      });
    }
    document.getElementById('area').onclick = () => { term = ''; render(); };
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

test('dry run lists only the prefixed files, counts the others, and deletes nothing', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]]);
    const r = await run(page, { ...OPTS, apply: false });
    assert.deepEqual(r.files.found, [MINE_A, MINE_B]);
    assert.equal(r.files.deleted, 0);
    assert.equal((await remaining(page)).length, 5);
  }));

test('apply deletes only the prefixed files; the files the suite did not upload are untouched', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]]);
    const r = await run(page, OPTS);
    assert.equal(r.files.deleted, 2);
    assert.deepEqual(await remaining(page), THEIRS);
    assert.equal(serverDeletes.length, 2);
  }));

test('a name that merely contains "e2e-" or looks like a prefix is not ours', () =>
  withPage(async (page) => {
    await fakeLibrary(page, ['my-e2e-20261214-ab12-note.txt', 'e2e-explore-0000.txt', 'e2e-20261214-ab12.txt', MINE_A]);
    const r = await run(page, OPTS);
    assert.deepEqual(r.files.found, [MINE_A]);
    assert.deepEqual(await remaining(page), ['my-e2e-20261214-ab12-note.txt', 'e2e-explore-0000.txt', 'e2e-20261214-ab12.txt']);
  }));

test('--run restricts the janitor to one run id', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, runId: 'e2e-20261213-cd34' });
    assert.equal(r.files.deleted, 1);
    assert.deepEqual(await remaining(page), [MINE_A]);
  }));

test('a confirmation dialog that names a different file aborts, is cancelled, and nothing is deleted', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [THEIRS[0], MINE_A], { wrongDialog: true });
    await assert.rejects(run(page, OPTS), /did not name/);
    assert.deepEqual(await remaining(page), [THEIRS[0], MINE_A]);
    assert.equal(serverDeletes.length, 0);
    assert.equal(await page.getByRole('dialog').isVisible(), false);
  }));

test('copies of our own prefixed name (a retried test uploads it again) are all removed, one delete each', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [MINE_A, THEIRS[0], MINE_A, MINE_A]);
    const r = await run(page, OPTS);
    assert.equal(r.files.deleted, 3);
    assert.deepEqual(await remaining(page), [THEIRS[0]]);
  }));

test('two files with the same name that is NOT ours are refused rather than guessing which to delete', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [THEIRS[0], THEIRS[0], MINE_A]);
    await page.getByRole('button', { name: 'Library' }).click();
    await assert.rejects(deleteFile(page, THEIRS[0]), /exactly one library file named/);
    assert.equal((await remaining(page)).length, 3);
  }));

test('refuses to delete more than the limit without force', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, max: 1 });
    assert.match(r.files.refused ?? '', /refusing to delete 2/);
    assert.equal((await remaining(page)).length, 2);
    assert.equal((await run(page, { ...OPTS, max: 1, force: true })).files.deleted, 2);
  }));

test('a leftover is found through search even when the list is long', () =>
  withPage(async (page) => {
    await fakeLibrary(page, [...Array.from({ length: 120 }, (_, i) => `report-${i}.pdf`), MINE_A]);
    const r = await run(page, OPTS);
    assert.deepEqual(r.files.found, [MINE_A]);
    assert.equal((await remaining(page)).length, 120);
  }));

test('an empty library is clean', () =>
  withPage(async (page) => {
    await fakeLibrary(page, []);
    const r = await run(page, OPTS);
    assert.deepEqual({ found: r.files.found.length, deleted: r.files.deleted }, { found: 0, deleted: 0 });
  }));
