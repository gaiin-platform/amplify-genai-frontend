/**
 * The safety rules that live in the SCRIPTS and in the Playwright config, exercised by running them: the janitor's production and
 * lock checks, the read-only test filter, the secrets a browser run does not get, `verify`'s wiring, and the cross-process
 * "type the password once" rule against a loopback fake app and fake identity provider. Throwaway config, `.invalid` hosts, fake
 * credentials, no real network. If one of these guards is removed from a script, a test here fails.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const E2E = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const NODE = [process.execPath, '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'];
const WRITE_TAGS = ['@side-effect', '@costly', '@expensive'];

const session = (config: unknown): string => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-scripts-'));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  return dir;
};
const hostsConfig = {
  defaultEnvironment: 'dev',
  environments: {
    dev: { url: 'https://dev.example.invalid', kind: 'dev' },
    live: { url: 'https://live.example.invalid', kind: 'prod', expectedUser: 'tester@example.invalid' },
  },
};

/** Run a command to the end with a clean environment (no E2E_* or AWS_* from the developer's shell). */
function run(cmd: string[], env: Record<string, string>, cwd = E2E): Promise<{ code: number; out: string }> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(E2E_|AWS_)/.test(k)));
  return new Promise((resolve) => {
    const c = spawn(cmd[0], cmd.slice(1), { cwd, env: { ...clean, ...env } });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => resolve({ code: code ?? -1, out }));
  });
}

// ------------------------------------------------------------------------------------------------ janitor

test('janitor --apply is refused on production, whatever the override is set to, unless it is the exact environment name', async () => {
  const dir = session(hostsConfig);
  for (const override of ['', '1', 'true', 'dev', 'live ', 'LIVE']) {
    const r = await run([...NODE, 'scripts/janitor.mjs', '--apply'], { E2E_SESSION_DIR: dir, E2E_ENV: 'live', E2E_ALLOW_PROD_WRITES: override });
    assert.equal(r.code, 2, `override "${override}": ${r.out.slice(-200)}`);
    assert.match(r.out, /Production is read-only/);
  }
  // A dry run is allowed on production; with the exact name the gate opens and the run goes on to sign in (no credentials here, so it stops there).
  const exact = await run([...NODE, 'scripts/janitor.mjs', '--apply'], { E2E_SESSION_DIR: dir, E2E_ENV: 'live', E2E_ALLOW_PROD_WRITES: 'live', E2E_CRED_SOURCE: 'env' });
  assert.doesNotMatch(exact.out, /Production is read-only/);
  assert.match(exact.out, /E2E_USERNAME/);
});

