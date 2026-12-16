#!/usr/bin/env node
/**
 * The feature coverage table.
 *
 *   npm run coverage                       print the table and any problems
 *   npm run coverage -- --check            print only the problems; exit 1 if there are any
 *   npm run coverage -- --md FILE          also write the table as Markdown
 *   npm run coverage -- --run <runId>      add last results from ~/.amplify-e2e/runs/<runId>/
 *
 * Reads coverage/features.json, scans the app's code and services/manifest.json for what exists, lists the tests
 * with `playwright test --list` (no browser, no network, no spend) and joins them. Nothing here changes anything.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SESSION_DIR } from '../lib/config.ts';
import { childEnv } from '../lib/childEnv.ts';
import { buildCoverage } from '../lib/coverage/build.ts';
import { parseServices, parseUi } from '../lib/report/parse.ts';
import { newRunId } from '../lib/runId.ts';

const here = dirname(fileURLToPath(import.meta.url));
const e2e = resolve(here, '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const value = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);

// List the tests against the built-in `local` environment: listing needs no config file, no account and no network,
// so the coverage check works on a fresh checkout. A throwaway run id keeps anything real untouched.
const tmpRun = newRunId();
const listed = spawnSync('npx', ['playwright', 'test', '--list', '--reporter=json'], { cwd: e2e, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...childEnv('browser'), E2E_ENV: 'local', E2E_RUN_ID: tmpRun } });
rmSync(join(SESSION_DIR, 'runs', tmpRun), { recursive: true, force: true });
let listJson;
try { listJson = JSON.parse(listed.stdout); } catch { console.error(`Could not list the tests: ${(listed.stderr || listed.stdout).slice(0, 400)}`); process.exit(2); }

let ui; let services;
const runId = value('--run');
if (runId) {
  const dir = join(SESSION_DIR, 'runs', runId);
  if (existsSync(join(dir, 'ui.json'))) ui = parseUi(JSON.parse(readFileSync(join(dir, 'ui.json'), 'utf8')), dir);
  if (existsSync(join(dir, 'services.json'))) services = parseServices(JSON.parse(readFileSync(join(dir, 'services.json'), 'utf8'))).results;
}
const result = buildCoverage({ e2eDir: e2e, listJson, ui, services });

if (!flag('--check')) {
  const by = new Map();
  for (const r of result.rows) (by.get(r.feature.category) ?? by.set(r.feature.category, []).get(r.feature.category)).push(r);
  const md = ['| Category | Feature | UI | API | Backend checks | Last result | Note |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const [cat, rows] of by) for (const r of rows) md.push(`| ${cat} | ${r.feature.name} (\`${r.feature.id}\`) | ${r.ui.summary} | ${r.api.summary} | ${r.services.summary} | ${r.status === 'not automated' ? 'not automated' : r.status === 'none' ? '**NO CHECK**' : r.last} | ${(r.note || '').replace(/\|/g, '/').slice(0, 140)} |`);
  const t = result.totals;
  const head = `${t.features} features: ${t.tested} tested, ${t.servicesOnly} backend-checks only, ${t.none} with no check, ${t.notAutomated} never automated on purpose.`;
  console.log(md.join('\n') + '\n\n' + head);
  if (value('--md')) writeFileSync(value('--md'), `# Feature coverage\n\n${head}\n\n${md.join('\n')}\n`);
}
if (result.problems.length) {
  console.error(`\n${result.problems.length} problem(s) make this table untrustworthy:`);
  for (const p of result.problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(flag('--check') ? 'coverage check: OK (every flag, settings section, sidebar view and route group is claimed; every test names a real feature)' : '');
