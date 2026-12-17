import { expect, test as base, type Page } from '@playwright/test';
import { effectiveEnvironment, loadLocalConfig, refusalFor, resolveEnvironment, setPolicyEnvironment, type Environment } from '../lib/config.ts';
import { recordCreated, type CreatedKind } from '../lib/ledger.ts';
import { areaOffered, closeSettings, openSettings, sectionOffered, settingsDialog, type Area, type SettingsSection } from '../lib/ui/nav.ts';
import { currentRunId, prefixFor } from '../lib/runId.ts';
import { settle, trackNetwork, type NetworkTracker } from '../lib/settle.ts';

export interface App {
  page: Page;
  net: NetworkTracker;
  runId: string;
  /** Start of every piece of text a test creates, e.g. "e2e-20261214-ab12-". */
  prefix: string;
  /**
   * Load the app and wait until it has finished its load-time work. Fails fast, naming the backend
   * status, if any backend call failed with a 5xx while loading (pass allowBackendErrors to opt out).
   */
  open(path?: string, opts?: { allowBackendErrors?: boolean }): Promise<void>;
  /** Record what we are ABOUT to create (call before the creating action). */
  track(kind: CreatedKind, matchText: string, note?: string): void;
  /** Milliseconds left before this test's timeout (the timeout also kills cleanup, so budget for it). */
  msLeft(): number;
  /**
   * Skip this test (with a reason) when the signed-in app does not show this sidebar area: a deployment can switch a
   * feature off, and "this deployment does not have it" is not a failure. Call it right after open(), before creating anything.
   */
  requireArea(area: Area): Promise<void>;
  /** The same for a Settings section (opens Settings to look, then closes it again). */
  requireSettingsSection(section: SettingsSection): Promise<void>;
  /** Name what the test is doing now. A timeout then says where it was stuck instead of just "timed out". */
  phase(name: string): void;
  currentPhase(): string;
}

/**
 * `app` = a page with request tracking, a settle-aware open(), and created-data tracking. Any
 * non-2xx backend responses seen during a test are attached to it as an annotation, so a failure
 * report can say whether the backend was already unhealthy.
 */
let activeEnv: Environment | undefined;
const activeEnvironment = (): Environment => (activeEnv ??= resolveEnvironment());
/** The environment whose policy applies to the URL this project will really open (the strictest match wins). */
const policyEnvironment = (baseURL: string | undefined): Environment => effectiveEnvironment(baseURL, activeEnvironment(), loadLocalConfig());

export const test = base.extend<{ app: App; environmentGuard: void }, { runId: string }>({
  // Runs before every test that uses this `test`. On a production environment without the write override it refuses
  // any test that is not tagged @readonly (or that carries a write tag), even if a command line selected it.
  environmentGuard: [
    async ({ baseURL }, use, testInfo) => {
      // Decide by the URL the page will really open, not only by the selected name: a --config file that points at
      // production while E2E_ENV is unset must still get the production policy. `baseURL` is the TEST's value, so a
      // `test.use({ baseURL })` in a spec is judged too, not just the project's.
      const env = policyEnvironment(baseURL);
      const why = refusalFor(env, testInfo.tags);
      if (why) {
        throw new Error(
          `Refusing to run "${testInfo.title}" on "${env.name}" (production is read-only): ${why}. ` +
            `Only if you really mean it: E2E_ALLOW_PROD_WRITES=${env.name}.`,
        );
      }
      setPolicyEnvironment(env); // callOp's read-only rule follows the same decision
      try {
        await use();
      } finally {
        setPolicyEnvironment(undefined);
      }
    },
    { auto: true },
  ],
  runId: [
    async ({}, use) => {
      await use(currentRunId());
    },
    { scope: 'worker' },
  ],
  app: async ({ page, runId }, use, testInfo) => {
    const net = trackNetwork(page);
    // Self-test only (E2E_FAULT is a comma list): backend-500 makes every backend call fail, to prove the suite notices.
    if ((process.env.E2E_FAULT ?? '').split(',').includes('backend-500')) {
      await page.route('**/api/requestOp', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Could not perform requestOp', backendStatus: 500 }) }),
      );
    }
    const startedAt = Date.now();
    let phaseName = 'starting';
    const app: App = {
      page,
      net,
      runId,
      prefix: prefixFor(runId),
      async open(path = '/', opts = {}) {
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        await settle(page, net);
        const serverErrors = net.failures().filter((f) => f.status >= 500);
        if (serverErrors.length && !opts.allowBackendErrors) {
          const codes = [...new Set(serverErrors.map((f) => `HTTP ${f.status}${f.backendStatus ? ` / backend ${f.backendStatus}` : ''}`))];
          throw new Error(`The backend failed ${serverErrors.length} call(s) while the app was loading (${codes.join(', ')}). The app is not healthy for this account.`);
        }
      },
      track(kind, matchText, note) {
        recordCreated({ runId, kind, matchText, note });
      },
      async requireArea(area) {
        const shown = await areaOffered(page, area);
        if (shown === undefined) return; // the app shell is not up: let the test fail on its own, never skip
        if (!shown && activeEnvironment().expectedAreas?.includes(area)) {
          throw new Error(`The "${area}" area is missing, but this environment lists it under "expectedAreas", so it must be offered. This is a failure, not a skip.`);
        }
        testInfo.skip(!shown, `This deployment does not show the "${area}" area (its feature is switched off, or not offered to this account).`);
      },
      async requireSettingsSection(section) {
        if ((await areaOffered(page, 'Chats')) === undefined) return;
        const wasOpen = await settingsDialog(page).isVisible().catch(() => false);
        if (!wasOpen) await openSettings(page);
        const shown = await sectionOffered(settingsDialog(page), section);
        if (!wasOpen) await closeSettings(page);
        if (!shown && activeEnvironment().expectedSections?.includes(section)) {
          throw new Error(`The Settings section "${section}" is missing, but this environment lists it under "expectedSections", so it must be offered. This is a failure, not a skip.`);
        }
        testInfo.skip(!shown, `This deployment does not show the Settings section "${section}" (its feature is switched off, or not offered to this account).`);
      },
      msLeft: () => testInfo.timeout - (Date.now() - startedAt),
      phase(name) {
        phaseName = name;
      },
      currentPhase: () => phaseName,
    };
    await use(app);
    if (net.failures().length) {
      testInfo.annotations.push({ type: 'backend-failures', description: JSON.stringify(net.failures()) });
    }
    net.stop();
  },
});

export { expect };
