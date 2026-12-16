import { automationSessionFile, maskIdentity, resolveEnvironment } from './lib/config.ts';
import { ensureSession } from './lib/auth/ensure.ts';
import { runDir } from './lib/ledger.ts';
import { describePlan, ensureModelPlan } from './lib/models/fetch.ts';
import { currentRunId } from './lib/runId.ts';

/** Pipeline runs only: guarantee a live, correct test-account session before any test. */
export default async function globalSetup() {
  // One run id for the whole run; workers inherit it from the environment.
  console.log(`[e2e] run id: ${currentRunId()}`);
  const env = resolveEnvironment();
  const file = automationSessionFile(env);
  const result = await ensureSession({
    env,
    file,
    log: (line) => console.log(`[e2e] ${line}`),
  });
  // Only the sign-in above uses the password. Workers (and the browsers they start) are forked after this, so drop it now:
  // nothing later in the run has any use for it.
  delete process.env.E2E_PASSWORD;
  console.log(
    `[e2e] signed in as ${maskIdentity(result.identity.email ?? result.identity.name)} on "${env.name}" ` +
      `(${result.reused ? 'reused saved session' : `fresh sign-in: ${result.reason}`})`,
  );

  // The per-model chat test runs whatever the deployment offers right now. `verify` normally wrote the plan already
  // (it needs it to price the run); otherwise read the app's model list here. A failure must not stop the run:
  // the models spec then falls back to a short fixed plan and fails a test that says so.
  console.log(`[e2e] ${describePlan(await ensureModelPlan({ baseURL: env.url, storageState: file, runDir: runDir(currentRunId()) }))}`);
}