test('janitor --apply refuses while a live run holds the lock, unless it is scoped to another run or belongs to that run', async () => {
  const dir = session(hostsConfig);
  const holder = 'e2e-20260101-beef';
  writeFileSync(join(dir, 'dev-run.lock'), JSON.stringify({ pid: process.pid, runId: holder, at: new Date().toISOString() }));
  const base = { E2E_SESSION_DIR: dir, E2E_ENV: 'dev', E2E_CRED_SOURCE: 'env' };
  const refused = await run([...NODE, 'scripts/janitor.mjs', '--apply'], base);
  assert.equal(refused.code, 2);
  assert.match(refused.out, /Another run \(e2e-20260101-beef/);
  const sameRun = await run([...NODE, 'scripts/janitor.mjs', '--apply', '--run', holder], base);
  assert.equal(sameRun.code, 2, 'a janitor scoped to the live run itself would delete its data');
  const other = await run([...NODE, 'scripts/janitor.mjs', '--apply', '--run', 'e2e-20260101-aaaa'], base);
  assert.doesNotMatch(other.out, /Another run/, 'deleting another run\'s leftovers cannot touch the live run');
  const own = await run([...NODE, 'scripts/janitor.mjs', '--apply'], { ...base, E2E_RUN_ID: holder });
  assert.doesNotMatch(own.out, /Another run/, 'a janitor started by the live run itself may go on');
  const dry = await run([...NODE, 'scripts/janitor.mjs'], base);
  assert.doesNotMatch(dry.out, /Another run/, 'a dry run deletes nothing and needs no lock');
});

// ------------------------------------------------------------------------------------------------ playwright config

type Listed = { tags: string[]; title: string };
async function listTests(env: Record<string, string>, extra: string[] = []): Promise<Listed[]> {
  const r = await run(['npx', 'playwright', 'test', '--list', '--reporter=json', ...extra], env);
  let json: any;
  try {
    json = JSON.parse(r.out.slice(r.out.indexOf('{')));
  } catch {
    return [];
  }
  const out: Listed[] = [];
  const walk = (s: any) => {
    for (const spec of s.specs ?? []) out.push({ title: spec.title, tags: (spec.tags ?? []).map((t: string) => (t.startsWith('@') ? t : `@${t}`)) }); // the JSON reporter drops the @
    for (const c of s.suites ?? []) walk(c);
  };
  (json.suites ?? []).forEach(walk);
  return out;
}

test('on a production environment only @readonly tests are listed, and a command-line --grep cannot widen that', async () => {
  const dir = session(hostsConfig);
  const prodEnv = { E2E_SESSION_DIR: dir, E2E_ENV: 'live', E2E_PIPELINE: '1', E2E_RUN_ID: 'e2e-20260101-c0de' };
  const prod = await listTests(prodEnv);
  assert.ok(prod.length > 20, `listed ${prod.length}`);
  for (const t of prod) {
    assert.ok(t.tags.includes('@readonly'), `${t.title} is listed on production without @readonly`);
    assert.deepEqual(t.tags.filter((x) => WRITE_TAGS.includes(x)), [], `${t.title} carries a write tag`);
  }
  const dev = await listTests({ ...prodEnv, E2E_ENV: 'dev' });
  assert.ok(dev.length > prod.length, 'a non-production environment lists more');
  for (const widen of [['--grep', '@side-effect'], ['--grep', '@costly'], ['--grep-invert', '@readonly'], ['--grep', '@side-effect|@readonly']]) {
    const got = await listTests(prodEnv, widen);
    assert.deepEqual(got.filter((t) => !t.tags.includes('@readonly') || t.tags.some((x) => WRITE_TAGS.includes(x))), [], `--grep options ${widen.join(' ')} widened the selection`);
  }
  // The override with the exact name lifts the filter; a wrong value does not.
  assert.equal((await listTests({ ...prodEnv, E2E_ALLOW_PROD_WRITES: '1' })).length, prod.length);
  assert.equal((await listTests({ ...prodEnv, E2E_ALLOW_PROD_WRITES: 'live' })).length, dev.length);
});

test('the Playwright config drops AWS keys before any worker or browser starts, and a launched browser gets neither them nor the password', async () => {
  const dir = session(hostsConfig);
  const probe = `
    const m = await import(${JSON.stringify(`file://${E2E}/playwright.config.ts`)});
    const names = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'E2E_PASSWORD'];
    console.log('RESULT ' + JSON.stringify({
      stillInRunner: names.filter((k) => k in process.env),
      inBrowserEnv: names.filter((k) => k in (m.default.use.launchOptions?.env ?? { __missing: 1 })),
      browserEnvDefined: !!m.default.use.launchOptions?.env,
    }));`;
  const r = await run([...NODE, '--input-type=module', '-e', probe], {
    E2E_SESSION_DIR: dir, E2E_ENV: 'dev', AWS_ACCESS_KEY_ID: 'AKIAFAKE', AWS_SECRET_ACCESS_KEY: 'fake', AWS_SESSION_TOKEN: 'fake', E2E_PASSWORD: 'fake-pw',
  });
  const got = JSON.parse(r.out.split('RESULT ')[1]);
  assert.deepEqual(got.stillInRunner, ['E2E_PASSWORD'], 'AWS keys are gone from the runner; the password stays only until the global setup has signed in');
  assert.deepEqual(got.inBrowserEnv, []);
  assert.equal(got.browserEnvDefined, true);
});

// ------------------------------------------------------------------------------------------------ verify wiring

test('verify.mjs starts its children with the secrets they need, and keeps the read-only janitor rules (wiring pinned)', () => {
  const src = readFileSync(join(E2E, 'scripts/verify.mjs'), 'utf8');
  assert.doesNotMatch(src, /\.\.\.process\.env/, 'a child of verify must get childEnv(...), never the whole environment');
  assert.match(src, /spawn\('npx', \['playwright', 'test', \.\.\.sel\], \{[^}]*env: \{ \.\.\.childEnv\('ui'\)/, 'the UI half is started with childEnv("ui")');
  assert.match(src, /env: \{ \.\.\.childEnv\(opts\.kind \?\? 'ui'\), \.\.\.opts\.env \}/, 'run() builds every other child from childEnv');
  assert.match(src, /janitor\(\.\.\.preflightJanitorArgs\(readOnly\)\)/, 'the preflight janitor arguments come from preflightJanitorArgs(readOnly)');
  assert.match(src, /cleanupJanitorArgs\(readOnly, runId\)/, 'the cleanup arguments come from cleanupJanitorArgs(readOnly, runId)');
  assert.doesNotMatch(src, /janitor\('--apply'/, 'no hard-coded --apply');
  for (const f of ['save-session.mjs', 'coverage.mjs', 'login-resource.mjs', 'janitor.mjs']) {
    assert.doesNotMatch(readFileSync(join(E2E, 'scripts', f), 'utf8'), /\.\.\.process\.env/, `${f} must not pass the whole environment to a child`);
  }
  assert.match(readFileSync(join(E2E, 'scripts/save-session.mjs'), 'utf8'), /chromium\.launch\(\{[^}]*env: childEnv\('browser'\)/);
});

test('verify.mjs keeps its run lock, its identity check, its private files and its final leak check (wiring pinned)', () => {
  const src = readFileSync(join(E2E, 'scripts/verify.mjs'), 'utf8');
  // a writing run takes the per-environment lock; a read-only run (production) does not need one
  assert.match(src, /if \(flags\.ui && !readOnly\) \{\s*try \{ acquireRunLock\(env, runId\); \} catch \(e\) \{ console\.error\(`REFUSED: \$\{e\.message\}`\); process\.exit\(2\); \}/, 'verify takes the run lock before a writing UI half');
  assert.match(src, /try \{ assertIdentityGuard\(env\); \} catch \(e\) \{ console\.error\(`REFUSED: \$\{e\.message\}`\); process\.exit\(2\); \}/, 'verify refuses a production environment without expectedUser, before anything runs');
  // the finished report folder is leak-checked once more, and a leak deletes the report and fails the run
  assert.match(src, /const finalLeak = call\('leak-check', runDir\);\s*if \(finalLeak\.status !== 0\) \{[^}]*rmSync\(join\(runDir, f\), \{ force: true \}\)[^}]*exit = Math\.max\(exit, 1\);/s, 'a leak in the finished report folder deletes the report and fails the run');
  // everything a run writes is private
  assert.match(src, /^usePrivateUmask\(\);/m);
  assert.match(src, /hardenTree\(join\(SESSION_DIR, 'runs'\)\)/);
});

test('signIn cannot type the password without the cool-down callback: the option is required and called without `?.` (wiring pinned)', () => {
  const src = readFileSync(join(E2E, 'lib/auth/login.ts'), 'utf8');
  assert.match(src, /^\s*onPasswordSubmitted: \(\) => void;/m, 'the option must not be optional');
  assert.doesNotMatch(src, /onPasswordSubmitted\?/, 'the callback must never be skipped with an optional call or an optional type');
  assert.match(src, /opts\.onPasswordSubmitted\(\);\s*await adapter\.submitPassword\(page, creds\.password\);/, 'the callback runs immediately before the password is typed');
});

test('the Playwright config makes everything a run writes private (umask 077), and the run folders it creates are 0700', async () => {
  const dir = session(hostsConfig);
  const probe = `
    const m = await import(${JSON.stringify(`file://${E2E}/playwright.config.ts`)});
    console.log('RESULT ' + JSON.stringify({ umask: process.umask().toString(8) }));`;
  const r = await run([...NODE, '--input-type=module', '-e', probe], { E2E_SESSION_DIR: dir, E2E_ENV: 'dev', E2E_PIPELINE: '1', E2E_RUN_ID: 'e2e-20260101-aaaa' });
  assert.equal(JSON.parse(r.out.split('RESULT ')[1]).umask, '77');
  const { statSync } = await import('node:fs');
  for (const d of ['runs/e2e-20260101-aaaa', 'runs/e2e-20260101-aaaa/artifacts']) assert.equal((statSync(join(dir, d)).mode & 0o777).toString(8), '700', d);
});

// ------------------------------------------------------------------------------------------------ one password attempt across processes

/** A fake app (login button -> fake identity provider) that rejects every password and counts how many it was given. */
async function fakeSite() {
  let passwordSubmits = 0;
  const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
  const idp = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'text/html');
    if (u.pathname === '/') return res.end(page(`<form action="/pw" method="get"><input name="identifier"><input type="submit" value="Next"></form>`));
    if (u.pathname === '/pw') return res.end(page(`<form action="/check" method="post"><input type="password" name="p"><input type="submit" value="Verify"></form>`));
    if (u.pathname === '/check') {
      passwordSubmits++;
      return res.end(page(`<div role="alert">Incorrect</div><form action="/check" method="post"><input type="password" name="p"><input type="submit" value="Verify"></form>`));
    }
    res.end(page('?'));
  });
  await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
  const idpUrl = `http://127.0.0.1:${(idp.address() as AddressInfo).port}/`;
  const app = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/auth/session')) {
      res.setHeader('content-type', 'application/json');
      return res.end('{}');
    }
    res.setHeader('content-type', 'text/html');
    res.end(page(`<button id="loginButton" onclick="location.href='${idpUrl}'">Log in</button>`));
  });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  return { appUrl, count: () => passwordSubmits, close: () => { app.close(); idp.close(); app.closeAllConnections(); idp.closeAllConnections(); } };
}

