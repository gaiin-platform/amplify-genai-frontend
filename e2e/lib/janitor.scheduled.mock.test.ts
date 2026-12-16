/**
 * The janitor's scheduled-tasks kind, and the helpers in ui/scheduled.ts, against a FAKE Scheduled page (no network, no real account).
 * It reproduces what was measured on the real app: the page lists "No scheduled tasks yet" until its list read returns, the read can be
 * slow, a delete has NO confirmation and only edits the page's own copy of the list, a deleted task can still come back in the next
 * read for a while, and a row's buttons ignore clicks until the pointer has entered the row. It proves: only run-prefixed tasks are
 * deleted, the others are counted and left alone, a confirmation that names another task is dismissed and fails, copies of our own
 * name are all removed, the limit holds, deleteScheduledTask returns only once a fresh read no longer shows the task, a saved task is
 * always INACTIVE, a task can only be pointed at a prefixed assistant, and any execute-task request ("Run Task") is aborted.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { createScheduledTask, deleteScheduledTask, guardRuns, listTaskNames, openScheduled, waitForTaskNames } from './ui/scheduled.ts';
import { runJanitor, type JanitorOptions } from './janitor.ts';

const run = (page: Page, o: Omit<JanitorOptions, 'kinds'>) => runJanitor(page, { ...o, kinds: ['scheduled'] });
const MINE_A = 'e2e-20261214-ab12-task-one';
const MINE_B = 'e2e-20261213-cd34-task-two';
const THEIRS = ['Weekly report', 'Nightly cleanup', 'Monday digest'];
const OPTS = { apply: true, max: 50, force: false };

interface Server {
  tasks: { id: number; name: string; active: boolean }[];
  /** Reads answered with the list as it was before the last delete (the server catching up). */
  staleReads: number;
  snapshot: { id: number; name: string; active: boolean }[];
  listDelayMs: number;
  deletes: string[];
  executes: number;
  created: { name: string; active: boolean; assistant: string }[];
  ops: string[];
}
interface FakeOpts { confirm?: 'right' | 'wrong' | 'dialog-right' | 'dialog-wrong'; staleReadsAfterDelete?: number; listDelayMs?: number }
let srv: Server;

