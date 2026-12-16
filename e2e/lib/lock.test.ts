import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCK_MAX_AGE_MS, acquireRunLock, assertNoOtherRun, liveLock, lockFile, releaseRunLock } from './lock.ts';

const env = { name: 'dev' };
const dir = () => mkdtempSync(join(tmpdir(), 'e2e-lock-'));
const alive = () => true;
const dead = () => false;
const A = 'e2e-20260101-aaaa';
const B = 'e2e-20260101-bbbb';

test('a second run refuses while the first is alive, and is allowed once it is gone', () => {
  const d = dir();
  acquireRunLock(env, A, Date.now(), d, alive);
  assert.equal(statSync(lockFile(env, d)).mode & 0o777, 0o600);
  assert.throws(() => acquireRunLock(env, B, Date.now(), d, alive), /Another run \(e2e-20260101-aaaa/);
  assert.doesNotThrow(() => acquireRunLock(env, B, Date.now(), d, dead), 'a dead holder is replaced');
  assert.equal(liveLock(env, Date.now(), d, alive)?.runId, B);
});

test('a lock older than 12 hours, or an unreadable one, is ignored', () => {
  const d = dir();
  const t0 = Date.now();
  acquireRunLock(env, A, t0, d, alive);
  assert.equal(liveLock(env, t0 + LOCK_MAX_AGE_MS - 1, d, alive)?.runId, A);
  assert.equal(liveLock(env, t0 + LOCK_MAX_AGE_MS + 1, d, alive), undefined);
  writeFileSync(lockFile(env, d), 'not json');
  assert.equal(liveLock(env, t0, d, alive), undefined);
  assert.doesNotThrow(() => acquireRunLock(env, B, t0, d, alive));
});

test('locks are per environment, and only the holder can release', () => {
  const d = dir();
  acquireRunLock(env, A, Date.now(), d, alive);
  assert.doesNotThrow(() => acquireRunLock({ name: 'staging' }, B, Date.now(), d, alive));
  releaseRunLock(env, B, d);
  assert.ok(existsSync(lockFile(env, d)), 'someone else cannot release it');
  releaseRunLock(env, A, d);
  assert.ok(!existsSync(lockFile(env, d)));
});

test('a janitor that deletes refuses while another run is live, unless it belongs to that run or is scoped to some other run', () => {
  const d = dir();
  acquireRunLock(env, A, Date.now(), d, alive);
  assert.throws(() => assertNoOtherRun(env, undefined, undefined, Date.now(), d, alive), /Another run/);
  assert.throws(() => assertNoOtherRun(env, A, undefined, Date.now(), d, alive), /Another run/);
  assert.doesNotThrow(() => assertNoOtherRun(env, undefined, A, Date.now(), d, alive), 'started by the run itself');
  assert.doesNotThrow(() => assertNoOtherRun(env, B, undefined, Date.now(), d, alive), 'scoped to a different run');
  assert.doesNotThrow(() => assertNoOtherRun(env, undefined, undefined, Date.now(), d, dead), 'holder is dead');
});
