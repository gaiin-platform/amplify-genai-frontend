import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ceilingBeforeRun, estimateRun, estimateUsd } from './cost.ts';
import { criticalFailures, explain } from './correlate.ts';
import { NOT_COVERED } from './coverage.ts';
import { parseServices, parseUi } from './parse.ts';
import { renderHtml, renderMarkdown } from './render.ts';
import type { ReportInput, ServicesRun, UiTest } from './types.ts';

const spec = (title: string, tests: unknown[], tags: string[] = ['smoke']) => ({ title, file: 'a/b.spec.ts', line: 3, tags, tests });
const result = (status: string, extra: Record<string, unknown> = {}) => ({ status, retry: 0, duration: 1000, ...extra });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pw = (specs: unknown[]): any => ({ suites: [{ specs: [], suites: [{ specs }] }] });

test('parseUi classifies passed, failed, flaky (passed on retry) and skipped, and keeps tags and svc', () => {
  const ui = parseUi(
    pw([
      spec('ok', [{ status: 'expected', results: [result('passed')], annotations: [{ type: 'svc', description: 'lambda' }] }], ['smoke', 'costly']),
      spec('bad', [{ status: 'unexpected', results: [result('failed', { error: { message: 'boom' } }), result('failed', { retry: 1, error: { message: 'boom again' } })] }]),
      spec('wobbly', [{ status: 'flaky', results: [result('failed', { error: { message: 'first try' } }), result('passed', { retry: 1 })] }]),
      spec('nope', [{ status: 'skipped', results: [result('skipped')], annotations: [{ type: 'skip', description: 'not offered here' }] }]),
    ]),
  );
  assert.deepEqual(ui.map((t) => t.outcome), ['passed', 'failed', 'flaky', 'skipped']);
  assert.deepEqual(ui[0].tags, ['@smoke', '@costly']);
  assert.deepEqual(ui[0].svc, ['lambda']);
  assert.equal(ui[1].attempts, 2);
  assert.match(ui[1].error ?? '', /boom again/, 'the LAST failure is the one reported');
  assert.equal(ui[3].skipReason, 'not offered here');
});

test('error text is stripped of colour codes and redacted (a cookie header in a call log must not reach the report)', () => {
  const msg = '\u001b[31mError\u001b[39m: x\n  - cookie: __Host-next-auth.csrf-token=FAKEFAKEFAKE1234; other=zzz\n  - accept: */*';
  const [t] = parseUi(pw([spec('bad', [{ status: 'unexpected', results: [result('failed', { error: { message: msg } })] }])]));
  assert.ok(!/FAKEFAKEFAKE1234/.test(t.error ?? ''), t.error);
  assert.ok(!t.error?.includes('\u001b'));
});

test('attachment paths are made relative to the run directory and only trace/screenshot kinds are kept', () => {
  const [t] = parseUi(
    pw([spec('bad', [{ status: 'unexpected', results: [result('failed', { attachments: [{ name: 'trace', path: '/runs/r1/artifacts/x/trace.zip' }, { name: 'video', path: '/runs/r1/v.webm' }, { name: 'screenshot', path: '/runs/r1/artifacts/x/s.png' }] })] }])]),
    '/runs/r1',
  );
  assert.deepEqual(t.attachments.map((a) => a.path), ['artifacts/x/trace.zip', 'artifacts/x/s.png']);
});

const services = (results: ServicesRun['results'], tiers = ['edge', 'external']): ServicesRun => ({ meta: { tiers, partial: false }, results });
const failedTest = (svc: string[]): UiTest => ({ title: 't', file: 'f', line: 1, tags: [], svc, features: [], outcome: 'failed', attempts: 2, durationMs: 1, attachments: [] });

test('correlation names a red dependency, says when the dependencies are green, and says when nothing was checked', () => {
  const red = services([{ id: 'edge.api.lambda', status: 'FAIL', detail: '3/38 routes did not answer', service: 'lambda' }]);
  assert.match(explain(failedTest(['lambda']), red) ?? '', /likely caused by a red dependency: edge\.api\.lambda/);

  const green = services([{ id: 'edge.api.lambda', status: 'PASS', detail: 'ok', service: 'lambda' }]);
  assert.match(explain(failedTest(['lambda']), green) ?? '', /lambda reachable.*NOT ruled out/, 'with only the credential-free tiers, green must not be read as healthy');
  const deepGreen = services([{ id: 'edge.api.lambda', status: 'PASS', detail: 'ok', service: 'lambda' }], ['edge', 'infra']);
  assert.match(explain(failedTest(['lambda']), deepGreen) ?? '', /lambda healthy.*UI or app problem/);

  assert.match(explain(failedTest(['chat-billing']), green) ?? '', /did not check: chat-billing/);
  assert.match(explain(failedTest(['lambda']), undefined) ?? '', /services half did not run/);
  assert.equal(explain({ ...failedTest(['lambda']), outcome: 'passed' }, red), undefined);
});

test('a critical failure elsewhere is still mentioned, and skipped checks do not count as green', () => {
  const s = services([
    { id: 'edge.frontend.home', status: 'FAIL', detail: 'GET / -> 502', service: 'frontend', critical: true },
    { id: 'edge.api.lambda', status: 'SKIP', detail: 'no credentials', service: 'lambda' },
  ]);
  const text = explain(failedTest(['lambda']), s) ?? '';
  assert.match(text, /critical service check is also red: edge\.frontend\.home/);
  assert.equal(criticalFailures(s).length, 1);
  assert.match(explain(failedTest(['lambda']), services([{ id: 'edge.api.lambda', status: 'SKIP', detail: 'x', service: 'lambda' }])) ?? '', /did not check: lambda/);
});

