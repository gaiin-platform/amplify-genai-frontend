import assert from 'node:assert/strict';
import { test } from 'node:test';
import { childEnv } from './childEnv.ts';

const base = { PATH: '/bin', E2E_ENV: 'dev', E2E_USERNAME: 'tester@example.invalid', E2E_PASSWORD: 'fake-pw', AWS_ACCESS_KEY_ID: 'AKIAFAKE', AWS_SECRET_ACCESS_KEY: 'fake', AWS_SESSION_TOKEN: 'fake', AWS_REGION: 'us-east-1' };

test('ui children keep the password but never get AWS keys', () => {
  const e = childEnv('ui', base);
  assert.equal(e.E2E_PASSWORD, 'fake-pw');
  assert.deepEqual(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'].filter((k) => k in e), []);
  assert.equal(e.AWS_REGION, 'us-east-1');
  assert.equal(e.PATH, '/bin');
});

test('services children keep the AWS keys but never get the test account password', () => {
  const e = childEnv('services', base);
  assert.ok(!('E2E_PASSWORD' in e));
  assert.equal(e.AWS_SECRET_ACCESS_KEY, 'fake');
  assert.equal(e.E2E_USERNAME, 'tester@example.invalid');
});

test('a launched browser gets neither, and the input is not modified', () => {
  const copy = { ...base };
  const e = childEnv('browser', base);
  assert.ok(!('E2E_PASSWORD' in e) && !('AWS_SECRET_ACCESS_KEY' in e) && !('AWS_SESSION_TOKEN' in e));
  assert.equal(e.E2E_ENV, 'dev');
  assert.deepEqual(base, copy);
});
