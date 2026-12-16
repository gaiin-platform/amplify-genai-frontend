#!/usr/bin/env node
/**
 * Find and delete test data left behind by a crashed or interrupted run, as the test account of ONE environment
 * (E2E_ENV, or the default environment).
 *
 *   npm run janitor                      dry run: list leftovers, delete nothing
 *   npm run janitor -- --apply           delete them
 *   npm run janitor -- --check           dry run that exits 1 if any leftover exists (for pipelines)
 *   npm run janitor -- --run e2e-20261214-ab12     only that run's data
 *   npm run janitor -- --apply --max 20 [--force]  refuse to delete more than --max unless --force
 *
 * It only ever touches conversations whose FIRST message starts with the exact run prefix
 * `e2e-<yyyymmdd>-<4 hex>-` (the app renames chats, so titles are never used). Everything else is left
 * alone. Test account only; the same guards as every other automated run. On a production environment `--apply` is
 * refused unless E2E_ALLOW_PROD_WRITES=<environment name> is set (a dry run and --check are always allowed).
 */
import { childEnv } from '../lib/childEnv.ts';
import { assertNoOtherRun } from '../lib/lock.ts';
import { createRedactor } from '../lib/redact.ts';
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { assertWritesAllowed, automationSessionFile, printBannerOnce, resolveEnvironment } from '../lib/config.ts';
import { ensureSession } from '../lib/auth/ensure.ts';
import { withFreshActivity } from '../lib/auth/session.ts';
import { leftoverCount, runJanitor } from '../lib/janitor.ts';
import { RUN_ID_RE } from '../lib/runId.ts';
import { settle, trackNetwork } from '../lib/settle.ts';
import { ledgerPath, readLedger } from '../lib/ledger.ts';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const value = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

const apply = flag('apply');
const check = flag('check');
const force = flag('force');
const max = Number(value('max') ?? 50);
const runId = value('run');
if (runId && !RUN_ID_RE.test(runId)) { console.error(`--run must look like e2e-20261214-ab12 (got ${JSON.stringify(runId)})`); process.exit(2); }
if (!Number.isInteger(max) || max < 1) { console.error('--max must be a positive integer'); process.exit(2); }
if (apply && check) { console.error('--check and --apply cannot be combined'); process.exit(2); }

let env;
try { env = resolveEnvironment(); } catch (e) { console.error(`[janitor] ${e.message}`); process.exit(2); }
printBannerOnce(env);
if (env.kind === 'local') { console.error('[janitor] "local" has no test account; configure an environment first (see config.example.json).'); process.exit(2); }
if (apply) {
  try { assertWritesAllowed(env, 'delete leftovers (janitor --apply)'); } catch (e) { console.error(`[janitor] ${e.message}`); process.exit(2); }
  // Never delete while a `verify` run on this computer is using the account: it could be that run's in-flight data.
  try { assertNoOtherRun(env, runId, process.env.E2E_RUN_ID); } catch (e) { console.error(`[janitor] ${e.message}`); process.exit(2); }
}
const sessionFile = automationSessionFile(env);
let exit = 0;
const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1', env: childEnv('browser') });
try {
  await ensureSession({ env, file: sessionFile, log: (l) => console.log(`[janitor] ${l}`) });
  const state = withFreshActivity(JSON.parse(readFileSync(sessionFile, 'utf8')));
  const context = await browser.newContext({ storageState: state, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const net = trackNetwork(page);
  await page.goto(env.url, { waitUntil: 'domcontentloaded' });
  await settle(page, net);

  if (runId) console.log(`[janitor] ledger for ${runId}: ${readLedger(ledgerPath(runId)).length} entr(ies) recorded`);
  console.log(`[janitor] mode: ${apply ? 'APPLY (will delete)' : 'dry run (will not delete)'}${runId ? `, run ${runId}` : ', any run'}`);
  const report = await runJanitor(page, { apply, max, force, runId, log: (l) => console.log(`[janitor] ${l}`) });

  const refusal = report.refused ?? report.instructions.refused ?? report.assistants.refused ?? report.files.refused ?? report.skills.refused ?? report.scheduled.refused ?? report.actionSets.refused;
  if (refusal) { console.error(`[janitor] ${refusal}`); exit = 1; }
  else if (apply) {
    const total = leftoverCount(report);
    const deleted = report.deleted + report.instructions.deleted + report.assistants.deleted + report.files.deleted + report.skills.deleted + report.scheduled.deleted + report.actionSets.deleted;
    console.log(`[janitor] deleted ${deleted} of ${total} leftover(s) (${report.deleted} conversation(s), ${report.instructions.deleted} custom instruction(s), ${report.assistants.deleted} assistant(s), ${report.files.deleted} library file(s), ${report.skills.deleted} skill(s), ${report.scheduled.deleted} scheduled task(s), ${report.actionSets.deleted} action set(s))`);
    // The app finishes writes in the background, so trust nothing until a FRESH page load shows them gone.
    if (deleted > 0) {
      await page.goto(env.url, { waitUntil: 'domcontentloaded' });
      await settle(page, net);
      const verify = await runJanitor(page, { apply: false, max, force, runId });
      if (leftoverCount(verify)) {
        console.error(`[janitor] FAILED: ${leftoverCount(verify)} leftover(s) are still present after a fresh page load`);
        exit = 1;
      } else console.log('[janitor] verified: a fresh page load shows no leftovers');
    }
  }
  else if (leftoverCount(report)) { console.log('[janitor] re-run with --apply to delete the leftovers listed above'); if (check) exit = 1; }
  else console.log('[janitor] no leftovers');
  if (report.unreadable) { console.warn(`[janitor] WARNING: ${report.unreadable} conversation(s) could not be read, so were not judged`); }
} catch (err) {
  console.error(`[janitor] FAILED: ${createRedactor([]) (err instanceof Error ? err.message : String(err)).slice(0, 1500)}`);
  exit = 1;
} finally {
  await browser.close();
}
process.exit(exit);