async function fakeScheduled(page: Page, names: string[], opts: FakeOpts = {}) {
  srv = { tasks: names.map((name, i) => ({ id: i + 1, name, active: true })), staleReads: 0, snapshot: [], listDelayMs: opts.listDelayMs ?? 0, deletes: [], executes: 0, created: [], ops: [] };
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.route('https://app.test/api/requestOp', async (route) => {
    const d = JSON.parse(route.request().postData() ?? '{}').data;
    srv.ops.push(d.op);
    const ok = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    if (d.op === '/list-scheduled-tasks') {
      await new Promise((r) => setTimeout(r, srv.listDelayMs));
      const from = srv.staleReads > 0 ? (srv.staleReads--, srv.snapshot) : srv.tasks;
      return ok({ tasks: from.map((t) => ({ taskId: String(t.id), taskName: t.name, taskType: 'assistant', active: t.active })) });
    }
    if (d.op === '/delete-scheduled-task') {
      srv.snapshot = srv.tasks.slice();
      const at = srv.tasks.findIndex((t) => String(t.id) === d.data.taskId);
      if (at >= 0) { srv.deletes.push(srv.tasks[at].name); srv.tasks.splice(at, 1); srv.staleReads = opts.staleReadsAfterDelete ?? 0; }
      return ok({});
    }
    if (d.op === '/create-scheduled-task') {
      srv.created.push({ name: d.data.taskName, active: d.data.active, assistant: d.data.objectInfo.objectName });
      srv.tasks.push({ id: 100 + srv.created.length, name: d.data.taskName, active: d.data.active });
      return ok({ taskId: String(100 + srv.created.length) });
    }
    if (d.op === '/execute-task') { srv.executes++; return ok({}); }
    return ok({});
  });
  await page.goto('https://app.test/');
  await page.setContent(`
  <nav><button>Chats</button><button id="nav">Scheduled</button></nav>
  <div id="view" hidden>
    <button aria-label="Back to chat" id="back">x</button><span>Scheduled Tasks</span>
    <button id="newtask">New Task</button>
    <div id="list"></div>
    <div id="editor"></div>
  </div>
  <script>
    const confirmMode = ${JSON.stringify(opts.confirm ?? null)};
    let shown = [];
    const post = (op, data) => fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ data: { method: 'POST', path: '/vu-agent', op, data } }) }).then((r) => r.json());
    function renderList(loading) {
      const l = document.getElementById('list');
      if (shown.length === 0) { l.innerHTML = '<p>No scheduled tasks yet</p>'; return; }
      l.innerHTML = '';
      shown.forEach((t) => {
        const row = document.createElement('div'); row.setAttribute('role', 'button'); row.tabIndex = 0; row.setAttribute('aria-label', t.taskName);
        const p = document.createElement('p'); p.textContent = t.taskName;
        const pill = document.createElement('span'); pill.textContent = t.active ? 'Active' : 'Inactive';
        const del = document.createElement('button'); del.setAttribute('aria-label', 'Delete ' + t.taskName); del.title = 'Delete task'; del.textContent = 'x'; del.style.marginLeft = '300px'; del.style.opacity = '0';
        let hot = false; row.onmouseenter = () => { hot = true; del.style.opacity = '1'; }; // the real buttons only react once the pointer has been in the row
        del.onclick = async (e) => {
          e.stopPropagation(); if (!hot) return;
          if (confirmMode === 'dialog-right' || confirmMode === 'dialog-wrong') { // the in-page ConfirmDialog of newer builds
            const ok = await new Promise((resolve) => {
              const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-labelledby', 'cdt');
              d.innerHTML = '<h2 id="cdt">Delete scheduled task?</h2><div>Are you sure you want to delete "' + (confirmMode === 'dialog-wrong' ? 'Some Other Task' : t.taskName) + '"? This cannot be undone.</div><button id="cx">Cancel</button><button id="cd">Delete</button>';
              document.body.append(d);
              d.querySelector('#cx').onclick = () => { d.remove(); resolve(false); };
              d.querySelector('#cd').onclick = () => { d.remove(); resolve(true); };
            });
            if (!ok) return;
          } else if (confirmMode && !window.confirm('Delete "' + (confirmMode === 'wrong' ? 'Some Other Task' : t.taskName) + '"?')) return;
          await post('/delete-scheduled-task', { taskId: t.taskId });
          shown = shown.filter((x) => x.taskId !== t.taskId); renderList(); // local only, no re-read
        };
        row.append(p, pill, del); l.append(row);
      });
    }
    async function load() { const r = await post('/list-scheduled-tasks', {}); shown = r.data.tasks; renderList(); }
    function renderEditor() {
      const e = document.getElementById('editor');
      e.innerHTML = '<h2 id="h2">New Task</h2><button role="switch" id="active" aria-checked="true" aria-label="Active">a</button><button id="save">Save Task</button><div id="err"></div>' +
      '<label for="tn">Task Name</label><input id="tn"><label for="td">Description</label><textarea id="td"></textarea><label for="ti">Task Instructions</label><textarea id="ti"></textarea>' +
      '<section aria-labelledby="sh"><h3 id="sh">Schedule</h3><label for="fq">Frequency</label><select id="fq"><option>Daily</option><option>Weekly</option><option>Biweekly</option><option>Monthly</option><option>Quarterly</option></select><span id="dowbox"></span></section>' +
      '<section aria-labelledby="rh"><h3 id="rh">Runs as</h3><label for="tt">Task Type</label><select id="tt"><option value="">Select Task Type</option><option value="assistant" selected>Assistant</option></select><span>Assistant or action</span><select id="tgt"><option value="">Select Assistant</option><option>Existing Assistant A</option><option>${MINE_A}-ast</option></select></section>';
      const sw = document.getElementById('active'); sw.onclick = () => sw.setAttribute('aria-checked', sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
      document.getElementById('fq').onchange = (ev) => { document.getElementById('dowbox').innerHTML = /Weekly|Biweekly/.test(ev.target.value) ? '<label for="dw">Day of week</label><select id="dw"><option>Monday</option><option>Friday</option></select>' : ''; };
      document.getElementById('save').onclick = async () => {
        const name = document.getElementById('tn').value.trim();
        if (!name) { document.getElementById('err').innerHTML = '<div role="alert">Task name is required</div>'; return; }
        const tgt = document.getElementById('tgt'); const objectName = tgt.value;
        await post('/create-scheduled-task', { taskName: name, active: sw.getAttribute('aria-checked') === 'true', objectInfo: { objectId: 'x', objectName } });
        document.getElementById('h2').textContent = name; load();
      };
    }
    document.getElementById('nav').onclick = () => { document.getElementById('view').hidden = false; shown = []; renderList(); renderEditor(); load(); };
    document.getElementById('back').onclick = () => { document.getElementById('view').hidden = true; };
    document.getElementById('newtask').onclick = renderEditor;
  </script>`);
}

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });
async function withPage<T>(fn: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext();
  try { return await fn(await ctx.newPage()); } finally { await ctx.close(); }
}
const serverNames = () => srv.tasks.map((t) => t.name);

