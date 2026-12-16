#!/usr/bin/env node
/**
 * One command: verify one Amplify environment (E2E_ENV, or the default environment) end to end, then write one report.
 *
 *   npm run verify -- [--ui | --services] [--smoke] [--skip-costly] [--no-gate] [--grep TEXT] [--cap USD]
 *
 * Order: preflight (credentials, session, leftovers, spend meter) -> services half -> gate -> UI half ->
 * cleanup -> scrub + leak check of every artifact -> report. Everything is written to
 * ~/.amplify-e2e/runs/<runId>/ (private, outside the repo). Laptop only, test account only. On a production
 * environment the UI half runs read-only tests only, and cleanup only checks (no deletion) unless
 * E2E_ALLOW_PROD_WRITES=<environment name> is set.
 *
 * Exit codes: 0 everything passed   1 something failed, the gate closed, or a secret was found in an artifact
 *             2 refused before running (bad flags, credentials, session)   3 stopped on purpose (spend cap)
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from '@playwright/test';
import { SESSION_DIR, assertIdentityGuard, automationSessionFile, maskIdentity, printBannerOnce, resolveEnvironment, writesAllowed } from '../lib/config.ts';
import { ensureSession } from '../lib/auth/ensure.ts';
import { readSpend } from '../lib/api/spend.ts';
import { CredentialError, loadCredentials } from '../lib/credentials.ts';
import { newRunId } from '../lib/runId.ts';
import { describePlan, ensureModelPlan } from '../lib/models/fetch.ts';
import { childEnv } from '../lib/childEnv.ts';
import { hardenTree, usePrivateUmask } from '../lib/fsModes.ts';
import { acquireRunLock, releaseRunLock } from '../lib/lock.ts';
import { classifyAccountAfter } from '../lib/verify/cleanup.ts';
import { createRedactor } from '../lib/redact.ts';
import { ceilingBeforeRun } from '../lib/report/cost.ts';
import { criticalFailures } from '../lib/report/correlate.ts';
import { NOT_COVERED } from '../lib/report/coverage.ts';
import { parsePlanned, parseServices, parseUi } from '../lib/report/parse.ts';
import { renderHtml, renderMarkdown } from '../lib/report/render.ts';
import { buildCoverage } from '../lib/coverage/build.ts';
import { USAGE, cleanupJanitorArgs, describeFlags, hasAwsCredentials, parseFlags, preflightJanitorArgs, runsToDelete, secretsToHunt, selectionArgs } from '../lib/verify/plan.ts';

usePrivateUmask(); // every file this run and its children write is 0600, every folder 0700
const faults = (process.env.E2E_FAULT ?? '').split(',');
const NODE = [process.execPath, '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'];
const say = (m) => console.log(`[verify] ${m}`);
const redact = createRedactor([]);

let flags;
try {
  if (process.argv.includes('--help') || process.argv.includes('-h')) { console.log(USAGE); process.exit(0); }
  flags = parseFlags(process.argv.slice(2));
} catch (e) { console.error(e.message); process.exit(2); }

// Which environment, and what it is allowed to do, before anything is touched.
let env;
try { env = resolveEnvironment(); } catch (e) { console.error(e.message); process.exit(2); }
if (env.kind === 'local') { console.error('REFUSED: "local" has no test account; configure an environment first (see config.example.json).'); process.exit(2); }
try { assertIdentityGuard(env); } catch (e) { console.error(`REFUSED: ${e.message}`); process.exit(2); }
process.env.E2E_ENV = env.name; // the scripts and Playwright processes started below target the same environment
printBannerOnce(env);
const readOnly = !writesAllowed(env);
const sessionFile = automationSessionFile(env);

const runId = newRunId();
process.env.E2E_RUN_ID = runId;
// One writing run at a time per environment on this computer: the cleanup below deletes by run prefix, so two runs at once would
// delete each other's in-flight data. A read-only run (production) writes nothing and needs no lock.
if (flags.ui && !readOnly) {
  try { acquireRunLock(env, runId); } catch (e) { console.error(`REFUSED: ${e.message}`); process.exit(2); }
  process.on('exit', () => releaseRunLock(env, runId));
}
const runDir = join(SESSION_DIR, 'runs', runId);
mkdirSync(join(runDir, 'artifacts'), { recursive: true, mode: 0o700 });
chmodSync(join(runDir, 'artifacts'), 0o700);
const startedAt = new Date().toISOString();
const report = { runId, startedAt, target: { name: env.name, kind: env.kind, host: new URL(env.url).host, readOnly, account: maskIdentity(env.expectedUser) }, flags: describeFlags(flags), spendCapUsd: flags.capUsd, notCovered: NOT_COVERED, preflight: [], accountAfter: [] };
let exit = 0;
say(`run ${runId}  (report: ${runDir})`);

// A child gets only the secrets it uses (lib/childEnv.ts): UI children never see the AWS keys, the Python services never see the password.
const run = (args, opts = {}) => spawnSync(args[0], args.slice(1), { encoding: 'utf8', env: { ...childEnv(opts.kind ?? 'ui'), ...opts.env }, input: opts.input, maxBuffer: 64 * 1024 * 1024 });
const janitor = (...args) => run([...NODE, 'scripts/janitor.mjs', ...args]);
const tail = (s, n = 6) => redact(s).trim().split('\n').slice(-n).join(' | ');

async function spendNow() {
  const ctx = await request.newContext({ baseURL: env.url, storageState: sessionFile });
  try { return await readSpend(ctx); } finally { await ctx.dispose(); }
}

async function main() {
  // ---------------------------------------------------------------- preflight
  if (flags.ui) {
    try {
      loadCredentials({ environmentName: env.name });
      report.preflight.push('Credentials: readable from the store (values not shown).');
    } catch (e) {
      console.error(`REFUSED: ${e instanceof CredentialError ? e.message : 'could not read credentials'}`);
      return 2;
    }
    try {
      const s = await ensureSession({ env, file: sessionFile, log: (l) => say(l) });
      report.preflight.push(`Session: ${s.reused ? 'reused the saved session' : 'signed in again'}; identity ${maskIdentity(s.identity.email ?? s.identity.name)} matches the expected test account.`);
    } catch (e) {
      console.error(`REFUSED: session check failed: ${redact(e instanceof Error ? e.message : String(e)).slice(0, 400)}`);
      return 2;
    }
    // Production without the override is read-only: only look for leftovers, never delete them.
    const pre = janitor(...preflightJanitorArgs(readOnly));
    const preText = tail(pre.stdout + pre.stderr, 3);
    if (readOnly) report.preflight.push(pre.status === 0 ? 'Account: no leftover test data from earlier runs (checked only; this environment is read-only).' : `Account: leftover test data exists and was NOT deleted (this environment is read-only): ${preText}`);
    else {
      if (pre.status !== 0) { console.error(`REFUSED: the leftover check failed: ${preText}`); return 2; }
      report.preflight.push(/deleted 0 of 0/.test(pre.stdout) ? 'Account: no leftover test data from earlier runs.' : `Account: removed leftover test data from an earlier run (own prefix only): ${preText}`);
    }
    try { report.spendBefore = await spendNow(); report.preflight.push('Spend meter: read.'); }
    catch (e) { report.preflight.push(`Spend meter: could not be read (${redact(e.message)}); only the estimate will be shown, and the mid-run spend watchdog is off.`); }
  }

  // ---------------------------------------------------------------- services half
  if (flags.services) {
    const aws = hasAwsCredentials(process.env);
    const svcFile = join(runDir, 'services.json');
    const runServices = (extra) => run(['python3', 'services/run.py', '--json', svcFile, ...extra], { kind: 'services', env: { E2E_RUN_ID: runId } });
    // The services output is redacted by design; echo it so the run is watchable.
    let r = runServices(aws ? [] : ['--no-aws']);
    process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(redact(r.stderr));
    if (aws && r.status === 2) {
      say('AWS credentials were refused (wrong account or invalid). Running the credential-free tiers only.');
      report.preflight.push('AWS credentials were present but refused by the account allowlist/preflight; only the credential-free services tiers ran.');
      r = runServices(['--no-aws']);
      process.stdout.write(r.stdout);
    } else if (!aws) report.preflight.push('No AWS credentials in this terminal: the infra and schedules tiers did not run (source scripts/aws-env.sh --from-clipboard to include them).');
    if (existsSync(svcFile)) {
      report.services = parseServices(JSON.parse(readFileSync(svcFile, 'utf8')));
      if (faults.includes('services-critical')) {
        report.services.results.push({ id: 'edge.frontend.home', status: 'FAIL', detail: '[injected self-test fault] GET / -> 502', service: 'frontend', tier: 'edge', critical: true });
      }
    } else report.servicesNotRunReason = `the services runner produced no results (exit ${r.status}); see its output above`;
  } else report.servicesNotRunReason = 'not requested (--ui)';

  // ---------------------------------------------------------------- gate
  let runUi = flags.ui;
  if (flags.ui && report.services) {
    const bad = criticalFailures(report.services);
    if (bad.length && !flags.noGate) {
      runUi = false;
      report.gate = { open: false, reason: `critical backend check(s) failed (${bad.map((b) => b.id).join(', ')}), so the UI half was not started. Use --no-gate to run it anyway.` };
      report.uiNotRunReason = 'the gate closed on a critical backend failure';
      exit = 1;
    } else report.gate = { open: true, reason: bad.length ? `critical failure(s) present (${bad.map((b) => b.id).join(', ')}) but --no-gate was given.` : 'no critical backend check failed.' };
  } else if (flags.ui) report.gate = { open: true, reason: 'the services half was not run, so there was nothing to gate on.' };

  // ---------------------------------------------------------------- UI half
  if (runUi) {
    const sel = selectionArgs(flags, readOnly);
    const pwEnv = { E2E_PIPELINE: '1', E2E_ENV: env.name, E2E_RUN_ID: runId, E2E_TRACE: '1' };
    // Read the offered models BEFORE listing the tests: `--list` skips the global setup, and the spend ceiling must be
    // priced on the models that will really run.
    const modelPlan = await ensureModelPlan({ baseURL: env.url, storageState: sessionFile, runDir });
    say(describePlan(modelPlan));
    report.preflight.push(`Models: ${describePlan(modelPlan)}.`);
    const list = run(['npx', 'playwright', 'test', '--list', '--reporter=json', ...sel], { env: pwEnv });
    let planned = [];
    try { planned = parsePlanned(JSON.parse(list.stdout)); } catch { /* handled below */ }
    if (!planned.length) { report.abortedReason = `no UI tests matched the selection (${tail(list.stderr || list.stdout, 2)})`; exit = 2; }
    else {
      // Everything the plain run would have included, minus what the flags left out.
      const all = run(['npx', 'playwright', 'test', '--list', '--reporter=json'], { env: pwEnv });
      try { const names = new Set(planned.map((p) => p.title)); report.deselected = parsePlanned(JSON.parse(all.stdout)).filter((p) => !names.has(p.title)); } catch { /* optional */ }
      report.estimatedCeilingUsd = ceilingBeforeRun(planned);
      say(`${planned.length} UI test(s) selected; estimated spend ceiling ${report.estimatedCeilingUsd.toFixed(2)} USD (cap ${flags.capUsd}).`);
      if (report.estimatedCeilingUsd > flags.capUsd) {
        report.abortedReason = `the estimated spend ceiling ($${report.estimatedCeilingUsd.toFixed(2)}) is above the cap ($${flags.capUsd}); narrow the selection with --smoke/--skip-costly/--grep or raise --cap`;
        exit = 3;
      } else {
        // Same rule as every other child: no AWS keys for the browser tests (the password is dropped by the global setup after the sign-in).
        const child = spawn('npx', ['playwright', 'test', ...sel], { stdio: 'inherit', env: { ...childEnv('ui'), ...pwEnv } });
        let watchdog;
        if (report.spendBefore) {
          watchdog = setInterval(async () => {
            try {
              const now = await spendNow();
              if (now.daily - report.spendBefore.daily > flags.capUsd) {
                report.abortedReason = `measured model spend passed the $${flags.capUsd} cap; the run was stopped`;
                exit = 3;
                child.kill('SIGTERM');
              }
            } catch { /* a missed reading is not a reason to stop */ }
          }, 45_000);
        }
        const code = await new Promise((resolve) => child.on('exit', (c) => resolve(c ?? 1)));
        clearInterval(watchdog);
        if (code !== 0 && exit === 0) exit = 1;
      }
    }
    const uiFile = join(runDir, 'ui.json');
    if (existsSync(uiFile)) { try { report.ui = parseUi(JSON.parse(readFileSync(uiFile, 'utf8')), runDir); } catch (e) { report.uiNotRunReason = `ui.json was unreadable (${e.message})`; exit = Math.max(exit, 1); } }
    else if (!report.abortedReason) { report.uiNotRunReason = 'Playwright wrote no results file'; exit = Math.max(exit, 1); }

    // ---- cleanup and account state
    // Delete only what THIS run created (--run): data of another run on the same account (a second computer; the lock only covers this
    // one) is never deleted here. The check afterwards still looks at everything, and says whose leftovers they are.
    const cleanupArgs = cleanupJanitorArgs(readOnly, runId);
    const clean = cleanupArgs ? janitor(...cleanupArgs) : { stdout: 'deleted 0 of 0', status: 0 };
    const after = janitor('--check');
    const state = classifyAccountAfter(after, runId, readOnly);
    if (state === 'clean') report.accountAfter.push('No leftover test data on the account (janitor --check clean after cleanup).');
    else if (state === 'ours') report.accountAfter.push(`LEFTOVER TEST DATA REMAINS: ${tail(after.stdout + after.stderr, 4)}. Run "npm run janitor -- --apply".`);
    else report.accountAfter.push(`Test data from ANOTHER run is on the account (not this run's, so it was left alone; clean it with "npm run janitor -- --apply" when that run is over): ${tail(after.stdout, 4)}`);
    if (state === 'ours') exit = Math.max(exit, 1);
    if (!/deleted 0 of 0/.test(clean.stdout)) report.accountAfter.push(`Cleanup removed data this run left behind: ${tail(clean.stdout, 3)}`);
    if (report.spendBefore) { try { report.spendAfter = await spendNow(); } catch { report.accountAfter.push('Spend meter could not be read after the run.'); } }
  }
  // The feature coverage table: what the suite covers, joined with what just ran. A table that cannot be built, or one
  // with problems (an unclaimed flag, a test naming an unknown feature), is reported and fails the run: a stale table
  // would let a green result be read as more than it proves.
  try {
    const all = run(['npx', 'playwright', 'test', '--list', '--reporter=json'], { env: { E2E_PIPELINE: '1', E2E_ENV: env.name, E2E_RUN_ID: runId } });
    report.coverage = buildCoverage({ e2eDir: fileURLToPath(new URL('..', import.meta.url)), listJson: JSON.parse(all.stdout), ui: report.ui, services: report.services?.results });
    if (report.coverage.problems.length) { say(`feature coverage: ${report.coverage.problems.length} problem(s), see the report`); exit = Math.max(exit, 1); }
  } catch (e) { report.preflight.push(`Feature coverage table: could not be built (${redact(String(e.message ?? e)).slice(0, 160)}).`); exit = Math.max(exit, 1); }
  if (report.ui?.some((t) => t.outcome === 'failed') || report.services?.results.some((r) => r.status === 'FAIL')) exit = Math.max(exit, 1);
  return exit;
}

