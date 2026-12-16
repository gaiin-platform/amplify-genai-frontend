import { expect, type Page } from '@playwright/test';
import { MODEL_TRIGGER_NAME } from '../settle.ts';
import type { App } from '../../fixtures/test.ts';
import { deleteVerifiedRow, scanConversations, tagConversationRows } from './conversations.ts';

// "Model: X, effort Medium. Change model", "Model: X. Change model", or for the router "Model Router active — Amplify selects ... Change model"
export const modelTrigger = (page: Page) => page.getByRole('button', { name: MODEL_TRIGGER_NAME }).first();
export const composer = (page: Page) => page.getByRole('textbox', { name: 'Message input' }).first();
export const streaming = (page: Page) => page.locator('[data-streaming="true"]');

/** The model the picker currently shows, e.g. "GPT-6 Luna". */
export async function currentModel(page: Page): Promise<string> {
  const label = (await modelTrigger(page).getAttribute('aria-label')) ?? '';
  // "Model: GPT-6 Luna, effort Medium. Change model" or, for models with no effort setting, "Model: Nova Lite. Change model"
  if (/^Model Router active/.test(label)) return 'Model Router';
  return /^Model: (.+?)(?:, effort [^.]*)?\. Change model/.exec(label)?.[1] ?? label;
}

/**
 * Pick a model by its exact name. Returns false when this deployment does not offer it (the caller
 * should skip, not fail: the list differs between environments and changes over time).
 * The choice is stored in the browser, not on the account, so it does not need restoring.
 */
