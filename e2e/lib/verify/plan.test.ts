import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanupJanitorArgs, describeFlags, hasAwsCredentials, parseFlags, preflightJanitorArgs, runsToDelete, secretsToHunt, selectionArgs } from './plan.ts';

test('defaults run both halves with a $2 cap; --ui / --services pick one', () => {
  assert.deepEqual(parseFlags([]), { ui: true, services: true, smoke: false, skipCostly: false, noGate: false, capUsd: 2 });
  assert.deepEqual([parseFlags(['--ui']).ui, parseFlags(['--ui']).services], [true, false]);
  assert.deepEqual([parseFlags(['--services']).ui, parseFlags(['--services']).services], [false, true]);
});

test('contradictory or unknown flags are refused, with a message', () => {
  assert.throws(() => parseFlags(['--ui', '--services']), /cannot be combined/);
  assert.throws(() => parseFlags(['--smoke', '--grep', 'x']), /cannot be combined/);
  assert.throws(() => parseFlags(['--services', '--smoke']), /do nothing with --services/);
  assert.throws(() => parseFlags(['--bogus']), /Unknown flag "--bogus"/);
  assert.throws(() => parseFlags(['--grep']), /needs a value/);
  assert.throws(() => parseFlags(['--cap', '-1']), /positive number/);
  assert.throws(() => parseFlags(['--cap', 'abc']), /positive number/);
});

test('selection maps to Playwright arguments', () => {
  assert.deepEqual(selectionArgs(parseFlags([])), []);
  assert.deepEqual(selectionArgs(parseFlags(['--smoke'])), ['--grep', '@smoke']);
  assert.deepEqual(selectionArgs(parseFlags(['--skip-costly'])), ['--grep-invert', '@costly']);
  assert.deepEqual(selectionArgs(parseFlags(['--grep', '@models', '--skip-costly'])), ['--grep', '@models', '--grep-invert', '@costly']);
  // Read-only environment (production without the override): @readonly by default, and every write tag excluded,
  // whatever the user's own --grep / --skip-costly say.
  assert.deepEqual(selectionArgs(parseFlags([]), true), ['--grep', '@readonly', '--grep-invert', '@side-effect|@costly|@expensive']);
  assert.deepEqual(selectionArgs(parseFlags(['--smoke']), true), ['--grep', '@smoke', '--grep-invert', '@side-effect|@costly|@expensive']);
  assert.deepEqual(selectionArgs(parseFlags(['--grep', '@chat', '--skip-costly']), true), ['--grep', '@chat', '--grep-invert', '@side-effect|@costly|@expensive']);
});

test('the report header shows what was asked for', () => {
  assert.deepEqual(describeFlags(parseFlags(['--ui', '--smoke', '--cap', '5'])), ['--ui', '--smoke', '--cap', '5']);
  assert.deepEqual(describeFlags(parseFlags([])), []);
});

test('AWS credentials count as present only when all three values are set', () => {
  assert.equal(hasAwsCredentials({ AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'b', AWS_SESSION_TOKEN: 'c' }), true);
  assert.equal(hasAwsCredentials({ AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'b' }), false);
  assert.equal(hasAwsCredentials({}), false);
});

test('secrets to hunt: auth cookie values, password and AWS secrets; never plain settings like a callback URL or "new"', () => {
  const s = secretsToHunt(
    { cookies: [{ name: '__Secure-next-auth.session-token.0', value: 'S'.repeat(40) }, { name: '__Host-next-auth.csrf-token', value: 'C'.repeat(20) }, { name: '__Secure-next-auth.callback-url', value: 'https%3A%2F%2Fexample.invalid%2F' }, { name: 'X-Amplify-UI', value: 'new' }, { name: 'short-token', value: 'tiny' }] },
    'pw-pw-pw-pw',
    { AWS_SECRET_ACCESS_KEY: 'K'.repeat(30), AWS_SESSION_TOKEN: 'T'.repeat(30), AWS_ACCESS_KEY_ID: 'AKIA' + 'XXXXXXXXXXXXXXXX' },
  );
  assert.deepEqual(s.sort(), ['C'.repeat(20), 'K'.repeat(30), 'S'.repeat(40), 'T'.repeat(30), 'pw-pw-pw-pw'].sort());
});

test('retention keeps the newest N run folders, never the current one, and never touches other folders', () => {
  const dirs = [
    ...Array.from({ length: 12 }, (_, i) => ({ name: `e2e-20261201-${i.toString(16).padStart(4, '0')}`, mtimeMs: 1000 + i })),
    { name: 'services-20261201-120000', mtimeMs: 1 },
    { name: 'not-a-run', mtimeMs: 0 },
  ];
  const del = runsToDelete(dirs, 10, 'e2e-20261201-0000');
  assert.ok(!del.includes('e2e-20261201-0000'), 'the current run is never deleted even if old');
  assert.ok(!del.includes('not-a-run'));
  assert.ok(del.includes('services-20261201-120000'));
  // 13 run folders, keep the 10 newest (0002..000b) plus the current one (0000, old but in use): 0001 and the services run go.
  assert.deepEqual([...del].sort(), ['e2e-20261201-0001', 'services-20261201-120000']);
});

test('on a read-only environment verify only CHECKS for leftovers and deletes nothing; elsewhere it deletes only its own run', () => {
  assert.deepEqual(preflightJanitorArgs(true), ['--check']);
  assert.deepEqual(preflightJanitorArgs(false), ['--apply']);
  assert.equal(cleanupJanitorArgs(true, 'e2e-20261216-abcd'), undefined);
  assert.deepEqual(cleanupJanitorArgs(false, 'e2e-20261216-abcd'), ['--apply', '--run', 'e2e-20261216-abcd']);
  for (const readOnly of [true]) assert.ok(!(preflightJanitorArgs(readOnly).includes('--apply')));
});