// -------------------------------------------------------------------- artifacts
function artifactSafety() {
  let session; try { session = JSON.parse(readFileSync(sessionFile, 'utf8')); } catch { /* none */ }
  let password; try { password = loadCredentials({ environmentName: env.name }).password; } catch { /* none */ }
  const secrets = secretsToHunt(session, password, process.env);
  if (faults.includes('plant-leak')) {
    // Self-test: plant a FAKE secret in an artifact and hunt for it, to prove a leak is found, deleted and fails the run.
    const fake = `FAKE-LEAK-${Math.random().toString(16).slice(2)}-selftest`;
    // A .png, because the scrub cannot rewrite binary files: this is the case the leak check exists for.
    writeFileSync(join(runDir, 'artifacts', 'planted.png'), Buffer.from(`\x89PNG fake image bytes ${fake}`, 'latin1'));
    secrets.push(fake);
  }
  const tool = ['python3', 'services/tools/artifacts.py'];
  const call = (cmd, dir) => run([...tool, cmd, dir], { input: JSON.stringify({ secrets }) });
  const scrub = call('scrub', runDir);
  report.artifact = { scrub: scrub.status === 0 ? tail(scrub.stdout, 1) : `FAILED: ${tail(scrub.stderr, 2)}` };
  const leak = call('leak-check', runDir);
  report.artifact.leak = tail(leak.stdout, 8);
  if (leak.status !== 0) {
    report.artifact.leakFound = true;
    // Delete what leaks: a report that holds a secret must not be left on disk.
    for (const line of leak.stdout.split('\n').filter((l) => l.startsWith('  '))) {
      const rel = line.trim().split('!')[0].replace(/ \((unreadable zip|pattern:).*$/, '');
      try { rmSync(join(runDir, rel), { force: true }); } catch { /* best effort */ }
    }
    report.artifact.leak += ' The leaking file(s) were deleted.';
    exit = Math.max(exit, 1);
  }
  say(`artifacts: ${report.artifact.scrub}; leak check: ${leak.status === 0 ? 'clean' : 'LEAK FOUND'}`);
  return { call, secrets };
}

function writeReport() {
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(runDir, 'report.md'), renderMarkdown(report), { mode: 0o600 });
  writeFileSync(join(runDir, 'report.html'), renderHtml(report), { mode: 0o600 });
  for (const f of ['report.md', 'report.html']) chmodSync(join(runDir, f), 0o600);
}

