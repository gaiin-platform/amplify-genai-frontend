import { expect, type Page } from '@playwright/test';

/**
 * Run `action` (a click that makes the app write something) and WAIT until the server has actually processed it.
 *
 * The app updates the screen the moment you act and finishes the write in the background. A caller that moves on
 * (or closes the page) right away can abort that request, leaving the change undone on the server (this happened with
 * conversation deletes). So after `action` we wait until at least one backend request has started and every one has
 * finished, and fail if none starts, if one stays open, or if one is answered with an HTTP error.
 */
export async function runAndWaitForBackend(page: Page, action: () => Promise<void>, what: string): Promise<void> {
  const isOp = (url: string) => new URL(url).pathname === '/api/requestOp';
  let started = 0;
  let finished = 0;
  let worst = 0;
  const onRequest = (r: { url(): string }) => void (isOp(r.url()) && started++);
  const onFinished = (r: { url(): string }) => void (isOp(r.url()) && finished++);
  const onResponse = (r: { url(): string; status(): number }) => void (isOp(r.url()) && (worst = Math.max(worst, r.status())));
  page.on('request', onRequest);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFinished);
  page.on('response', onResponse);
  try {
    await action();
    await expect.poll(() => started > 0 && finished >= started, { timeout: 30_000, message: `the ${what} request never completed` }).toBe(true);
    await page.waitForTimeout(500); // let a trailing request, if any, start
    await expect.poll(() => finished >= started, { timeout: 10_000, message: `a request after the ${what} is still running` }).toBe(true);
    if (worst >= 400) throw new Error(`the backend rejected the ${what} (HTTP ${worst})`);
  } finally {
    page.off('request', onRequest);
    page.off('requestfinished', onFinished);
    page.off('requestfailed', onFinished);
    page.off('response', onResponse);
  }
}

export interface OpSeen {
  method: string;
  path: string;
  op: string;
}

/** The backend operation a request to the app's /api/requestOp proxy asks for, or null if it is not one. */
export function opOfRequest(url: string, httpMethod: string, postData: string | null): OpSeen | null {
  try {
    if (new URL(url).pathname !== '/api/requestOp' || httpMethod !== 'POST') return null;
    const d = JSON.parse(postData ?? '{}')?.data;
    if (!d || typeof d.method !== 'string' || typeof d.path !== 'string') return null;
    return { method: d.method.toUpperCase(), path: d.path, op: typeof d.op === 'string' ? d.op : '' };
  } catch {
    return null;
  }
}

/** Record every backend operation the page asks for from now on. Read `seen()` to look; call `stop()` when done. */
export function watchOps(page: Page): { seen: () => OpSeen[]; stop: () => void } {
  const list: OpSeen[] = [];
  const on = (r: { url(): string; method(): string; postData(): string | null }) => {
    const o = opOfRequest(r.url(), r.method(), r.postData());
    if (o) list.push(o);
  };
  page.on('request', on);
  return { seen: () => [...list], stop: () => void page.off('request', on) };
}

/** True for the operation that actually SENDS a share (not the one that lists what was shared, nor the one that opens a shared item). */
export const isShareSend = (o: OpSeen): boolean => o.method === 'POST' && o.path === '/state' && o.op === '/share';
