/**
 * The janitor against a FAKE sidebar (no network, no real account). It exists to prove the safety
 * properties: only prefixed conversations are touched, matching is by first message and not title,
 * dry-run deletes nothing, limits and the run filter hold, a wrong confirmation dialog aborts, and a
 * missing sidebar is a loud error rather than an empty result.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { runJanitor, type JanitorOptions } from './janitor.ts';
import { deleteVerifiedRow, tagConversationRows } from './ui/conversations.ts';

/** These tests use a fake sidebar only; the custom-instruction half has its own fake in janitor.instructions.mock.test.ts. */
const runConversations = (page: Page, o: Omit<JanitorOptions, 'kinds'>) => runJanitor(page, { ...o, kinds: ['conversations'] });

interface Conv {
  title: string;
  first: string;
}

const PREFIXED_A = 'e2e-20261214-ab12-smoke Reply with exactly one word: pong';
const PREFIXED_C = 'e2e-20261213-cd34-other thing';

/** A minimal stand-in for the New UI sidebar + conversation view + delete dialog. */
const serverDeletes: string[] = [];

async function fakeApp(page: Page, convs: Conv[], opts: { wrongDialog?: boolean; noSidebar?: boolean; delayMs?: number; slowDeleteMs?: number; renameOnMenu?: boolean } = {}) {
  const data = JSON.stringify(convs);
  serverDeletes.length = 0;
  // The fake "backend": records a delete only when its slow request completes, like the real app's background delete.
  await page.route('**/api/requestOp', async (route) => {
    await new Promise((r) => setTimeout(r, opts.slowDeleteMs ?? 0));
    serverDeletes.push(route.request().postData() ?? '');
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":"e30="}' });
  });
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.goto('https://app.test/');
  await page.setContent(`
  <style>.row .more{display:none}.row:hover .more{display:inline-block}</style>
  ${opts.noSidebar ? '' : `
  <nav>
    <button id="newchat">New chat</button><button>Chats</button><button>Assistants</button>
    <button title="Open filter chats options"></button><button title="New folder"></button>
    <div id="list"></div>
    <button aria-controls="account-menu">Account</button>
  </nav>`}
  <main id="main"></main>
  <div id="menu" hidden><button id="del">Delete</button></div>
  <div id="dlg" role="dialog" hidden><h2>Delete conversation?</h2><p id="who"></p><button id="cancel">Cancel</button><button id="confirm">Delete</button></div>
  <script>
    let convs = ${data}; let target = null; let pending = null;
    const wrong = ${JSON.stringify(!!opts.wrongDialog)};
    const renameOnMenu = ${JSON.stringify(!!opts.renameOnMenu)};
    function render() {
      const list = document.getElementById('list'); if (!list) return;
      list.innerHTML = '';
      convs.forEach((c, i) => {
        const row = document.createElement('div'); row.className = 'row';
        const b = document.createElement('button'); b.textContent = c.title; b.title = c.title;
        b.onclick = () => { setTimeout(() => { document.getElementById('main').innerHTML = '<div class="msg"><div>' + c.first + '</div><button aria-label="Edit message"></button></div>'; }, ${JSON.stringify(opts.delayMs ?? 0)}); };
        const m = document.createElement('button'); m.className = 'more'; m.title = 'More options'; m.setAttribute('aria-label', 'More options');
        m.onclick = () => {
          pending = i; document.getElementById('menu').hidden = false;
          // The real app renames a chat (an AI title) some seconds after the first reply: here it lands just after the title was read.
          if (renameOnMenu && !c.renamed) { c.renamed = true; c.title = 'AI Title For ' + i; setTimeout(render, 0); }
        };
        row.append(b, m); list.append(row);
      });
    }
    const nc = document.getElementById('newchat'); if (nc) nc.onclick = () => { document.getElementById('main').innerHTML = '<h1>How can I help?</h1>'; };
    document.getElementById('del').onclick = () => {
      document.getElementById('menu').hidden = true;
      document.getElementById('who').textContent = 'Are you sure you want to delete ' + (wrong ? 'Some Other Chat' : convs[pending].title) + '?';
      document.getElementById('dlg').hidden = false;
    };
    document.getElementById('cancel').onclick = () => { document.getElementById('dlg').hidden = true; };
    document.getElementById('confirm').onclick = () => {
      const gone = convs[pending].title; convs.splice(pending, 1); document.getElementById('dlg').hidden = true; render();
      fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ deleted: gone }) }); // finishes later, like the real app
    };
    window.__titles = () => convs.map(c => c.title);
    render();
  </script>`);
}

const titles = (page: Page) => page.evaluate(() => (window as unknown as { __titles: () => string[] }).__titles());

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
});

const MIXED: Conv[] = [
  { title: 'Smoke Test Pong Reply', first: PREFIXED_A }, // ours
  { title: 'Smoke Test Pong Reply', first: 'please summarise my quarterly report' }, // SAME title, not ours
  { title: 'e2e-20261214-ab12-looks-like-ours', first: 'a real conversation about holidays' }, // title imitates the prefix, message does not
  { title: 'Weekend plans', first: PREFIXED_C }, // ours (older run)
  { title: 'Not a test', first: 'e2e-explore-0000 hand-typed, not a run prefix' }, // near miss
];