test('parseServices rejects a file that is not a services result', () => {
  assert.throws(() => parseServices({ nope: true }), /does not look like/);
});

test('cost: arithmetic is deterministic and expensive tiers cost more than cheap ones', () => {
  const note = { promptChars: 400, responseChars: 40 };
  // (100 + 600) tokens in, (10 + 40) out
  assert.equal(estimateUsd(note, 'cheap'), (700 * 1 + 50 * 5) / 1e6);
  assert.ok(estimateUsd(note, 'expensive') > estimateUsd(note, 'mid') && estimateUsd(note, 'mid') > estimateUsd(note, 'cheap'));
  const ran: UiTest[] = [{ ...failedTest([]), outcome: 'passed', tags: ['@costly'], cost: { ...note, tier: 'cheap' } }, { ...failedTest([]), outcome: 'passed', tags: ['@costly'] }];
  const e = estimateRun(ran);
  assert.equal(e.counted, 1);
  assert.equal(e.costly, 2, 'a costly test with no cost note is counted so the gap is visible');
});

test('cost ceiling before a run counts only costly tests and prices @expensive higher; the $2 cap is far above a small run', () => {
  const mid = ceilingBeforeRun([{ tags: ['@costly'] }]);
  const exp = ceilingBeforeRun([{ tags: ['@costly', '@expensive'] }]);
  assert.ok(exp > mid && mid > 0);
  assert.equal(ceilingBeforeRun([{ tags: ['@smoke'] }]), 0);
  assert.ok(ceilingBeforeRun(Array.from({ length: 45 }, () => ({ tags: ['@costly'] }))) < 2);
  assert.ok(ceilingBeforeRun(Array.from({ length: 4000 }, () => ({ tags: ['@costly', '@expensive'] }))) > 2, 'a runaway plan must exceed the cap');
});

const base = (over: Partial<ReportInput> = {}): ReportInput => ({ runId: 'e2e-20261215-abcd', startedAt: 's', finishedAt: 'f', flags: ['--smoke'], spendCapUsd: 2, notCovered: NOT_COVERED, ...over });

test('the report says what was NOT run, lists skipped reasons, and never reads as green when something failed', () => {
  const ui: UiTest[] = [{ ...failedTest(['lambda']), title: 'T <b>bold</b> & more', outcome: 'failed', error: 'x', attachments: [{ name: 'trace', path: 'artifacts/x/trace.zip' }] }, { ...failedTest([]), title: 'S', outcome: 'skipped', skipReason: 'model not offered' }];
  const input = base({ ui, services: services([{ id: 'edge.api.lambda', status: 'FAIL', detail: 'down', service: 'lambda' }]), deselected: [{ title: 'chat one', tags: ['@costly'] }] });
  const md = renderMarkdown(input);
  assert.match(md, /PROBLEM/);
  assert.match(md, /SKIPPED: S\. Reason: model not offered/);
  assert.match(md, /DESELECTED by flags: chat one/);
  assert.match(md, /SERVICES TIER NOT RUN: infra \(needs AWS credentials/);
  assert.match(md, /Real session expiry/);
  assert.match(md, /npx playwright show-trace "artifacts\/x\/trace\.zip"/);
  assert.match(md, /likely caused by a red dependency: edge\.api\.lambda/);
  const html = renderHtml(input);
  assert.ok(!html.includes('<b>bold</b>'), 'titles must be HTML-escaped');
  assert.match(html, /&lt;b&gt;bold&lt;\/b&gt; &amp; more/);
});

test('an all-green run still carries the NOT run section and says it proves only what was run', () => {
  const ui: UiTest[] = [{ ...failedTest([]), outcome: 'passed' }];
  const md = renderMarkdown(base({ ui, services: services([{ id: 'edge.frontend.home', status: 'PASS', detail: 'ok' }]) }));
  assert.match(md, /\*\*OK\*\*/);
  assert.match(md, /proves only what the lists below say was run/);
  assert.match(md, /## NOT run/);
});

test('deploy drift gets its own section with the full commit list, and a behind service reads as a PROBLEM', () => {
  const long = 'BEHIND: 2 commit(s) on dev change chat-billing since 2026-12-01 10:00 UTC: abc1234 fix one; def5678 fix two. ' + 'x'.repeat(200) + 'END-OF-DETAIL';
  const md = renderMarkdown(base({ services: services([{ id: 'drift.backend.chat-billing', status: 'FAIL', detail: long, service: 'chat-billing' }, { id: 'drift.frontend', status: 'PASS', detail: 'exact' }], ['edge', 'drift']) }));
  assert.match(md, /## Deploy drift/);
  assert.match(md, /1 of 2 drift check\(s\)/);
  assert.match(md, /END-OF-DETAIL/, 'drift detail must not be truncated like the table cells');
  assert.match(md, /PROBLEM/);
  assert.ok(!/SERVICES TIER NOT RUN: drift/.test(md), 'a tier that ran is not listed as not run');
  assert.match(renderMarkdown(base({ services: services([], ['edge']) })), /SERVICES TIER NOT RUN: drift \(needs AWS credentials/);
});

test('an aborted run is reported as aborted, with the reason', () => {
  assert.match(renderMarkdown(base({ abortedReason: 'spend cap exceeded' })), /ABORTED: spend cap exceeded/);
});

test('measured spend is shown as a difference and labelled as the app meter; estimates are labelled as estimates', () => {
  const md = renderMarkdown(base({ spendBefore: { daily: 1, monthly: 10 }, spendAfter: { daily: 1.25, monthly: 10.25 } }));
  assert.match(md, /app's own meter.*today \$0\.25, month-to-date \$0\.25/);
  assert.match(md, /ESTIMATE from character counts/);
});
