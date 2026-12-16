/**
 * The janitor's custom-instruction cleanup against a FAKE settings dialog (no network, no real account).
 * Proves: only run-prefixed instructions are touched, others with look-alike names are left alone, a dry run
 * deletes nothing, the limit and --run filter hold, deletes wait for the server, and a missing list is loud.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { runJanitor } from './janitor.ts';

const OURS_A = 'e2e-20261214-ab12-ci';
const OURS_B = 'e2e-20261213-cd34-ci';

const serverWrites: string[] = [];

async function fakeSettings(page: Page, names: string[], opts: { noList?: boolean; slowMs?: number; failWrites?: boolean } = {}) {
  serverWrites.length = 0;
  await page.route('**/api/requestOp', async (route) => {
    await new Promise((r) => setTimeout(r, opts.slowMs ?? 0));
    if (opts.failWrites) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' });
    serverWrites.push(route.request().postData() ?? '');
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":"e30="}' });
  });
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.goto('https://app.test/');
  await page.setContent(`
  <button>Customize</button>
  <div role="dialog" aria-label="Settings" id="settings" hidden>
    <button>Prompt Templates</button><button>Custom Instructions</button><button>Close</button>
    <h2 id="h">Custom Instructions</h2>
    <div role="group" aria-label="Active custom instruction — choose one" id="list" ${opts.noList ? 'hidden' : ''}></div>
  </div>
  <div role="dialog" aria-label="Delete instruction" id="confirm" hidden>
    <h2>Delete instruction</h2><p>Delete <strong id="who"></strong>? This cannot be undone.</p>
    <button id="cancel">Cancel</button><button id="ok">Delete</button>
  </div>
  <script>
    let names = ${JSON.stringify(names)}; let pending = null;
    const list = document.getElementById('list');
    function render() {
      list.innerHTML = '<label><input type="radio" name="a" aria-label="None No custom instructions applied" checked> None</label>';
      names.forEach((n, i) => {
        const row = document.createElement('div');
        row.innerHTML = '<input type="radio" name="a" aria-label="' + n + ' content"><span>' + n + '</span><button aria-label="Edit">e</button>';
        const d = document.createElement('button'); d.setAttribute('aria-label', 'Delete'); d.textContent = 'x';
        d.onclick = () => { pending = i; document.getElementById('who').textContent = names[i]; document.getElementById('confirm').hidden = false; };
        row.append(d); list.append(row);
      });
    }
    document.querySelectorAll('button').forEach(b => {
      if (b.textContent === 'Customize') b.onclick = () => { document.getElementById('settings').hidden = false; };
      if (b.textContent === 'Close') b.onclick = () => { document.getElementById('settings').hidden = true; };
    });
    document.getElementById('cancel').onclick = () => { document.getElementById('confirm').hidden = true; };
    document.getElementById('ok').onclick = () => {
      const gone = names[pending]; names.splice(pending, 1); document.getElementById('confirm').hidden = true; render();
      fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ deletedInstruction: gone }) });
    };
    window.__names = () => names.slice();
    render();
  </script>`);
}

const remaining = (page: Page) => page.evaluate(() => (window as unknown as { __names: () => string[] }).__names());

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
});

async function withPage<T>(fn: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext();
  try {
    return await fn(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

const MIXED = [OURS_A, 'Software Engineer', 'e2e-explore-0000 hand-typed, not a run prefix', `my ${OURS_B} inside`, OURS_B];
const opts = { apply: false, max: 50, force: false, kinds: ['instructions' as const] };

test('dry run lists exactly the prefixed instructions and deletes nothing', () =>
  withPage(async (page) => {
    await fakeSettings(page, MIXED);
    const r = await runJanitor(page, opts);
    assert.deepEqual([...r.instructions.found].sort(), [OURS_A, OURS_B].sort());
    assert.equal(r.instructions.deleted, 0);
    assert.deepEqual(await remaining(page), MIXED);
    assert.equal(serverWrites.length, 0);
  }));

test('apply deletes only the prefixed ones and leaves look-alikes untouched', () =>
  withPage(async (page) => {
    await fakeSettings(page, MIXED);
    const r = await runJanitor(page, { ...opts, apply: true });
    assert.equal(r.instructions.deleted, 2);
    assert.deepEqual(await remaining(page), ['Software Engineer', 'e2e-explore-0000 hand-typed, not a run prefix', `my ${OURS_B} inside`]);
    assert.equal(serverWrites.length, 2);
  }));

test('refuses more than the limit without --force, then proceeds with it', () =>
  withPage(async (page) => {
    await fakeSettings(page, MIXED);
    const refused = await runJanitor(page, { ...opts, apply: true, max: 1 });
    assert.match(refused.instructions.refused ?? '', /refusing to delete 2/);
    assert.equal((await remaining(page)).length, MIXED.length);
    const forced = await runJanitor(page, { ...opts, apply: true, max: 1, force: true });
    assert.equal(forced.instructions.deleted, 2);
  }));

test('--run restricts it to one run id', () =>
  withPage(async (page) => {
    await fakeSettings(page, MIXED);
    const r = await runJanitor(page, { ...opts, apply: true, runId: 'e2e-20261214-ab12' });
    assert.deepEqual(r.instructions.found, [OURS_A]);
    assert.ok((await remaining(page)).includes(OURS_B), 'another run\'s instruction must survive');
  }));

test('does not return until the server has processed the delete', () =>
  withPage(async (page) => {
    await fakeSettings(page, [OURS_A], { slowMs: 600 });
    await runJanitor(page, { ...opts, apply: true });
    assert.equal(serverWrites.length, 1, 'returned before the server finished the delete');
  }));

test('a rejected delete request is reported, not ignored', () =>
  withPage(async (page) => {
    await fakeSettings(page, [OURS_A], { failWrites: true });
    await assert.rejects(runJanitor(page, { ...opts, apply: true }), /rejected the delete \(HTTP 500\)/);
  }));

test('a missing list is a loud error, not an empty "all clean" result', () =>
  withPage(async (page) => {
    await fakeSettings(page, [OURS_A], { noList: true });
    await assert.rejects(runJanitor(page, opts), /instruction list did not load/);
  }));

test('an account with no instructions is clean', () =>
  withPage(async (page) => {
    await fakeSettings(page, []);
    const r = await runJanitor(page, { ...opts, apply: true });
    assert.deepEqual(r.instructions, { found: [], deleted: 0 });
  }));