async function withPage<T>(fn: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext();
  try {
    return await fn(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

test('dry run lists exactly the prefixed conversations and deletes nothing', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED);
    const before = await titles(page);
    const r = await runConversations(page, { apply: false, max: 50, force: false });
    assert.deepEqual(r.leftovers.map((l) => l.firstMessage), [PREFIXED_A, PREFIXED_C]);
    assert.equal(r.leftAlone, 3);
    assert.equal(r.deleted, 0);
    assert.deepEqual(await titles(page), before);
  }));

test('apply deletes only the prefixed ones, even when a non-test chat has the same title', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED);
    const r = await runConversations(page, { apply: true, max: 50, force: false });
    assert.equal(r.deleted, 2);
    // What remains is exactly the three that are not ours, in order.
    assert.deepEqual(await titles(page), ['Smoke Test Pong Reply', 'e2e-20261214-ab12-looks-like-ours', 'Not a test']);
    // ...and the surviving "Smoke Test Pong Reply" is the one that was NOT ours.
    await page.getByRole('button', { name: 'Smoke Test Pong Reply' }).click();
    await page.locator('main').getByText('quarterly report').waitFor({ timeout: 3000 }); // waits for the render, fails if it is the wrong chat
  }));

test('refuses to delete more than the limit without force, then proceeds with force', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED);
    const r = await runConversations(page, { apply: true, max: 1, force: false });
    assert.match(r.refused ?? '', /refusing to delete 2/);
    assert.equal(r.deleted, 0);
    assert.equal((await titles(page)).length, 5);
    const forced = await runConversations(page, { apply: true, max: 1, force: true });
    assert.equal(forced.deleted, 2);
  }));

test('a slow-loading transcript is never mistaken for the previous conversation (no stale reads)', () =>
  withPage(async (page) => {
    // Row 0 is ours, row 1 is a real chat. If the janitor read row 1 before its transcript loaded, it would still
    // be showing row 0's text and wrongly mark row 1 for deletion.
    await fakeApp(page, [{ title: 'A', first: PREFIXED_A }, { title: 'B', first: 'a real chat about the budget' }], { delayMs: 700 });
    const r = await runConversations(page, { apply: true, max: 50, force: false });
    assert.equal(r.deleted, 1);
    assert.deepEqual(await titles(page), ['B']);
  }));

test('--run restricts the janitor to one run id', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED);
    const r = await runConversations(page, { apply: true, max: 50, force: false, runId: 'e2e-20261213-cd34' });
    assert.equal(r.deleted, 1);
    assert.equal((await titles(page)).length, 4);
    assert.ok((await page.evaluate(() => (window as unknown as { __titles: () => string[] }).__titles())).includes('Smoke Test Pong Reply'));
  }));

test('a confirmation dialog that names a different conversation aborts the deletion', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED, { wrongDialog: true });
    await assert.rejects(runConversations(page, { apply: true, max: 50, force: false }));
    assert.equal((await titles(page)).length, 5, 'nothing may be deleted when the dialog does not match');
  }));

test('does not return until the server has processed each delete (the page may be closed right after)', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED, { slowDeleteMs: 900 });
    const r = await runConversations(page, { apply: true, max: 50, force: false });
    assert.equal(r.deleted, 2);
    assert.equal(serverDeletes.length, 2, 'every confirmed delete must have reached the server before the janitor returned');
  }));

test('a failing delete request is reported, not ignored', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED);
    await page.unroute('**/api/requestOp');
    await page.route('**/api/requestOp', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }));
    await assert.rejects(runConversations(page, { apply: true, max: 50, force: false }), /backend rejected the delete/);
  }));

test('a missing sidebar is a loud error, not an empty "all clean" result', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED, { noSidebar: true });
    await assert.rejects(tagConversationRows(page), /Cannot list conversations/);
    await assert.rejects(runConversations(page, { apply: true, max: 50, force: false }), /Cannot list conversations/);
  }));

test('an account with no conversations is clean', () =>
  withPage(async (page) => {
    await fakeApp(page, []);
    const r = await runConversations(page, { apply: true, max: 50, force: false });
    assert.deepEqual({ scanned: r.scanned, deleted: r.deleted, n: r.leftovers.length }, { scanned: 0, deleted: 0, n: 0 });
  }));

test('a chat the app renames between the title read and the dialog is still deleted (cancel, look again, delete)', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED, { renameOnMenu: true });
    const r = await runConversations(page, { apply: true, max: 50, force: false });
    assert.equal(r.deleted, 2);
    assert.equal(serverDeletes.length, 2);
    // Only the two prefixed chats are gone, whatever they were renamed to; the three others are untouched.
    assert.deepEqual(await titles(page), ['Smoke Test Pong Reply', 'e2e-20261214-ab12-looks-like-ours', 'Not a test']);
  }));

test('a dialog that never names the row is cancelled every time and nothing is deleted', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED, { wrongDialog: true });
    await assert.rejects(runConversations(page, { apply: true, max: 50, force: false }), /did not name/);
    assert.equal((await titles(page)).length, 5);
    assert.equal(serverDeletes.length, 0);
    assert.equal(await page.getByRole('dialog').isVisible(), false, 'a refused dialog must be cancelled, not left open');
  }));

test('a row that no longer starts with our prefix is skipped, not deleted', () =>
  withPage(async (page) => {
    await fakeApp(page, MIXED);
    await tagConversationRows(page);
    const r = await deleteVerifiedRow(page, 1, (m) => m.startsWith(PREFIXED_A)); // row 1 is a real chat
    assert.equal(r.deleted, false);
    assert.match(r.reason ?? '', /no longer matched/);
    assert.equal((await titles(page)).length, 5);
  }));
