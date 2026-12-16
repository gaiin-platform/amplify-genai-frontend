import { defineConfig, devices } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  SESSION_DIR,
  WRITE_TAGS_PATTERN,
  assertEnvUrl,
  assertIdentityGuard,
  assertNotPersonalSession,
  resolveSessionFile,
  printBannerOnce,
  resolveEnvironment,
  writesAllowed,
} from './lib/config.ts';
import { AWS_SECRET_VARS, childEnv } from './lib/childEnv.ts';
import { usePrivateUmask } from './lib/fsModes.ts';
import { currentRunId } from './lib/runId.ts';

// Everything this run writes (results, screenshots, traces) is private: files 0600, folders 0700. Workers and browsers inherit it.
usePrivateUmask();

// The browser tests never use AWS credentials. Drop them from this process before any worker or browser is started, whatever
// started Playwright (`verify`, or `npm run test:*` typed in a terminal that holds AWS keys for the services half).
for (const k of AWS_SECRET_VARS) delete process.env[k];

/**
 * Pick the target with E2E_ENV=<name> (see config.example.json; `local` is built in). With one environment configured,
 * or a "defaultEnvironment", no variable is needed.
 *
 * Two modes:
 *  - manual (default): you signed in yourself with `npm run login -- <name>`; E2E_SESSION may name another session file.
 *  - pipeline (E2E_PIPELINE=1, set by the `test:*` / `verify` scripts): automated runs as the test account. Hard
 *    guards: the configured environment's URL only, the `<name>-resource` session only (never a personal session), and
 *    the session is checked or refreshed before any test starts.
 *
 * Production (kind "prod") is read-only unless E2E_ALLOW_PROD_WRITES=<name> is set: only @readonly tests run, and the
 * `app` fixture refuses anything else even if a command line selects it.
 */
const env = resolveEnvironment();
process.env.E2E_ENV = env.name; // workers resolve the same environment
printBannerOnce(env);
const baseURL = env.url;

const pipeline = process.env.E2E_PIPELINE === '1';
// Pipeline runs always use the environment's automation session (the one the identity check is run on); E2E_SESSION only
// names another personal session in manual mode.
const sessionFile = resolveSessionFile(env, pipeline);

if (pipeline) {
  if (env.kind === 'local') throw new Error('Pipeline runs need a configured environment with a test account; "local" is for manual runs.');
  assertEnvUrl(baseURL, env);
  assertNotPersonalSession(sessionFile);
  assertIdentityGuard(env);
} else if (!existsSync(sessionFile)) {
  console.warn(`[e2e] No saved session at ${sessionFile}. Run: npm run login -- ${env.name}`);
}

// Everything a run produces (screenshots, traces, the JSON results the report is built from) goes to a private folder
// OUTSIDE the repo: screenshots and traces of authenticated pages must never sit next to the source.
const runDir = join(SESSION_DIR, 'runs', currentRunId());
const manualDir = join(SESSION_DIR, 'manual', env.name);
if (pipeline) {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true, mode: 0o700 });
  chmodSync(join(runDir, 'artifacts'), 0o700); // mkdir's recursive mode is not applied to the leaf on every platform
} else {
  mkdirSync(manualDir, { recursive: true, mode: 0o700 });
  chmodSync(manualDir, 0o700);
}
const readOnlyRun = !writesAllowed(env);

export default defineConfig({
  testDir: './tests',
  // Only *.spec.ts files are tests. The hygiene test checks exactly these files, so a differently named file must not be picked up.
  testMatch: /.*\.spec\.ts$/,
  outputDir: pipeline ? join(runDir, 'artifacts') : join(manualDir, 'test-results'),
  // Production without the override: only read-only tests are even listed. (The `app` fixture refuses the rest as well.)
  ...(readOnlyRun ? { grep: /@readonly/, grepInvert: new RegExp(WRITE_TAGS_PATTERN) } : {}),
  // Signs in (or reuses a good session) and checks identity before any test runs. Pipeline only.
  globalSetup: pipeline ? './global-setup.ts' : undefined,
  // One browser at a time: tests share one real account, and the app syncs state to a backend.
  workers: 1,
  fullyParallel: false,
  // One retry in pipeline runs, so a pass on the second attempt is reported as FLAKY instead of hiding or failing.
  retries: pipeline ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: pipeline ? [['list'], ['json', { outputFile: join(runDir, 'ui.json') }]] : [['list'], ['html', { open: 'never', outputFolder: join(manualDir, 'report') }]],
  use: {
    baseURL,
    // A launched browser gets neither the password nor AWS keys (belt and braces: the line at the top already removed the keys).
    launchOptions: { env: childEnv('browser') },
    // In pipeline mode the file may be created by globalSetup, so always point at the path.
    storageState: pipeline || existsSync(sessionFile) ? sessionFile : undefined,
    viewport: { width: 1440, height: 900 },
    // Traces record request headers, which include the session cookie. In pipeline runs they are only switched on by
    // `npm run verify` (E2E_TRACE=1), which scrubs every artifact afterwards and then proves none holds a secret. In manual
    // mode they are kept on failure under ~/.amplify-e2e/manual/<env>/ (private, outside the repo) and are NOT scrubbed.
    trace: pipeline && process.env.E2E_TRACE !== '1' ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Without this a click on something that never appears waits for the whole test timeout, and that also kills cleanup.
    actionTimeout: 20_000,
  },
  projects: [
    { name: 'chromium', testIgnore: /[\\/]api[\\/]/, use: { ...devices['Desktop Chrome'] } },
    // Browser-free checks that call the backend through the app's own proxy with the session cookies.
    { name: 'api', testMatch: /[\\/]api[\\/].*\.spec\.ts/ },
  ],
});
