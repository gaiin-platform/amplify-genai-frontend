/**
 * Sidebar conversation helpers for the New UI, used by the smoke test's cleanup and by the janitor.
 *
 * Two lessons are built in:
 *  1. The app RENAMES chats (the sidebar title is an AI summary), so a conversation can only be
 *     recognised by its first message, never by its title. Titles are also not unique.
 *  2. A helper that returns "nothing found" when it cannot see the sidebar is dangerous: a cleanup
 *     that silently finds nothing looks exactly like a cleanup that worked. Every function here
 *     THROWS if it cannot see what it needs.
 */
import { expect, type Page } from '@playwright/test';
import { PREFIX_RE } from '../runId.ts';
import { runAndWaitForBackend } from './backend.ts';

const ROW_ATTR = 'data-e2e-row';

/** Matches text that begins with a run prefix, without being anchored by the caller. */
export const RUN_PREFIX_SOURCE = PREFIX_RE.source.replace(/^\^/, '');

/**
 * Number the conversation rows in the Recents list and return their titles, in sidebar order.
 * Rows are the buttons between the "filter chats" control and the account button that have visible text.
 * Real rows carry `title="<their name>"`, so the title cannot be used to tell rows from controls; the
 * controls in that stretch (More options, new folder, ...) are icon-only buttons with no text.
 * Throws if the anchors cannot be found.
 */
export async function tagConversationRows(page: Page): Promise<string[]> {
  const res = await page.evaluate((attr) => {
    document.querySelectorAll(`[${attr}]`).forEach((e) => e.removeAttribute(attr));
    const from = document.querySelector('button[title="Open filter chats options"], button[aria-label="Open filter chats options"]');
    const to = document.querySelector('button[aria-controls="account-menu"]');
    if (!from || !to) return { error: `sidebar anchors not found (filter control: ${!!from}, account button: ${!!to})` };
    const rows = [...document.querySelectorAll('button')].filter(
      (b) =>
        b !== from &&
        !!(from.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !!(b.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        (b.textContent ?? '').trim().length > 0,
    );
    rows.forEach((b, i) => b.setAttribute(attr, String(i)));
    return { names: rows.map((b) => (b.textContent ?? '').trim()) };
  }, ROW_ATTR);
  if ('error' in res) throw new Error(`Cannot list conversations: ${res.error}. The sidebar layout may have changed.`);
  return res.names;
}

const rowLocator = (page: Page, index: number) => page.locator(`[${ROW_ATTR}="${index}"]`);

/** Returned for a conversation that loaded fine but whose first message is not test data. */
export const NOT_TEST_DATA = '(first message does not start with a run prefix)';

/** The visible text of a message that starts with a run prefix, ignoring sidebar rows and the composer. */
async function readPrefixedMessage(page: Page): Promise<string | null> {
  return page.evaluate(
    ({ src, attr }) => {
      const re = new RegExp(`^\\s*${src}`);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.nodeValue ?? '').trim();
        if (!text || !re.test(text)) continue;
        const el = node.parentElement;
        if (!el || el.closest(`[${attr}]`) || el.closest('script,style,textarea,input,[contenteditable="true"]')) continue;
        if (!(el.offsetWidth || el.offsetHeight)) continue;
        return (el.innerText || text).trim();
      }
      return null;
    },
    { src: RUN_PREFIX_SOURCE, attr: ROW_ATTR },
  );
}

/**
 * Open row `index` and report its first user message: the full text if it starts with a run prefix,
 * NOT_TEST_DATA if the conversation loaded but does not, or "" if it did not load at all.
 * Only run-prefixed text is ever returned, so a real conversation's content is never read into our
 * output. The app rewrites titles, which is why the message and not the title is what we look at.
 *
 * Stale reads are the dangerous failure here (judging one conversation by the previous one's text), so
 * we first return to the home screen, where no transcript exists, and only read after the opened
 * conversation's own "Edit message" control has appeared.
 */
export async function openAndReadFirstMessage(page: Page, index: number): Promise<string> {
  const edit = page.getByRole('button', { name: 'Edit message' });
  await page.getByRole('button', { name: 'New chat' }).first().click();
  await expect(edit, 'the previous conversation did not close').toHaveCount(0, { timeout: 10_000 });

  await tagConversationRows(page); // the sidebar may have re-rendered; numbering is unchanged but the marks may not be
  await rowLocator(page, index).click();
  try {
    await edit.first().waitFor({ state: 'visible', timeout: 15_000 });
  } catch {
    return '';
  }
  for (let i = 0; i < 6; i++) {
    const text = await readPrefixedMessage(page);
    if (text) return text;
    await page.waitForTimeout(250);
  }
  return NOT_TEST_DATA;
}