try {
  exit = await main();
} catch (e) {
  console.error(`[verify] FAILED: ${redact(e instanceof Error ? e.stack ?? e.message : String(e)).slice(0, 1500)}`);
  report.abortedReason = `the orchestrator itself failed: ${redact(e instanceof Error ? e.message : String(e)).slice(0, 300)}`;
  exit = Math.max(exit || 1, 1);
}
const { call } = artifactSafety();
writeReport();
// The report was written after the scrub, so prove the finished folder is clean too.
const finalLeak = call('leak-check', runDir);
if (finalLeak.status !== 0) { say('LEAK FOUND in the finished report folder; deleting the report.'); for (const f of ['report.md', 'report.html']) rmSync(join(runDir, f), { force: true }); exit = Math.max(exit, 1); }

// Everything under the runs folder is private, including what Playwright wrote and what older runs left behind.
try { hardenTree(join(SESSION_DIR, 'runs')); } catch { /* best effort */ }

// Retention: keep the newest 10 run folders.
try {
  const runsRoot = join(SESSION_DIR, 'runs');
  const dirs = readdirSync(runsRoot).map((name) => ({ name, mtimeMs: statSync(join(runsRoot, name)).mtimeMs }));
  for (const d of runsToDelete(dirs, 10, runId)) rmSync(join(runsRoot, d), { recursive: true, force: true });
} catch { /* retention is housekeeping */ }

say(`report: ${join(runDir, 'report.md')}`);
say(`html:   ${join(runDir, 'report.html')}`);
say(exit === 0 ? 'RESULT: passed' : exit === 3 ? 'RESULT: stopped on the spend cap' : exit === 2 ? 'RESULT: refused before running' : 'RESULT: problems found, see the report');
process.exit(exit);
