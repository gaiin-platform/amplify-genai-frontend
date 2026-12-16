import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyAccountAfter } from './cleanup.ts';

const RUN = 'e2e-20260101-aaaa';
const OTHER = 'e2e-20260101-bbbb';
const listing = (id: string) => `[janitor] scanned 3 skill(s): 1 test leftover(s)\n[janitor]   leftover skill: "${id}-skill"\n[janitor] re-run with --apply to delete the leftovers listed above\n`;

test('a clean check is clean', () => {
  assert.equal(classifyAccountAfter({ status: 0, stdout: '[janitor] no leftovers\n', stderr: '' }, RUN, false), 'clean');
});

test("this run's leftovers count against it; another run's are reported but do not", () => {
  assert.equal(classifyAccountAfter({ status: 1, stdout: listing(RUN), stderr: '' }, RUN, false), 'ours');
  assert.equal(classifyAccountAfter({ status: 1, stdout: listing(OTHER), stderr: '' }, RUN, false), 'others');
  assert.equal(classifyAccountAfter({ status: 1, stdout: listing(OTHER) + listing(RUN), stderr: '' }, RUN, false), 'ours');
});

test('a read-only run cleans nothing, so any leftover counts', () => {
  assert.equal(classifyAccountAfter({ status: 1, stdout: listing(OTHER), stderr: '' }, RUN, true), 'ours');
});

test('a check that failed or printed nothing readable is never taken as "someone else\'s"', () => {
  assert.equal(classifyAccountAfter({ status: 1, stdout: '', stderr: '[janitor] FAILED: boom' }, RUN, false), 'ours');
  assert.equal(classifyAccountAfter({ status: 1, stdout: listing(OTHER), stderr: '[janitor] FAILED: partway' }, RUN, false), 'ours');
  assert.equal(classifyAccountAfter({ status: null, stdout: '', stderr: '' }, RUN, false), 'ours');
  assert.equal(classifyAccountAfter({ status: 2, stdout: 'whatever', stderr: '' }, RUN, false), 'ours');
  assert.equal(classifyAccountAfter({ status: 0, stdout: 'no output about leftovers', stderr: '' }, RUN, false), 'ours');
});
