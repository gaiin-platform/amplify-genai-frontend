/**
 * The janitor's skills kind against a FAKE Settings > Skills (no network, no real account). It reproduces what was measured on the real
 * app: the list lags the server until Refresh, delete asks with the browser's NATIVE confirm(), deleting a skill that is already gone
 * raises a native alert, and a card's menu button has no accessible name. It proves: only run-prefixed skills are deleted, the others
 * are counted and left alone, a confirm that names another skill is dismissed and nothing is deleted, copies of our own name are all
 * removed, and the limit holds.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { deleteSkill, listSkillNames, openSkills } from './ui/skills.ts';
import { runJanitor, type JanitorOptions } from './janitor.ts';

const run = (page: Page, o: Omit<JanitorOptions, 'kinds'>) => runJanitor(page, { ...o, kinds: ['skills'] });
const MINE_A = 'e2e-20261214-ab12-skill-one';
const MINE_B = 'e2e-20261213-cd34-skill-two';
const THEIRS = ['Academic helper', 'Meeting notes', 'SQL reviewer'];
const alerts: string[] = [];

async function fakeSkills(page: Page, names: string[], opts: { wrongConfirm?: boolean; lagged?: boolean } = {}) {
  alerts.length = 0;
  page.on('dialog', async () => undefined); // replaced per test where needed; Playwright's default would dismiss
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.goto('https://app.test/');
  await page.setContent(`
  <nav><button id="customize">Customize</button></nav>
  <div id="settings" role="dialog" aria-label="Settings" hidden>
    <button>General</button><button>Account</button><button>Usage</button><button id="skillsnav">Skills</button><button>Connectors</button><button id="close">Close</button>
    <div id="panel"></div>
  </div>
  <script>
    let server = ${JSON.stringify(names)}; let shown = server.slice(); let openMenu = null;
    const lagged = ${JSON.stringify(!!opts.lagged)}; const wrong = ${JSON.stringify(!!opts.wrongConfirm)};
    function render() {
      const p = document.getElementById('panel');
      p.innerHTML = '<h2>Skills</h2><button>My Skills (' + shown.length + ')</button><button>Discover (1)</button><button id="refresh" aria-label="Refresh">r</button><button>New Skill</button>';
      p.querySelector('#refresh').onclick = () => { shown = server.slice(); render(); };
      shown.forEach((n, i) => {
        const card = document.createElement('div'); card.style.cssText = 'margin:6px 0;padding-left:300px';
        const h = document.createElement('h3'); h.textContent = n;
        const menu = document.createElement('button'); menu.innerHTML = '<svg width="10" height="10"></svg>'; // no accessible name, like the real one
        menu.onclick = () => { openMenu = openMenu === i ? null : i; render(); };
        card.append(h, menu);
        if (openMenu === i) {
          const edit = document.createElement('button'); edit.textContent = 'Edit';
          const del = document.createElement('button'); del.textContent = 'Delete';
          del.onclick = () => {
            if (!window.confirm('Are you sure you want to delete "' + (wrong ? 'Some Other Skill' : n) + '"? This cannot be undone.')) return;
            const at = server.indexOf(n);
            if (at < 0) { window.alert('Skill not found or unauthorized'); return; }
            server.splice(at, 1); openMenu = null; if (!lagged) shown = server.slice(); render();
          };
          card.append(edit, del);
        }
        p.append(card);
      });
    }
    document.getElementById('customize').onclick = () => { document.getElementById('settings').hidden = false; };
    document.getElementById('skillsnav').onclick = () => { shown = server.slice(); render(); };
    document.getElementById('close').onclick = () => { document.getElementById('settings').hidden = true; };
    window.__names = () => server.slice();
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

test('dry run lists only the prefixed skills, counts the others, and deletes nothing', () =>
  withPage(async (page) => {
    await fakeSkills(page, [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]]);
    const r = await run(page, { ...OPTS, apply: false });
    assert.deepEqual(r.skills.found, [MINE_A, MINE_B]);
    assert.equal(r.skills.leftAlone, 3);
    assert.equal((await remaining(page)).length, 5);
  }));

test('apply deletes only the prefixed skills, answering the native confirm only when it names the skill', () =>
  withPage(async (page) => {
    await fakeSkills(page, [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]]);
    const r = await run(page, OPTS);
    assert.equal(r.skills.deleted, 2);
    assert.deepEqual(await remaining(page), THEIRS);
  }));

test('a list that lags the server (it only catches up on Refresh) is still handled', () =>
  withPage(async (page) => {
    await fakeSkills(page, [THEIRS[0], MINE_A, MINE_B], { lagged: true });
    const r = await run(page, OPTS);
    assert.equal(r.skills.deleted, 2);
    assert.deepEqual(await remaining(page), [THEIRS[0]]);
  }));

test('a name that only looks like a prefix is not ours', () =>
  withPage(async (page) => {
    await fakeSkills(page, ['my e2e-20261214-ab12- skill', 'e2e-explore-0000', MINE_A]);
    const r = await run(page, OPTS);
    assert.deepEqual(r.skills.found, [MINE_A]);
    assert.deepEqual(await remaining(page), ['my e2e-20261214-ab12- skill', 'e2e-explore-0000']);
  }));

test('--run restricts the janitor to one run id', () =>
  withPage(async (page) => {
    await fakeSkills(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, runId: 'e2e-20261213-cd34' });
    assert.equal(r.skills.deleted, 1);
    assert.deepEqual(await remaining(page), [MINE_A]);
  }));

test('a native confirm that names a different skill is dismissed: nothing is deleted and the run fails', () =>
  withPage(async (page) => {
    await fakeSkills(page, [THEIRS[0], MINE_A], { wrongConfirm: true });
    await assert.rejects(run(page, OPTS), /did not name/);
    assert.deepEqual(await remaining(page), [THEIRS[0], MINE_A]);
  }));

test('copies of our own prefixed name (a retried test creates it again) are all removed, one delete each', () =>
  withPage(async (page) => {
    await fakeSkills(page, [MINE_A, THEIRS[0], MINE_A, MINE_A]);
    const r = await run(page, OPTS);
    assert.equal(r.skills.deleted, 3);
    assert.deepEqual(await remaining(page), [THEIRS[0]]);
  }));

test('refuses to delete more than the limit without force', () =>
  withPage(async (page) => {
    await fakeSkills(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, max: 1 });
    assert.match(r.skills.refused ?? '', /refusing to delete 2/);
    assert.equal((await remaining(page)).length, 2);
    assert.equal((await run(page, { ...OPTS, max: 1, force: true })).skills.deleted, 2);
  }));

test('an account with no skills is clean', () =>
  withPage(async (page) => {
    await fakeSkills(page, []);
    const r = await run(page, OPTS);
    assert.deepEqual({ found: r.skills.found.length, deleted: r.skills.deleted }, { found: 0, deleted: 0 });
  }));

test('deleteSkill returns only once the (lagging) list no longer shows the skill', () =>
  withPage(async (page) => {
    await fakeSkills(page, [THEIRS[0], MINE_A], { lagged: true });
    await openSkills(page);
    await deleteSkill(page, MINE_A);
    assert.deepEqual(await listSkillNames(page), [THEIRS[0]]);
  }));
