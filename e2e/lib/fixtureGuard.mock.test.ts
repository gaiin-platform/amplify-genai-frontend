/**
 * The production guard in fixtures/test.ts, exercised end to end through a real `playwright test` run: throwaway specs that
 * import the guarded `test`, a throwaway config with `.invalid` hosts, and no network. The body of every throwaway test
 * throws "BODY RAN", so a test that got past the guard is told apart from one that was refused ("Refusing ...").
 * This is the only automated protection of the fixture itself: if the guard is removed, these fail.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const E2E = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const root = mkdtempSync(join(tmpdir(), 'e2e-guard-'));
const specs = join(root, 'specs');
mkdirSync(specs);
const session = join(root, 'session');
mkdirSync(session, { mode: 0o700 });
writeFileSync(
  join(session, 'config.json'),
  JSON.stringify({
    defaultEnvironment: 'dev',
    environments: {
      dev: { url: 'https://dev.example.invalid', kind: 'dev' },
      live: { url: 'https://live.example.invalid', kind: 'prod', expectedUser: 'tester@example.invalid' },
    },
  }),
);
writeFileSync(
  join(specs, 'guard.spec.ts'),
  `import { test } from '${E2E}/fixtures/test.ts';
test('untagged', async () => { throw new Error('BODY RAN'); });
test('write', { tag: ['@side-effect'] }, async () => { throw new Error('BODY RAN'); });
test('costly', { tag: ['@readonly', '@costly'] }, async () => { throw new Error('BODY RAN'); });
test('expensive', { tag: ['@expensive'] }, async () => { throw new Error('BODY RAN'); });
test('readonly', { tag: ['@readonly'] }, async () => { throw new Error('BODY RAN'); });
`,
);
const config = (baseURL: string, testDir = specs) => {
  const file = join(root, `pw-${Buffer.from(baseURL + testDir).toString('hex').slice(-16)}.config.mjs`);
  writeFileSync(file, `export default { testDir: ${JSON.stringify(testDir)}, outputDir: ${JSON.stringify(join(root, 'out'))}, workers: 1, retries: 0, timeout: 20000, reporter: [['json']], use: { baseURL: ${JSON.stringify(baseURL)} } };`);
  return file;
};

type Outcome = 'ran' | 'refused' | 'published' | 'other';
function run(baseURL: string, env: Record<string, string>, testDir = specs): Record<string, Outcome> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('E2E_')));
  const r = spawnSync('npx', ['playwright', 'test', '-c', config(baseURL, testDir)], { cwd: E2E, encoding: 'utf8', env: { ...clean, E2E_SESSION_DIR: session, ...env }, maxBuffer: 32 * 1024 * 1024 });
  const json = JSON.parse(r.stdout);
  const out: Record<string, Outcome> = {};
  const walk = (suite: any) => {
    for (const spec of suite.specs ?? []) {
      const msg: string = spec.tests[0].results[0]?.error?.message ?? '';
      out[spec.title] = msg.includes('BODY RAN') ? 'ran' : msg.includes('POLICY PUBLISHED') ? 'published' : /Refusing/.test(msg) ? 'refused' : 'other';
    }
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of json.suites) walk(s);
  return out;
}

const PROD = 'https://live.example.invalid';
const DEV = 'https://dev.example.invalid';

test('production: only @readonly runs; untagged, @side-effect, @costly and @expensive are refused', () => {
  assert.deepEqual(run(PROD, { E2E_ENV: 'live' }), { untagged: 'refused', write: 'refused', costly: 'refused', expensive: 'refused', readonly: 'ran' });
});

test('production: wrong override values do nothing; the exact environment name unlocks writes', () => {
  for (const v of ['1', 'true', 'dev', 'live ', 'LIVE', 'prod']) {
    assert.equal(run(PROD, { E2E_ENV: 'live', E2E_ALLOW_PROD_WRITES: v }).write, 'refused', `override "${v}"`);
  }
  assert.deepEqual(Object.values(run(PROD, { E2E_ENV: 'live', E2E_ALLOW_PROD_WRITES: 'live' })), ['ran', 'ran', 'ran', 'ran', 'ran']);
});

test('a config whose baseURL is production gets the production policy even when E2E_ENV is unset (default environment is dev)', () => {
  const out = run(PROD, {});
  assert.equal(out.write, 'refused');
  assert.equal(out.untagged, 'refused');
  assert.equal(out.readonly, 'ran');
});

test('a baseURL that belongs to no configured environment is refused outright', () => {
  const out = run('https://unknown.example.invalid', { E2E_ENV: 'dev' });
  assert.ok(Object.values(out).every((o) => o === 'refused'), JSON.stringify(out));
});

test('a non-production environment runs everything', () => {
  assert.ok(Object.values(run(DEV, { E2E_ENV: 'dev' })).every((o) => o === 'ran'));
});

const retarget = join(root, 'retarget');
mkdirSync(retarget);
writeFileSync(
  join(retarget, 'retarget.spec.ts'),
  `import { test } from '${E2E}/fixtures/test.ts';
test.use({ baseURL: 'https://live.example.invalid' });
test('write after test.use baseURL = production', { tag: ['@side-effect'] }, async () => { throw new Error('BODY RAN'); });
`,
);

test('a spec that changes the site with test.use({ baseURL }) is judged by that site, not by the project\'s', () => {
  // The project points at dev; the spec points the test at production.
  assert.deepEqual(run(DEV, { E2E_ENV: 'dev' }, retarget), { 'write after test.use baseURL = production': 'refused' });
});

const published = join(root, 'published');
mkdirSync(published);
writeFileSync(
  join(published, 'published.spec.ts'),
  `import { test } from '${E2E}/fixtures/test.ts';
import { readOnlyEnvironment } from '${E2E}/lib/api/requestOp.ts';
test('callOp sees the production decision', { tag: ['@readonly'] }, async () => { throw new Error(readOnlyEnvironment() ? 'POLICY PUBLISHED' : 'BODY RAN: callOp thinks this is writable'); });
`,
);

test('the fixture guard hands its decision to callOp, so a --config that opens production is read-only for backend calls too', () => {
  // E2E_ENV is a writable environment, the config points at production: callOp must still refuse writes.
  assert.deepEqual(run(PROD, { E2E_ENV: 'dev' }, published), { 'callOp sees the production decision': 'published' });
  assert.deepEqual(run(DEV, { E2E_ENV: 'dev' }, published), { 'callOp sees the production decision': 'ran' });
});
