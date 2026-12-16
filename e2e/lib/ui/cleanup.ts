import type { App } from '../../fixtures/test.ts';

/**
 * Run `body`, then ALWAYS run `cleanup`, whatever happened in the body.
 *  - The test timeout also kills cleanup, so the body is stopped early (naming the phase it was in) to leave `reserveMs`.
 *  - If the body fails its error wins, but a cleanup failure is still recorded as a `cleanup-failed` annotation.
 *  - If only cleanup fails, that fails the test: leftover data on the shared account is a failure.
 */
export async function withCleanup(
  app: App,
  annotate: (type: string, description: string) => void,
  body: () => Promise<void>,
  cleanup: () => Promise<void>,
  reserveMs = 60_000,
): Promise<void> {
  const budget = Math.max(5_000, app.msLeft() - reserveMs);
  let timer: NodeJS.Timeout | undefined;
  let failure: unknown;
  try {
    await Promise.race([
      body(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`The test ran out of time during "${app.currentPhase()}" (stopped early to leave time for cleanup).`)), budget);
      }),
    ]);
  } catch (e) {
    failure = e;
  } finally {
    clearTimeout(timer);
  }
  try {
    if (failure) await app.open('/', { allowBackendErrors: true }).catch(() => undefined); // drop half-finished body actions first
    await cleanup();
  } catch (cleanupError) {
    annotate('cleanup-failed', String(cleanupError).slice(0, 300));
    if (!failure) failure = cleanupError;
  }
  if (failure) throw failure;
}
