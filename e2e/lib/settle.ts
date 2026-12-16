/**
 * Wait until the New UI has finished its load-time work, instead of sleeping.
 *
 * For a few seconds after load the app syncs conversations, assistants and settings, re-rendering
 * several times. Interacting during that window makes tests flaky for app reasons. "Settled" means
 * all of: the shell is up, the "Setting up" status is gone, sidebar skeletons are gone, the model
 * picker is populated, and no backend request has been in flight for a short quiet period.
 */
import type { Page, Response } from '@playwright/test';

/** Accessible name of the model picker: "Model: X ...", or "Model Router active ..." when the router is chosen. */
export const MODEL_TRIGGER_NAME = /^(Model: |Model Router active)/;

export interface NetworkTracker {
  /** Number of /api/requestOp calls currently in flight. */
  inFlight(): number;
  /** Milliseconds since the last request started or finished. */
  quietForMs(): number;
  /** Proxy responses that were not 2xx, for diagnosing failures. */
  failures(): Array<{ status: number; backendStatus?: number }>;
  /** The app's own static files (its JavaScript and CSS) that were refused, e.g. by the load balancer. A missing chunk leaves a blank page. */
  assetFailures(): Array<{ status: number; path: string }>;
  stop(): void;
}

const isOp = (url: string) => new URL(url).pathname === '/api/requestOp';
const isAsset = (url: string) => new URL(url).pathname.startsWith('/_next/static/');

/** "2 static file(s) failed to load (HTTP 502): /_next/static/chunks/a.js, ..." or null. */
export function describeAssetFailures(list: Array<{ status: number; path: string }>): string | null {
  if (!list.length) return null;
  const codes = [...new Set(list.map((f) => f.status))].join(', ');
  return `${list.length} of the app's static file(s) failed to load (HTTP ${codes}): ${list.slice(0, 3).map((f) => f.path).join(', ')}${list.length > 3 ? ', ...' : ''}`;
}

/** Install BEFORE navigating so nothing is missed. */
export function trackNetwork(page: Page): NetworkTracker {
  let inFlight = 0;
  let last = Date.now();
  const failures: Array<{ status: number; backendStatus?: number }> = [];
  const assetFailures: Array<{ status: number; path: string }> = [];
  const started = (req: { url(): string }) => {
    if (isOp(req.url())) {
      inFlight++;
      last = Date.now();
    }
  };
  const finished = (req: { url(): string }) => {
    if (isOp(req.url())) {
      inFlight = Math.max(0, inFlight - 1);
      last = Date.now();
    }
  };
  const responded = async (res: Response) => {
    if (res.status() >= 400 && isAsset(res.url())) assetFailures.push({ status: res.status(), path: new URL(res.url()).pathname });
    if (!isOp(res.url()) || res.status() < 400) return;
    let backendStatus: number | undefined;
    try {
      backendStatus = (await res.json())?.backendStatus;
    } catch {
      /* body not JSON */
    }
    failures.push({ status: res.status(), backendStatus });
  };
  page.on('request', started);
  page.on('requestfinished', finished);
  page.on('requestfailed', finished);
  page.on('response', responded);
  return {
    inFlight: () => inFlight,
    quietForMs: () => (inFlight > 0 ? 0 : Date.now() - last),
    failures: () => failures,
    assetFailures: () => assetFailures,
    stop: () => {
      page.off('request', started);
      page.off('requestfinished', finished);
      page.off('requestfailed', finished);
      page.off('response', responded);
    },
  };
}

export const ACCOUNT_BUTTON = 'button[aria-controls="account-menu"]';

/** Which settle condition is still unmet (for a useful timeout message). */
async function unmet(page: Page, net: NetworkTracker, quietMs: number): Promise<string | null> {
  if (!(await page.locator(ACCOUNT_BUTTON).first().isVisible().catch(() => false))) return 'account menu not visible';
  if (await page.getByRole('status', { name: /Setting up|Loading Amplify/i }).first().isVisible().catch(() => false)) return 'still showing the loading status';
  if (await page.locator('[data-new-ui-shell] .animate-pulse:visible').count().catch(() => 0)) return 'sidebar skeleton rows still showing';
  const picker = page.getByRole('button', { name: MODEL_TRIGGER_NAME }).first();
  if (!(await picker.isVisible().catch(() => false))) return 'model picker not visible (or showing "Select model")';
  if (net.quietForMs() < quietMs) return `backend requests still active (in flight: ${net.inFlight()})`;
  return null;
}

export async function settle(page: Page, net: NetworkTracker, opts: { timeoutMs?: number; quietMs?: number } = {}): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? 45_000);
  const quietMs = opts.quietMs ?? 800;
  let reason: string | null = 'not checked';
  while (Date.now() < deadline) {
    // A backend that is not serving the app shows an error screen instead of ever settling. Say so
    // straight away, with what the backend answered, instead of waiting out the timeout.
    if (await page.getByText('Failed to Retrieve Models').first().isVisible().catch(() => false)) {
      const codes = [...new Set(net.failures().map((f) => `${f.status}${f.backendStatus ? `/backend ${f.backendStatus}` : ''}`))];
      throw new Error(
        `The app is showing "Failed to Retrieve Models": the backend is not serving this account. ` +
          `${net.failures().length} failed backend call(s) so far${codes.length ? ` (${codes.join(', ')})` : ''}.`,
      );
    }
    reason = await unmet(page, net, quietMs);
    if (!reason) return;
    await page.waitForTimeout(250);
  }
  const assets = describeAssetFailures(net.assetFailures());
  throw new Error(`The app did not settle within ${(opts.timeoutMs ?? 45_000) / 1000}s: ${reason}.${assets ? ` ${assets}. A missing script leaves the page blank: this is the web tier (load balancer or frontend task), not the app's logic.` : ''}`);
}
