import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ledgerPath, readLedger, recordCreated } from './ledger.ts';
import { currentRunId, hasRunPrefix, newRunId, prefixFor, PREFIX_RE, RUN_ID_RE } from './runId.ts';

test('run ids look like e2e-yyyymmdd-xxxx and the prefix adds a trailing dash', () => {
  const id = newRunId(new Date('2026-12-14T10:00:00Z'), 'ab12');
  assert.equal(id, 'e2e-20261214-ab12');
  assert.ok(RUN_ID_RE.test(id));
  assert.equal(prefixFor(id), 'e2e-20261214-ab12-');
});

test('currentRunId is stable within a process tree and honours an inherited id', () => {
  const env: NodeJS.ProcessEnv = {};
  const first = currentRunId(env);
  assert.equal(currentRunId(env), first);
  assert.equal(currentRunId({ E2E_RUN_ID: 'e2e-20260101-0f0f' }), 'e2e-20260101-0f0f');
  assert.notEqual(currentRunId({ E2E_RUN_ID: 'rm -rf /' }), 'rm -rf /', 'a malformed inherited id is ignored');
});

test('the janitor pattern matches only exact run-prefixed text', () => {
  assert.ok(hasRunPrefix('e2e-20261214-ab12- Reply with pong'));
  for (const bad of ['e2e-explore-0000 hello', 'e2e-20261214-ab12 no trailing dash', 'my e2e-20261214-ab12- note', 'E2E-20261214-AB12-', '', 'e2e-', 'e2e-2026121-ab12-x', 'e2e-20261214-ab1-x']) {
    assert.ok(!PREFIX_RE.test(bad), `should not match: ${JSON.stringify(bad)}`);
  }
});

test('ledger: records before the action, private permissions, and refuses unprefixed text', () => {
  const base = mkdtempSync(join(tmpdir(), 'ledger-'));
  const runId = 'e2e-20261214-ab12';
  recordCreated({ runId, kind: 'conversation', matchText: 'e2e-20261214-ab12- smoke' }, base);
  recordCreated({ runId, kind: 'folder', matchText: 'e2e-20261214-ab12-folder', note: 'x' }, base);
  const file = ledgerPath(runId, base);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(base, 'runs', runId)).mode & 0o777, 0o700);
  const entries = readLedger(file);
  assert.deepEqual(entries.map((e) => e.kind), ['conversation', 'folder']);
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 2);
  assert.throws(() => recordCreated({ runId, kind: 'conversation', matchText: 'not prefixed' }, base), /run prefix/);
  assert.equal(readLedger(join(base, 'missing.jsonl')).length, 0);
});