/**
 * Delete row `index` through the app's own menu and confirmation dialog, and WAIT until the server has
 * actually processed it.
 *
 * The app hides the conversation the moment you confirm and finishes the delete in the background. A
 * caller that closes the page right after the dialog goes away can abort that request and leave the
 * conversation behind (this happened). So we wait for the backend request that follows the confirmation
 * to complete, and fail if it does not or if it answers with an error.
 */
export async function deleteRow(page: Page, index: number, expectedTitle: string): Promise<void> {
  const row = rowLocator(page, index);
  await row.hover();
  await row.locator('xpath=..').locator('[title="More options"]').click({ force: true });
  await page.getByText('Delete', { exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog, 'the delete confirmation did not appear').toContainText('Delete conversation?');
  // The dialog names the conversation it will delete: refuse to confirm if it is not the one we meant. On a
  // mismatch the dialog is CANCELLED (never left open) and the caller decides whether to look again.
  const squash = (t: string) => t.replace(/\s+/g, ' ').trim();
  const names = await expect.poll(async () => squash(await dialog.innerText()).includes(squash(expectedTitle)), { timeout: 2_000 }).toBe(true).then(() => true, () => false);
  if (!names) {
    const shown = squash(await dialog.innerText()).slice(0, 160);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog, 'could not cancel the delete confirmation').toBeHidden();
    throw new DialogMismatch(`the confirmation dialog did not name "${expectedTitle}" (it said: ${shown})`);
  }

  await runAndWaitForBackend(
    page,
    async () => {
      await dialog.getByRole('button', { name: 'Delete' }).click();
      await expect(dialog).toBeHidden();
    },
    'delete',
  );
}

/** The confirmation dialog named a different conversation than the one we meant. Nothing was deleted. */
export class DialogMismatch extends Error {}

export interface VerifiedDelete {
  deleted: boolean;
  title: string;
  /** Set when nothing was deleted. */
  reason?: string;
}

/**
 * Delete row `index` only if it is STILL one of ours, judged by its first message at this moment.
 *
 * The app renames a chat (an AI-written title) some seconds after the first reply, so a title read at scan
 * time can be stale by the time the confirmation dialog shows. So: open the row and re-check its first
 * message, read its title right then, and delete. If the dialog still names a different title (the rename
 * landed in between), it was cancelled; look again, up to `attempts` times. A row that stops matching is
 * left alone. Deleting the wrong chat is far worse than leaving one.
 */
export async function deleteVerifiedRow(page: Page, index: number, isOurs: (firstMessage: string) => boolean, attempts = 3): Promise<VerifiedDelete> {
  let mismatch: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const msg = await openAndReadFirstMessage(page, index);
    const titles = await tagConversationRows(page);
    const title = titles[index] ?? '';
    if (!isOurs(msg)) return { deleted: false, title, reason: 'it no longer matched when re-checked' };
    try {
      await deleteRow(page, index, title);
      return { deleted: true, title };
    } catch (e) {
      if (!(e instanceof DialogMismatch)) throw e;
      mismatch = e;
    }
  }
  throw mismatch;
}

export interface Found {
  index: number;
  title: string;
  firstMessage: string;
}

/**
 * Scan every conversation and return those whose first message satisfies `match`. Reads only; opens
 * each conversation in turn (the sidebar is re-numbered first, so indices are fresh).
 */
export async function scanConversations(page: Page, match: (firstMessage: string) => boolean): Promise<{ found: Found[]; scanned: number; unreadable: number }> {
  const titles = await tagConversationRows(page);
  const found: Found[] = [];
  let unreadable = 0;
  for (let i = 0; i < titles.length; i++) {
    const msg = await openAndReadFirstMessage(page, i);
    if (!msg) {
      unreadable++;
      continue;
    }
    if (match(msg)) found.push({ index: i, title: titles[i], firstMessage: msg });
  }
  return { found, scanned: titles.length, unreadable };
}

/** True when text starts with a valid run prefix. */
export const startsWithRunPrefix = (text: string): boolean => PREFIX_RE.test(text.trim());