export async function selectModel(page: Page, name: string): Promise<boolean> {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await modelTrigger(page).click();
  const more = page.getByRole('menuitem', { name: /More models/ }).first();
  await expect(more, 'the model menu has no "More models" entry').toBeVisible();
  await more.hover();
  const radios = page.getByRole('menuitemradio');
  // Wait for the submenu to open: it holds dozens of rows, the top level only three.
  await expect.poll(() => radios.count(), { timeout: 10_000, message: 'the "More models" list never opened' }).toBeGreaterThan(5);
  // Rows in "More models" have exactly the model's name. A few top-level rows carry a description glued
  // onto the name ("GPT-6 LunaSystem default", "Model RouterAmplify selects..."), so fall back to a prefix.
  let row = page.getByRole('menuitemradio', { name, exact: true }).first();
  if (!(await row.isVisible().catch(() => false))) row = page.getByRole('menuitemradio', { name: new RegExp(`^${esc}`) }).first();
  if (!(await row.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    return false; // the list demonstrably loaded and this model is not in it
  }
  await row.click();
  await page.keyboard.press('Escape');
  await expect(modelTrigger(page)).toHaveAttribute('aria-label', new RegExp(`^(Model: ${esc}(,|\\.)|${esc} active)`));
  return true;
}

/** Set the effort level if this model offers it. Returns the level in effect afterwards, or null if there is no effort control. */
export async function setEffort(page: Page, prefer: 'Low' | 'Off'): Promise<string | null> {
  await modelTrigger(page).click();
  const item = page.getByRole('menuitem', { name: /^Effort/ }).first();
  if (!(await item.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    return null;
  }
  await item.hover();
  const wanted = page.getByRole('menuitemradio', { name: new RegExp(`^${prefer}`) }).first();
  const fallback = page.getByRole('menuitemradio', { name: /^Low/ }).first();
  // The submenu opens a moment after the hover. Wait for either option instead of checking once.
  await wanted.or(fallback).first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
  const choice = (await wanted.isVisible().catch(() => false)) ? wanted : fallback;
  if (!(await choice.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    return null;
  }
  const label = ((await choice.innerText()) ?? '').trim().split(/\s/)[0];
  await choice.click();
  await page.keyboard.press('Escape');
  return label;
}

export async function typeAndSend(page: Page, text: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(text);
  await page.getByRole('button', { name: 'Send message' }).first().click();
}

/** Wait for a reply to start and finish streaming. */
export async function waitForStreamed(page: Page, opts: { start?: number; end?: number } = {}): Promise<void> {
  await expect(streaming(page).first(), 'the reply never started streaming').toBeVisible({ timeout: opts.start ?? 45_000 });
  await expect(streaming(page), 'the reply never finished streaming').toHaveCount(0, { timeout: opts.end ?? 120_000 });
}

/** True when the app replaced the answer with its own failure text (the chat call returns 200 and puts the error in the stream). */
export const replyFailed = (page: Page) => page.getByText(/Error retrieving response/i).first();

/**
 * What the conversation area shows right now (tail only), for failure diagnostics. Must be read BEFORE the
 * conversation is deleted: afterwards the page is empty and a screenshot proves nothing.
 */
export async function visibleChatTail(page: Page, chars = 400): Promise<string> {
  const text = await page.locator('main').last().innerText().catch(() => '');
  return text.replace(/\s+/g, ' ').trim().slice(-chars);
}

/**
 * Record every failed (HTTP >= 400) response while a chat runs: path only (no query string), status, and a short
 * body snippet. Used to say WHY a reply failed. Call the returned function to read what was seen.
 */
export function watchFailedResponses(page: Page): () => string[] {
  const seen: string[] = [];
  page.on('response', async (res) => {
    if (res.status() < 400 && !(process.env.E2E_TRACE_POSTS && res.request().method() === 'POST')) return;
    let path = res.url();
    try {
      path = new URL(res.url()).pathname;
    } catch {
      /* keep the raw value */
    }
    let body = '';
    try {
      const full = (await res.text()).replace(/\s+/g, ' ');
      body = path.includes('chat/proxy') ? full.slice(-1500) : full.slice(0, 200);
    } catch {
      /* body not readable */
    }
    seen.push(`${res.request().method()} ${path} -> ${res.status()} ${body}`);
  });
  return () => seen.filter((x) => x.includes('chat/proxy') || !x.includes('/api/requestOp')).slice(0, 4);
}

/** A visible text element that is just the answer word (models add quotes or a full stop). */
export const answerWord = (page: Page, word: string) => page.getByText(new RegExp(`^\\W*${word}\\W*$`, 'i')).first();

/**
 * Delete the conversation a test created, found by its exact first message (the app renames chats and
 * titles are not unique). Never fails silently: throws if it cannot find or remove exactly one.
 */
export async function deleteOwnConversation(app: App, prompt: string, rowsBefore: number): Promise<void> {
  const { page } = app;
  const ours = (message: string) => message.trim().startsWith(prompt);
  const hint = 'Run "npm run janitor" to remove leftovers.';

  await expect
    .poll(async () => (await tagConversationRows(page)).length, { timeout: 30_000, message: 'the new conversation never appeared in the sidebar' })
    .toBeGreaterThan(rowsBefore);

  const { found, scanned } = await scanConversations(page, ours);
  if (found.length !== 1) throw new Error(`Cleanup expected exactly one conversation starting with this test's prompt, found ${found.length} (scanned ${scanned}). ${hint}`);

  await tagConversationRows(page);
  const removed = await deleteVerifiedRow(page, found[0].index, ours);
  if (!removed.deleted) throw new Error(`Did not delete "${removed.title}": ${removed.reason}. ${hint}`);

  // The app finishes deleting in the background, so judge by a FRESH page load, not by what this page still shows.
  await app.open();
  const after = await scanConversations(page, ours);
  if (after.found.length) throw new Error(`The test conversation is still there after deleting it. ${hint}`);
}

const CLEANUP_RESERVE_MS = 90_000;

/**
 * Run `body` against a fresh conversation, then always delete it. If `body` fails its error wins, but a
 * cleanup failure is still recorded as an annotation; if only cleanup fails, that fails the test.
 */
export async function withOwnChat(
  app: App,
  annotate: (type: string, description: string) => void,
  prompt: string,
  body: (sent: () => void) => Promise<void>,
): Promise<void> {
  const { page } = app;
  const rowsBefore = (await tagConversationRows(page)).length;
  app.track('conversation', prompt, 'chat test; the app renames the sidebar title, so match on the first message');
  let sent = false;
  let failure: unknown;
  // The test timeout also kills cleanup, which would leave the conversation behind. So the body gets the time
  // that is left MINUS a reserve for deleting; if it runs out, say where it was and go on to clean up.
  const budget = Math.max(5_000, app.msLeft() - CLEANUP_RESERVE_MS);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      body(() => {
        sent = true;
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`The test ran out of time during "${app.currentPhase()}" (stopped early to leave time to delete its conversation).`)), budget);
      }),
    ]);
  } catch (e) {
    failure = e;
  } finally {
    clearTimeout(timer);
  }
  if (failure) await app.open().catch(() => undefined); // drop any half-finished body actions before cleanup starts
  try {
    if (sent) await deleteOwnConversation(app, prompt, rowsBefore);
  } catch (cleanupError) {
    annotate('cleanup-failed', String(cleanupError).slice(0, 300));
    if (!failure) failure = cleanupError;
  }
  if (failure) throw failure;
}
