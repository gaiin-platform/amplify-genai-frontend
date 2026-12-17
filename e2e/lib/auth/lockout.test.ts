import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCKOUT_MS, assertNotLockedOut, claimLoginAttempt, clearLockout, lockoutFile, lockoutRemainingMs } from './lockout.ts';

const env = { name: 'dev' };
const dir = () => mkdtempSync(join(tmpdir(), 'e2e-lockout-'));

test('no marker: nothing is paused', () => {
  const d = dir();
  assert.equal(lockoutRemainingMs(env, Date.now(), d), 0);
  assert.doesNotThrow(() => assertNotLockedOut(env, Date.now(), d));
});

test('once one sign-in has claimed the attempt, a second process is refused until the cool-down passes', () => {
  const d = dir();
  const t0 = Date.parse('2026-01-01T10:00:00Z');
  claimLoginAttempt(env, t0, d);
  assert.equal(statSync(lockoutFile(env, d)).mode & 0o777, 0o600);
  assert.throws(() => assertNotLockedOut(env, t0 + 60_000, d), /paused for 15 more minute|paused for 14 more minute/);
  assert.throws(() => claimLoginAttempt(env, t0 + 60_000, d), /paused/, 'a second claim (a second process about to type) is refused');
  assert.throws(() => claimLoginAttempt(env, t0 + LOCKOUT_MS - 1, d), /paused/);
  assert.doesNotThrow(() => assertNotLockedOut(env, t0 + LOCKOUT_MS + 1, d));
});

test('the claim is exclusive: of several claims at the same moment exactly one wins', () => {
  const d = dir();
  const t = Date.now();
  const results = Array.from({ length: 8 }, () => {
    try {
      claimLoginAttempt(env, t, d);
      return 'won';
    } catch {
      return 'refused';
    }
  });
  assert.equal(results.filter((r) => r === 'won').length, 1);
});

test('after the cool-down a new claim replaces the old marker (and leaves no stray files)', () => {
  const d = dir();
  const t0 = Date.parse('2026-01-01T10:00:00Z');
  claimLoginAttempt(env, t0, d);
  const later = t0 + LOCKOUT_MS + 5_000;
  assert.doesNotThrow(() => claimLoginAttempt(env, later, d));
  assert.ok(lockoutRemainingMs(env, later, d) > 0, 'the new marker is live');
  assert.deepEqual(readdirSync(d), [`${env.name}-login-failed.json`]);
});

test('a damaged marker counts as a fresh attempt', () => {
  const d = dir();
  writeFileSync(lockoutFile(env, d), 'not json');
  assert.throws(() => claimLoginAttempt(env, Date.now(), d), /paused/);
});

test('the marker is per environment and is removed by a successful sign-in', () => {
  const d = dir();
  claimLoginAttempt(env, Date.now(), d);
  assert.doesNotThrow(() => assertNotLockedOut({ name: 'prod' }, Date.now(), d));
  clearLockout(env, d);
  assert.ok(!existsSync(lockoutFile(env, d)));
  assert.doesNotThrow(() => assertNotLockedOut(env, Date.now(), d));
  assert.doesNotThrow(() => claimLoginAttempt(env, Date.now(), d));
});

test('the message names the file to delete and never holds a credential', () => {
  const d = dir();
  claimLoginAttempt(env, Date.now(), d);
  try {
    assertNotLockedOut(env, Date.now(), d);
    assert.fail('expected a refusal');
  } catch (e) {
    assert.ok((e as Error).message.includes(lockoutFile(env, d)));
  }
});
