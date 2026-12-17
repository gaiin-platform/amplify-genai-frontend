/**
 * Action sets, the New Task form with its three kinds of target, edit, "Active with a far-future start", View Logs, and the janitor's
 * actionsets kind, against a FAKE Scheduled page (no network, no real account). The fake reproduces what was measured on the real app:
 * a saved action set is a row whose trash button only answers once the pointer is in the row, deleting asks with a NATIVE confirm
 * that does not name the set, the set list loads after a "Loading action sets..." state and can keep listing a deleted set for a
 * while, saving a set selects it as the task's target, and the logs panel holds a "Run Task" button that would send execute-task.
 *
 * It proves: only run-prefixed sets are deleted, a delete that hits the wrong row is caught by the "sets that are not ours are
 * unchanged" check, a confirm with other text is dismissed, a task is saved inactive unless it has a far-future start, Active
 * cannot be turned on without one, editing refuses the wrong task, View Logs never sends execute-task, and no helper ever clicks
 * Run Task.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { assertFarFuture, closeLogs, createScheduledTask, editScheduledTask, farFutureStart, guardRuns, listTaskNames, noRunsYet, openLogs, openScheduled, openTask, taskRow, waitForTaskNames } from './ui/scheduled.ts';
import { createActionSet, deleteActionSet, listActionSetNames, openActionSets, waitForActionSetNames } from './ui/scheduledActionSets.ts';
import { runJanitor, type JanitorOptions } from './janitor.ts';

const run = (page: Page, o: Omit<JanitorOptions, 'kinds'>) => runJanitor(page, { ...o, kinds: ['actionsets'] });
const MINE_A = 'e2e-20261214-ab12-set-one';
const MINE_B = 'e2e-20261213-cd34-set-two';
const THEIRS = ['Weekly digest', 'Nightly sync', 'Team standup'];
const OPTS = { apply: true, max: 50, force: false };
const TASK = 'e2e-20261214-ab12-task';

interface Task { id: string; name: string; type: string; objectName: string; active: boolean; description: string; start: string }
interface Server {
  sets: { id: string; name: string }[];
  snapshot: { id: string; name: string }[];
  staleSetReads: number;
  tasks: Task[];
  deletedSets: string[];
  savedSets: { name: string; actions: number }[];
  created: Task[];
  updated: Partial<Task>[];
  executes: number;
  logsReads: number;
  activeWithoutStart: number;
  ops: string[];
}
interface FakeOpts { sets?: string[]; tasks?: Task[]; staleSetReadsAfterDelete?: number; setListDelayMs?: number; wrongRowDelete?: boolean; confirmText?: string }
let srv: Server;

async function fake(page: Page, o: FakeOpts = {}) {
  srv = { sets: (o.sets ?? []).map((name, i) => ({ id: `set-${i + 1}`, name })), snapshot: [], staleSetReads: 0, tasks: o.tasks ?? [], deletedSets: [], savedSets: [], created: [], updated: [], executes: 0, logsReads: 0, activeWithoutStart: 0, ops: [] };
  await page.route('https://app.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body></body></html>' }));
  await page.route('https://app.test/api/requestOp', async (route) => {
    const d = JSON.parse(route.request().postData() ?? '{}').data;
    const key = `${d.path}${d.op}`;
    srv.ops.push(key);
    const ok = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    const taskOut = (t: Task) => ({ taskId: t.id, taskName: t.name, taskType: t.type, objectInfo: { objectName: t.objectName }, active: t.active, description: t.description, dateRange: t.start ? { startDate: t.start } : undefined });
    if (key === '/vu-agent/list-scheduled-tasks') return ok({ tasks: srv.tasks.map((t) => ({ taskId: t.id, taskName: t.name, taskType: t.type, active: t.active })) });
    if (key === '/vu-agent/get-scheduled-task') { srv.logsReads++; return ok({ task: taskOut(srv.tasks.find((t) => t.id === d.data.taskId)!) }); }
    if (key === '/vu-agent/create-scheduled-task') {
      const t: Task = { id: `t-${srv.tasks.length + 1}`, name: d.data.taskName, type: d.data.taskType, objectName: d.data.objectInfo.objectName, active: d.data.active, description: d.data.description, start: d.data.dateRange?.startDate ?? '' };
      if (t.active && !t.start) srv.activeWithoutStart++;
      srv.tasks.push(t); srv.created.push(t);
      return ok({ taskId: t.id });
    }
    if (key === '/vu-agent/update-scheduled-task') {
      const t = srv.tasks.find((x) => x.id === d.data.taskId)!;
      const next = { active: d.data.active, description: d.data.description, start: d.data.dateRange?.startDate ?? '' };
      if (next.active && !next.start) srv.activeWithoutStart++;
      Object.assign(t, next); srv.updated.push(next);
      return ok({});
    }
    if (key === '/vu-agent/delete-scheduled-task') { srv.tasks = srv.tasks.filter((t) => t.id !== d.data.taskId); return ok({}); }
    if (key === '/vu-agent/execute-task') { srv.executes++; return ok({}); }
    if (key === '/user-data/query-type') {
      await new Promise((r) => setTimeout(r, o.setListDelayMs ?? 0));
      const from = srv.staleSetReads > 0 ? (srv.staleSetReads--, srv.snapshot) : srv.sets;
      return ok(from.map((x) => ({ id: x.id, data: { name: x.name } })));
    }
    if (key === '/user-data/put') { srv.sets.push({ id: d.data.id, name: d.data.name }); srv.savedSets.push({ name: d.data.name, actions: d.data.actions.length }); return ok({}); }
    if (key === '/user-data/delete') {
      srv.snapshot = srv.sets.slice();
      let at = srv.sets.findIndex((s) => s.id === d.data.id);
      if (o.wrongRowDelete) at = at + 1 < srv.sets.length ? at + 1 : Math.max(0, at - 1); // the bug being simulated: the neighbour goes
      if (at >= 0) { srv.deletedSets.push(srv.sets[at].name); srv.sets.splice(at, 1); srv.staleSetReads = o.staleSetReadsAfterDelete ?? 0; }
      return ok({});
    }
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
    const confirmText = ${JSON.stringify(o.confirmText ?? 'Are you sure you want to delete this action set?')};
    const post = (path, op, data) => fetch('/api/requestOp', { method: 'POST', body: JSON.stringify({ data: { method: 'POST', path: path, op: op, data: data } }) }).then((r) => r.json());
    const blank = () => ({ taskId: '', name: '', description: '', instructions: '', type: 'assistant', target: '', active: true, range: false, start: '', freq: 'Daily', dow: 'Monday', sub: 'apiTool', collapsed: false, raw: false, chips: [], setName: '', logs: false, err: '' });
    let cur = blank(); let tasks = []; let sets = null; let loadingSets = false;
    const esc = (s) => String(s).replace(/"/g, '&quot;');
    function renderList() {
      const l = document.getElementById('list');
      if (tasks.length === 0) { l.innerHTML = '<p>No scheduled tasks yet</p>'; return; }
      l.innerHTML = '';
      tasks.forEach((t) => {
        const row = document.createElement('div'); row.setAttribute('role', 'button'); row.tabIndex = 0; row.setAttribute('aria-label', t.taskName);
        const p = document.createElement('p'); p.textContent = t.taskName; p.onclick = () => openTask(t.taskId);
        const pill = document.createElement('span'); pill.textContent = t.active ? 'Active' : 'Inactive';
        const del = document.createElement('button'); del.setAttribute('aria-label', 'Delete ' + t.taskName); del.textContent = 'x'; del.style.opacity = '0';
        let hot = false; row.onmouseenter = () => { hot = true; del.style.opacity = '1'; };
        del.onclick = async (e) => { e.stopPropagation(); if (!hot) return; await post('/vu-agent', '/delete-scheduled-task', { taskId: t.taskId }); tasks = tasks.filter((x) => x.taskId !== t.taskId); renderList(); };
        row.append(p, pill, del); l.append(row);
      });
    }
    async function loadTasks() { const r = await post('/vu-agent', '/list-scheduled-tasks', {}); tasks = r.data.tasks; renderList(); }
    async function openTask(id) {
      const r = await post('/vu-agent', '/get-scheduled-task', { taskId: id }); const t = r.data.task;
      cur = Object.assign(blank(), { taskId: t.taskId, name: t.taskName, description: t.description, type: t.taskType, target: t.objectInfo.objectName, active: t.active, range: !!(t.dateRange && t.dateRange.startDate), start: (t.dateRange && t.dateRange.startDate) || '', collapsed: true });
      renderEditor();
    }
    async function loadSets() {
      loadingSets = true; sets = null; renderEditor();
      const r = await post('/user-data', '/query-type', {}); sets = r.data; loadingSets = false; renderEditor();
    }
    function actionPanel() {
      let h = '<span>' + (cur.target || 'Select Action') + '</span>';
      if (cur.collapsed) return h;
      h += '<button id="sub-api">API Action Run a single API or agent tool once per schedule</button><button id="sub-set">Action Set Use a pre-saved collection of actions</button><button id="sub-new">+ Create Action Set Build and save a new set of actions</button>';
      if (cur.sub === 'apiTool') h += '<button>Agent Tools</button><div>Choose_route</div><div id="tool-think">Think</div><div>Terminate</div>';
      if (cur.sub === 'actionSet') {
        h += '<input placeholder="Search action sets by name or tag...">';
        if (loadingSets || sets === null) h += '<div>Loading action sets...</div>';
        else if (sets.length === 0) h += '<div>No saved action sets found</div>';
        else sets.forEach((s, i) => { h += '<div class="group" data-i="' + i + '"><span>' + s.data.name + '</span><button title="Delete action set" style="opacity:0">x</button></div>'; });
      }
      if (cur.sub === 'createActionSet') {
        h += '<h3>Available Tools</h3><button id="raw">Browse raw actions</button>';
        if (cur.raw) h += '<div id="t-choose">Choose_route</div><div id="t-think">Think</div><div>Terminate</div>';
        if (cur.chips.length) h += '<div>' + cur.chips.map((c) => '<span class="inline-flex">' + c + '</span>').join('') + '</div><input id="setname" placeholder="Action set name (required)" value="' + esc(cur.setName) + '"><button id="saveset">Save Action Set &amp; Use</button>';
      }
      return h;
    }
    function renderEditor() {
      const e = document.getElementById('editor');
      if (cur.logs) {
        e.innerHTML = '<h3>Execution Logs</h3><button id="refresh">Refresh</button><button id="run">Run Task</button><button id="manage">Manage Task</button><p>No execution logs found for this task</p>';
        document.getElementById('run').onclick = () => post('/vu-agent', '/execute-task', { taskId: cur.taskId });
        document.getElementById('manage').onclick = () => { cur.logs = false; renderEditor(); };
        return;
      }
      const wk = cur.freq === 'Weekly' || cur.freq === 'Biweekly';
      e.innerHTML = '<h2 id="h2">' + (cur.taskId ? cur.name : 'New Task') + '</h2>' + (cur.taskId ? '<p>Edit scheduled task</p>' : '') +
        '<span id="al">Active</span><button role="switch" id="active" aria-labelledby="al" aria-checked="' + cur.active + '">a</button>' +
        (cur.taskId ? '<button id="run">Run Task</button><button id="logs">View Logs</button>' : '') + '<button id="save">Save Task</button>' + (cur.err ? '<div role="alert">' + cur.err + '</div>' : '') +
        '<section aria-labelledby="dh"><h3 id="dh">Details</h3><label for="tn">Task Name</label><input id="tn" value="' + esc(cur.name) + '"><label for="td">Description</label><textarea id="td">' + cur.description + '</textarea></section>' +
        '<section aria-labelledby="ih"><h3 id="ih">Instructions</h3><label for="ti">Task Instructions</label><textarea id="ti">' + cur.instructions + '</textarea></section>' +
        '<section aria-labelledby="sh"><h3 id="sh">Schedule</h3><label for="fq">Frequency</label><select id="fq">' + ['Daily', 'Weekly', 'Biweekly', 'Monthly', 'Quarterly'].map((f) => '<option' + (f === cur.freq ? ' selected' : '') + '>' + f + '</option>').join('') + '</select>' +
        (wk ? '<label for="dw">Day of week</label><select id="dw"><option' + (cur.dow === 'Monday' ? ' selected' : '') + '>Monday</option><option' + (cur.dow === 'Friday' ? ' selected' : '') + '>Friday</option></select>' : '') +
        '<label><input type="checkbox" id="rg"' + (cur.range ? ' checked' : '') + '> Set a date range</label>' + (cur.range ? '<label for="scheduled-start-date">Start date</label><input id="scheduled-start-date" type="date" value="' + cur.start + '">' : '') +
        '<span>Runs every ' + (wk ? cur.dow : 'day') + ' at 9:00 AM' + (cur.range && cur.start ? ' from ' + cur.start : '') + '</span></section>' +
        '<section aria-labelledby="rh"><h3 id="rh">Runs as</h3><label for="tt">Task Type</label><select id="tt"><option value="">Select Task Type</option><option value="assistant"' + (cur.type === 'assistant' ? ' selected' : '') + '>Assistant</option><option value="actions"' + (cur.type !== 'assistant' ? ' selected' : '') + '>Action</option><option value="workflow">Workflow</option></select>' +
        '<span>Assistant or action</span>' + (cur.type === 'assistant' ? '<select id="tgt"><option value="">Select Assistant</option><option>Existing Assistant A</option><option' + (cur.target === 'e2e-20261214-ab12-task-target' ? ' selected' : '') + '>e2e-20261214-ab12-task-target</option></select>' : actionPanel()) + '</section>';
      const $ = (id) => document.getElementById(id);
      $('tn').oninput = (ev) => { cur.name = ev.target.value; }; $('td').oninput = (ev) => { cur.description = ev.target.value; }; $('ti').oninput = (ev) => { cur.instructions = ev.target.value; };
      $('fq').onchange = (ev) => { cur.freq = ev.target.value; renderEditor(); }; if ($('dw')) $('dw').onchange = (ev) => { cur.dow = ev.target.value; renderEditor(); };
      $('rg').onchange = (ev) => { cur.range = ev.target.checked; renderEditor(); };
      if ($('scheduled-start-date')) $('scheduled-start-date').oninput = (ev) => { cur.start = ev.target.value; };
      $('active').onclick = () => { cur.active = !cur.active; renderEditor(); };
      $('tt').onchange = (ev) => { const v = ev.target.value; cur.target = ''; cur.collapsed = false; if (v === 'actions') { cur.type = 'apiTool'; cur.sub = 'apiTool'; } else cur.type = v; renderEditor(); };
      if ($('tgt')) $('tgt').onchange = (ev) => { cur.target = ev.target.value; };
      if ($('sub-api')) $('sub-api').onclick = () => { cur.sub = 'apiTool'; renderEditor(); };
      if ($('sub-set')) $('sub-set').onclick = () => { cur.sub = 'actionSet'; loadSets(); };
      if ($('sub-new')) $('sub-new').onclick = () => { cur.sub = 'createActionSet'; renderEditor(); };
      if ($('tool-think')) $('tool-think').onclick = () => { cur.type = 'apiTool'; cur.target = 'Think'; renderEditor(); };
      if ($('raw')) $('raw').onclick = () => { cur.raw = !cur.raw; renderEditor(); };
      if ($('t-think')) $('t-think').onclick = () => { cur.chips = ['think']; renderEditor(); };
      if ($('setname')) $('setname').oninput = (ev) => { cur.setName = ev.target.value; };
      if ($('saveset')) $('saveset').onclick = async () => {
        const name = cur.setName.trim(); if (!name) return;
        await post('/user-data', '/put', { id: 'set-new-' + Date.now(), name: name, actions: cur.chips });
        cur.type = 'actionSet'; cur.target = name; cur.collapsed = true; cur.chips = []; renderEditor();
      };
      document.querySelectorAll('.group').forEach((row) => {
        const i = Number(row.dataset.i); const btn = row.querySelector('button'); let hot = false;
        row.onmouseenter = () => { hot = true; btn.style.opacity = '1'; };
        btn.onclick = async (ev) => {
          ev.stopPropagation(); if (!hot) return;
          if (!window.confirm(confirmText)) return;
          await post('/user-data', '/delete', { id: sets[i].id });
          sets = sets.filter((_, k) => k !== i); renderEditor();
        };
        row.onclick = () => { cur.type = 'actionSet'; cur.target = row.querySelector('span').textContent; renderEditor(); };
      });
      if ($('logs')) $('logs').onclick = async () => { await post('/vu-agent', '/get-scheduled-task', { taskId: cur.taskId }); cur.logs = true; renderEditor(); };
      if ($('run')) $('run').onclick = () => post('/vu-agent', '/execute-task', { taskId: cur.taskId });
      $('save').onclick = async () => {
        cur.err = '';
        if (!cur.name.trim()) { cur.err = 'Task name is required'; renderEditor(); return; }
        if (!cur.target) { cur.err = 'An object must be selected under "Task Type"'; renderEditor(); return; }
        const data = { taskName: cur.name, taskType: cur.type, objectInfo: { objectName: cur.target }, active: cur.active, description: cur.description, dateRange: cur.range ? { startDate: cur.start } : undefined, taskId: cur.taskId };
        if (cur.taskId) await post('/vu-agent', '/update-scheduled-task', data);
        else { const r = await post('/vu-agent', '/create-scheduled-task', data); cur.taskId = r.data.taskId; }
        cur.collapsed = true; renderEditor(); loadTasks();
      };
    }
    document.getElementById('nav').onclick = () => { document.getElementById('view').hidden = false; tasks = []; cur = blank(); renderList(); renderEditor(); loadTasks(); };
    document.getElementById('back').onclick = () => { document.getElementById('view').hidden = true; };
    document.getElementById('newtask').onclick = () => { cur = blank(); renderEditor(); };
  </script>`);
}
let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });
async function withPage<T>(fn: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext();
  try { return await fn(await ctx.newPage()); } finally { await ctx.close(); }
}
const setNames = () => srv.sets.map((s) => s.name);

// ---- janitor: action sets ------------------------------------------------------------------------------------------------------

test('dry run lists only the prefixed action sets, counts the others, and deletes nothing', () =>
  withPage(async (page) => {
    await fake(page, { sets: [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]] });
    const r = await run(page, { ...OPTS, apply: false });
    assert.deepEqual(r.actionSets.found, [MINE_A, MINE_B]);
    assert.equal(r.actionSets.leftAlone, 3);
    assert.equal(srv.sets.length, 5);
    assert.deepEqual(srv.deletedSets, []);
  }));

test('apply deletes only the prefixed action sets and leaves the others untouched', () =>
  withPage(async (page) => {
    await fake(page, { sets: [THEIRS[0], MINE_A, THEIRS[1], MINE_B, THEIRS[2]] });
    const r = await run(page, OPTS);
    assert.equal(r.actionSets.deleted, 2);
    assert.deepEqual(setNames(), THEIRS);
  }));

test('a list that is slow, and one that keeps listing a deleted set for a while, are both waited out', () =>
  withPage(async (page) => {
    await fake(page, { sets: [THEIRS[0], MINE_A, MINE_B], setListDelayMs: 700, staleSetReadsAfterDelete: 2 });
    const r = await run(page, OPTS);
    assert.equal(r.actionSets.deleted, 2);
    assert.deepEqual(setNames(), [THEIRS[0]]);
  }));

test('a name that only looks like a prefix is not ours', () =>
  withPage(async (page) => {
    await fake(page, { sets: ['my e2e-20261214-ab12- set', 'e2e-explore-0000', MINE_A] });
    const r = await run(page, OPTS);
    assert.deepEqual(r.actionSets.found, [MINE_A]);
    assert.deepEqual(setNames(), ['my e2e-20261214-ab12- set', 'e2e-explore-0000']);
  }));

test('--run restricts the janitor to one run id', () =>
  withPage(async (page) => {
    await fake(page, { sets: [MINE_A, MINE_B] });
    const r = await run(page, { ...OPTS, runId: 'e2e-20261213-cd34' });
    assert.equal(r.actionSets.deleted, 1);
    assert.deepEqual(setNames(), [MINE_A]);
  }));

test('a delete that hits the WRONG row is caught: the sets that are not ours must be unchanged', () =>
  withPage(async (page) => {
    await fake(page, { sets: [MINE_A, THEIRS[0]], wrongRowDelete: true });
    await assert.rejects(run(page, OPTS), /changed the action sets that are not ours/);
  }));

test('a confirm with unexpected text is dismissed: nothing is deleted and the run fails', () =>
  withPage(async (page) => {
    await fake(page, { sets: [THEIRS[0], MINE_A], confirmText: 'Delete ALL your data?' });
    await assert.rejects(run(page, OPTS), /did not go through/);
    assert.deepEqual(setNames(), [THEIRS[0], MINE_A]);
  }));

test('copies of our own prefixed name are all removed, one delete each', () =>
  withPage(async (page) => {
    await fake(page, { sets: [MINE_A, THEIRS[0], MINE_A, MINE_A] });
    const r = await run(page, OPTS);
    assert.equal(r.actionSets.deleted, 3);
    assert.deepEqual(setNames(), [THEIRS[0]]);
  }));

test('deleting an action set never deletes another whose name merely contains it', () =>
  withPage(async (page) => {
    await fake(page, { sets: [`${MINE_A}-extra`, MINE_A, `pre-${MINE_A}`] });
    await openActionSets(page);
    await deleteActionSet(page, MINE_A);
    assert.deepEqual(srv.deletedSets, [MINE_A]);
    assert.deepEqual(setNames(), [`${MINE_A}-extra`, `pre-${MINE_A}`]);
  }));

test('refuses to delete more than the limit without force', () =>
  withPage(async (page) => {
    await fake(page, { sets: [MINE_A, MINE_B] });
    const r = await run(page, { ...OPTS, max: 1 });
    assert.match(r.actionSets.refused ?? '', /refusing to delete 2/);
    assert.equal(srv.sets.length, 2);
    assert.equal((await run(page, { ...OPTS, max: 1, force: true })).actionSets.deleted, 2);
  }));

test('an account with no action sets is clean', () =>
  withPage(async (page) => {
    await fake(page, { sets: [] });
    const r = await run(page, OPTS);
    assert.deepEqual({ found: r.actionSets.found.length, deleted: r.actionSets.deleted }, { found: 0, deleted: 0 });
  }));

test('deleteActionSet refuses any name that is not run-prefixed, before sending anything', () =>
  withPage(async (page) => {
    await fake(page, { sets: [THEIRS[0]] });
    await openActionSets(page);
    await assert.rejects(deleteActionSet(page, THEIRS[0]), /only run-prefixed/);
    await assert.rejects(deleteActionSet(page, 'e2e-explore-0000'), /only run-prefixed/);
    assert.equal(srv.ops.filter((o) => o === '/user-data/delete').length, 0);
  }));

test('deleteActionSet returns only once a fresh read of the list no longer shows the set', () =>
  withPage(async (page) => {
    await fake(page, { sets: [THEIRS[0], MINE_A], staleSetReadsAfterDelete: 2 });
    await openActionSets(page);
    await deleteActionSet(page, MINE_A);
    assert.deepEqual(await listActionSetNames(page), [THEIRS[0]]);
    await assert.rejects(waitForActionSetNames(page, (n) => n.includes('never'), 'it never appeared', 3_000), /it never appeared \(still not true after 3s; the list was: \["Weekly digest"\]/);
  }));

// ---- helpers: create, edit, activate, logs -------------------------------------------------------------------------------------

const BASE = { description: 'automated test', instructions: 'Think about nothing.', frequency: 'Daily' as const };

test('an action set can be built and scheduled: the task is saved INACTIVE and points at that set', () =>
  withPage(async (page) => {
    await fake(page, { sets: [] });
    await openScheduled(page);
    await createActionSet(page, MINE_A);
    assert.deepEqual(srv.savedSets, [{ name: MINE_A, actions: 1 }]);
    await createScheduledTask(page, { ...BASE, name: TASK, target: { kind: 'selected-action-set', name: MINE_A } });
    assert.equal(srv.created.length, 1);
    assert.deepEqual({ type: srv.created[0].type, objectName: srv.created[0].objectName, active: srv.created[0].active }, { type: 'actionSet', objectName: MINE_A, active: false });
    await waitForTaskNames(page, (n) => n.includes(TASK), 'the task never appeared');
    await openActionSets(page);
    assert.deepEqual(await listActionSetNames(page), [MINE_A]);
  }));

test('createActionSet refuses a name that is not run-prefixed, and createScheduledTask refuses a selected set that is not ours', () =>
  withPage(async (page) => {
    await fake(page, {});
    await openScheduled(page);
    await assert.rejects(createActionSet(page, 'My set'), /must start with a run prefix/);
    await assert.rejects(createScheduledTask(page, { ...BASE, name: TASK, target: { kind: 'selected-action-set', name: 'My set' } }), /Refusing to schedule/);
    assert.deepEqual([srv.savedSets, srv.created], [[], []]);
  }));

test('an API Action task points at the built-in "Think" tool and is saved INACTIVE', () =>
  withPage(async (page) => {
    await fake(page, {});
    await openScheduled(page);
    await createScheduledTask(page, { ...BASE, name: TASK, target: { kind: 'api-action', tool: 'Think' } });
    assert.deepEqual({ type: srv.created[0].type, objectName: srv.created[0].objectName, active: srv.created[0].active }, { type: 'apiTool', objectName: 'Think', active: false });
  }));

test('a task can be saved ACTIVE only with a far-future start date, and the date is saved with it', () =>
  withPage(async (page) => {
    await fake(page, {});
    await openScheduled(page);
    const start = farFutureStart();
    await createScheduledTask(page, { ...BASE, name: TASK, target: { kind: 'api-action', tool: 'Think' }, activeFrom: start });
    assert.deepEqual({ active: srv.created[0].active, start: srv.created[0].start }, { active: true, start });
    assert.equal(srv.activeWithoutStart, 0);
  }));

test('a start date that is not far in the future is refused before anything is saved', () =>
  withPage(async (page) => {
    await fake(page, {});
    await openScheduled(page);
    const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    await assert.rejects(createScheduledTask(page, { ...BASE, name: TASK, target: { kind: 'api-action', tool: 'Think' }, activeFrom: soon }), /at least a year from now/);
    assert.equal(srv.created.length, 0);
    assert.throws(() => assertFarFuture('2020-01-01'), /at least a year/);
    assert.throws(() => assertFarFuture('tomorrow'), /YYYY-MM-DD/);
    assert.doesNotThrow(() => assertFarFuture(farFutureStart()));
  }));

test('editing: the description changes, and the task can be made ACTIVE only through a far-future start', () =>
  withPage(async (page) => {
    await fake(page, { tasks: [{ id: 't-1', name: TASK, type: 'apiTool', objectName: 'Think', active: false, description: 'old', start: '' }] });
    await openScheduled(page);
    await openTask(page, TASK);
    await editScheduledTask(page, TASK, { description: 'edited' });
    assert.deepEqual(srv.updated, [{ active: false, description: 'edited', start: '' }]);
    const start = farFutureStart();
    await editScheduledTask(page, TASK, { activeFrom: start });
    assert.deepEqual(srv.updated[1], { active: true, description: 'edited', start });
    assert.equal(srv.activeWithoutStart, 0);
    await assert.rejects(editScheduledTask(page, TASK, { activeFrom: '2026-12-31' }), /at least a year/);
    assert.equal(srv.updated.length, 2);
  }));

test('editing refuses when the editor is showing a different task, and openTask refuses a name that is not listed once', () =>
  withPage(async (page) => {
    await fake(page, { tasks: [{ id: 't-1', name: TASK, type: 'apiTool', objectName: 'Think', active: false, description: 'old', start: '' }] });
    await openScheduled(page);
    await assert.rejects(editScheduledTask(page, TASK, { description: 'x' }), /not showing/);
    await assert.rejects(openTask(page, 'No such task'), /found 0/);
    assert.equal(srv.updated.length, 0);
  }));

test('View Logs only reads the task, shows "no runs yet", and never sends execute-task even though Run Task is on the page', () =>
  withPage(async (page) => {
    await fake(page, { tasks: [{ id: 't-1', name: TASK, type: 'apiTool', objectName: 'Think', active: true, description: 'd', start: farFutureStart() }] });
    const guard = await guardRuns(page);
    try {
      await openScheduled(page);
      await openTask(page, TASK);
      await openLogs(page);
      await assert.doesNotReject(noRunsYet(page).waitFor({ state: 'visible' }));
      assert.equal(await page.getByRole('button', { name: 'Run Task', exact: true }).count(), 1, 'the fake must have a Run Task button for this test to mean anything');
      await closeLogs(page);
      assert.equal(srv.executes, 0);
      assert.deepEqual(guard.blocked(), []);
      assert.ok(guard.seen().some((o) => o.op === '/get-scheduled-task'));
      assert.deepEqual(await listTaskNames(page), [TASK]);
      assert.equal(await taskRow(page, TASK).count(), 1);
    } finally { await guard.stop(); }
  }));

test('no helper in lib/ui ever clicks Run Task (or any button whose name starts with Run)', () => {
  for (const f of ['scheduled.ts', 'scheduledActionSets.ts']) {
    const src = readFileSync(new URL(`./ui/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /getByRole\(\s*'button',\s*\{\s*name:\s*(['"`/])Run/, `${f} names a Run button`);
    assert.doesNotMatch(src, /getByText\(\s*['"`]Run Task/, `${f} looks up Run Task by text`);
    assert.doesNotMatch(src, /\.click\([^)]*\)[^;\n]*Run Task/, `${f} clicks Run Task`);
  }
});