test('a wrong password is typed ONCE across processes: two started together, then later commands, are all held off', async (t) => {
  const site = await fakeSite();
  t.after(() => site.close());
  const dir = session({ defaultEnvironment: 'fake', environments: { fake: { url: site.appUrl, kind: 'dev', expectedUser: 'fake@example.invalid' } } });
  const env = { E2E_SESSION_DIR: dir, E2E_ENV: 'fake', E2E_CRED_SOURCE: 'env', E2E_USERNAME: 'fake@example.invalid', E2E_PASSWORD: 'Fk-Pw-7391-zq' };
  const login = () => run([...NODE, 'scripts/login-resource.mjs'], env);
  const janitor = () => run([...NODE, 'scripts/janitor.mjs'], env);

  // Two different commands at the same moment, both about to sign in.
  const together = await Promise.all([login(), janitor()]);
  assert.equal(site.count(), 1, `the password was typed ${site.count()} times by two processes started together`);
  assert.ok(together.every((r) => r.code !== 0), 'both stop; neither signed in');
  assert.ok(together.some((r) => /paused|Password form shown again/.test(r.out)));
  const marker = join(dir, 'fake-login-failed.json');
  assert.ok(existsSync(marker), 'the marker is left in place after a failed sign-in');

  // Later commands (each a new process, each a different entry point) are refused before the password form.
  for (const again of [login, janitor, () => run([...NODE, 'scripts/verify.mjs', '--ui', '--smoke'], env)]) {
    const r = await again();
    assert.notEqual(r.code, 0);
    assert.match(r.out, /paused for \d+ more minute/);
  }
  assert.equal(site.count(), 1, 'still exactly one password submission');
  for (const r of together) assert.doesNotMatch(r.out, /Fk-Pw-7391-zq/, 'the password never appears in output');
  assert.doesNotMatch(readFileSync(marker, 'utf8'), /Fk-Pw/);
});