test('dry run lists only the prefixed tasks, counts the others, and deletes nothing', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]]);
    const r = await run(page, { ...OPTS, apply: false });
    assert.deepEqual(r.scheduled.found, [MINE_A, MINE_B]);
    assert.equal(r.scheduled.leftAlone, 3);
    assert.equal(srv.tasks.length, 5);
    assert.deepEqual(srv.deletes, []);
  }));

test('apply deletes only the prefixed tasks and leaves the others untouched', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]]);
    const r = await run(page, OPTS);
    assert.equal(r.scheduled.deleted, 2);
    assert.deepEqual(serverNames(), THEIRS);
    assert.equal(srv.executes, 0);
  }));

test('a list read that is slow is not mistaken for an empty account (the page shows "No scheduled tasks yet" until it returns)', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [MINE_A, THEIRS[0]], { listDelayMs: 1500 });
    const r = await run(page, OPTS);
    assert.deepEqual(r.scheduled.found, [MINE_A]);
    assert.deepEqual(serverNames(), [THEIRS[0]]);
  }));

test('a server that keeps listing a deleted task for a while is waited out, and the delete is only reported once it is gone', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A, MINE_B], { staleReadsAfterDelete: 2 });
    const r = await run(page, OPTS);
    assert.equal(r.scheduled.deleted, 2);
    assert.deepEqual(serverNames(), [THEIRS[0]]);
  }));

test('a name that only looks like a prefix is not ours', () =>
  withPage(async (page) => {
    await fakeScheduled(page, ['my e2e-20261214-ab12- task', 'e2e-explore-0000', MINE_A]);
    const r = await run(page, OPTS);
    assert.deepEqual(r.scheduled.found, [MINE_A]);
    assert.deepEqual(serverNames(), ['my e2e-20261214-ab12- task', 'e2e-explore-0000']);
  }));

test('--run restricts the janitor to one run id', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, runId: 'e2e-20261213-cd34' });
    assert.equal(r.scheduled.deleted, 1);
    assert.deepEqual(serverNames(), [MINE_A]);
  }));

test('a confirmation that names a different task is dismissed: nothing is deleted and the run fails', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A], { confirm: 'wrong' });
    await assert.rejects(run(page, OPTS), /did not name/);
    assert.deepEqual(serverNames(), [THEIRS[0], MINE_A]);
  }));

test('a confirmation that names the task is accepted (should the app ever add one)', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A], { confirm: 'right' });
    const r = await run(page, OPTS);
    assert.equal(r.scheduled.deleted, 1);
    assert.deepEqual(serverNames(), [THEIRS[0]]);
  }));

test('an in-page confirmation dialog that names the task is confirmed, and one that names another task is cancelled', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A], { confirm: 'dialog-right' });
    assert.equal((await run(page, OPTS)).scheduled.deleted, 1);
    assert.deepEqual(serverNames(), [THEIRS[0]]);
    await withPage(async (p2) => {
      await fakeScheduled(p2, [THEIRS[0], MINE_A], { confirm: 'dialog-wrong' });
      await assert.rejects(run(p2, OPTS), /did not name/);
      assert.deepEqual(serverNames(), [THEIRS[0], MINE_A]);
      assert.equal(await p2.getByRole('dialog').count(), 0, 'the dialog that named another task must be cancelled, not left open');
    });
  }));

test('copies of our own prefixed name (a retried test creates it again) are all removed, one delete each', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [MINE_A, THEIRS[0], MINE_A, MINE_A]);
    const r = await run(page, OPTS);
    assert.equal(r.scheduled.deleted, 3);
    assert.deepEqual(serverNames(), [THEIRS[0]]);
  }));

test('deleting a task never deletes another whose name merely contains it', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [`${MINE_A}-extra`, MINE_A, `pre-${MINE_A}`]);
    await openScheduled(page);
    await deleteScheduledTask(page, MINE_A);
    assert.deepEqual(srv.deletes, [MINE_A]);
    assert.deepEqual(serverNames(), [`${MINE_A}-extra`, `pre-${MINE_A}`]);
  }));

test('refuses to delete more than the limit without force', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [MINE_A, MINE_B]);
    const r = await run(page, { ...OPTS, max: 1 });
    assert.match(r.scheduled.refused ?? '', /refusing to delete 2/);
    assert.equal(srv.tasks.length, 2);
    assert.equal((await run(page, { ...OPTS, max: 1, force: true })).scheduled.deleted, 2);
  }));

test('an account with no scheduled tasks is clean', () =>
  withPage(async (page) => {
    await fakeScheduled(page, []);
    const r = await run(page, OPTS);
    assert.deepEqual({ found: r.scheduled.found.length, deleted: r.scheduled.deleted }, { found: 0, deleted: 0 });
  }));

test('deleteScheduledTask refuses a task that is not there, and a non-prefixed name that is listed twice', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], THEIRS[0], MINE_A]);
    await openScheduled(page);
    await assert.rejects(deleteScheduledTask(page, 'No such task'), /found none/);
    await assert.rejects(deleteScheduledTask(page, THEIRS[0]), /exactly one/);
    assert.equal(srv.tasks.length, 3);
    assert.deepEqual(srv.deletes, []);
  }));

test('deleteScheduledTask returns only once a fresh read of the list no longer shows the task', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0], MINE_A], { staleReadsAfterDelete: 2 });
    await openScheduled(page);
    await deleteScheduledTask(page, MINE_A);
    assert.deepEqual(await listTaskNames(page), [THEIRS[0]]);
    assert.ok(srv.ops.filter((o) => o === '/list-scheduled-tasks').length >= 4, 'it must have re-read the list until the server stopped listing the task');
  }));

test('waitForTaskNames gives up with a message that shows the list, instead of passing on a single read', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0]]);
    await openScheduled(page);
    await assert.rejects(waitForTaskNames(page, (n) => n.includes('never'), 'the task never appeared', 3_000), /never appeared \(still not true after 3s; the list was: \["Weekly report"\]/);
  }));

test('createScheduledTask saves the task INACTIVE even though the form starts with Active on', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0]]);
    await openScheduled(page);
    await createScheduledTask(page, { name: `${MINE_A}-new`, description: 'd', instructions: 'i', frequency: 'Weekly', dayOfWeek: 'Friday', target: { kind: 'assistant', name: `${MINE_A}-ast` } });
    assert.deepEqual(srv.created, [{ name: `${MINE_A}-new`, active: false, assistant: `${MINE_A}-ast` }]);
    await waitForTaskNames(page, (n) => n.includes(`${MINE_A}-new`), 'the new task never appeared');
  }));

test('createScheduledTask refuses to point a task at an assistant that is not ours, before touching the page', () =>
  withPage(async (page) => {
    await fakeScheduled(page, []);
    await openScheduled(page);
    await assert.rejects(createScheduledTask(page, { name: `${MINE_A}-new`, description: 'd', instructions: 'i', frequency: 'Daily', target: { kind: 'assistant', name: 'Existing Assistant A' } }), /Refusing to schedule/);
    assert.deepEqual(srv.created, []);
  }));

test('guardRuns aborts an execute-task request, records it, and lets every other request through', () =>
  withPage(async (page) => {
    await fakeScheduled(page, [THEIRS[0]]);
    const guard = await guardRuns(page);
    try {
      await openScheduled(page); // list read passes through the guard
      const outcome = await page.evaluate(async () => {
        try { await fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ data: { method: 'POST', path: '/vu-agent', op: '/execute-task', data: { taskId: '1' } } }) }); return 'sent'; } catch { return 'aborted'; }
      });
      assert.equal(outcome, 'aborted');
      assert.equal(srv.executes, 0, 'the run reached the server');
      assert.deepEqual(guard.blocked().map((o) => o.op), ['/execute-task']);
      assert.ok(guard.seen().some((o) => o.op === '/list-scheduled-tasks'));
      assert.deepEqual(await listTaskNames(page), [THEIRS[0]]);
    } finally { await guard.stop(); }
    // once stopped, nothing is intercepted any more
    const after = await page.evaluate(async () => (await fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ data: { method: 'POST', path: '/vu-agent', op: '/execute-task', data: {} } }) })).status);
    assert.equal(after, 200);
    assert.equal(srv.executes, 1);
  }));
