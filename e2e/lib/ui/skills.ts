/**
 * Settings > Skills (My Skills), for tests that create their own skill and for the janitor.
 *
 * Measured facts this is built around:
 *  - Skills are saved to the ACCOUNT (a brand-new browser sees them), but the list lags behind a create or a delete by a few
 *    seconds, so a single read is never a verdict: use waitForSkillNames.
 *  - Deleting asks with the browser's NATIVE confirm() (not an in-page dialog), and deleting a skill that is already gone raises a
 *    native alert "Skill not found or unauthorized". Playwright dismisses native dialogs by default, which cancels the delete, so a
 *    handler is installed for the duration of a delete and it confirms ONLY when the message names the skill we meant.
 *  - Each card's menu button has no accessible name; the menu it opens has "Edit" and "Delete".
 *
 *  - WHY a list is never proof: the backend answers `list` from a one-minute cache that lives in each Lambda container and is cleared
 *    only in the container that handled the write, and the list itself is a secondary-index query. Another container can keep
 *    returning the old list for up to a minute, so "the name is not listed" proves nothing for a minute, and "it is listed" can be
 *    a ghost. A skill's own id is different: `get` reads that one item directly. So a test records the id from the create response
 *    (watchSkillCreate) and proves deletion by id (skillExists), using the list only as a secondary check.
 *
 * The account may hold skills this suite did not create. Nothing here opens, edits or deletes one: every function takes a NAME.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { PREFIX_RE } from '../runId.ts';
import { closeSettings, goToArea, openSettingsSection, settingsDialog } from './nav.ts';

export { closeSettings };

/** The "My Skills" list: one h3 per skill. */
const headings = (page: Page): Locator => settingsDialog(page).locator('h3');
const cardOf = (page: Page, name: string): Locator => headings(page).filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).first().locator('xpath=ancestor::div[.//button][1]');

/** Open Settings on Skills, on the My Skills tab, and wait for the list to arrive and settle. */
export async function openSkills(page: Page): Promise<void> {
  await goToArea(page, 'Customize');
  const dlg = await openSettingsSection(page, 'Skills');
  await expect(dlg.getByRole('heading', { name: 'Skills', level: 2 })).toBeVisible();
  await dlg.getByRole('button', { name: /^My Skills/ }).click();
  let last = '';
  await expect.poll(async () => { const now = (await listSkillNames(page)).join('\n') + '|' + (await dlg.getByRole('button', { name: /^My Skills/ }).innerText()); const stable = now === last; last = now; return stable; }, { timeout: 20_000, intervals: [1200], message: 'the skills list never settled' }).toBe(true);
}

/** Names of the skills in the list (reading only). */
export async function listSkillNames(page: Page): Promise<string[]> {
  return (await headings(page).allInnerTexts()).map((t) => t.trim()).filter(Boolean);
}

/** How long a stale list can last: the backend's per-container list cache (60 s) plus a margin. */
export const LIST_LAG_MS = 75_000;

// ---------------------------------------------------------------------------------------------------- by id

type Proxy = { endpoint?: string | null; body?: { skillsRequest?: { action?: string; data?: any } } };

/** The proxy request body the app sent, decoded (it is base64 or gzip+base64 of JSON, see utils/app/chatProxy.ts). */
export function decodeProxyBody(postData: string | null): Proxy | undefined {
  if (!postData) return undefined;
  try {
    const env = JSON.parse(postData) as { enc?: string; data?: string };
    const raw = Buffer.from(env.data ?? '', 'base64');
    return JSON.parse((env.enc === 'gzip-b64' ? gunzipSync(raw) : raw).toString('utf8')) as Proxy;
  } catch {
    return undefined;
  }
}

/** The app's skills response (some deployments nest it as { body: "<json>" }). */
export function unwrapSkillsResponse(result: any): any {
  return result && typeof result.body === 'string' ? JSON.parse(result.body) : result;
}

export interface SkillCreateWatch {
  /** The id the backend gave the skill, once the create response has been seen. */
  id(): string | undefined;
  /** The endpoint the app sent the request to (needed to talk to the same backend by id). */
  endpoint(): string | null | undefined;
  stop(): void;
}

/** Start BEFORE clicking Create Skill: records the id of the skill with this exact name from the app's own create call. */
export function watchSkillCreate(page: Page, name: string): SkillCreateWatch {
  let id: string | undefined;
  let endpoint: string | null | undefined;
  const onResponse = async (res: import('@playwright/test').Response) => {
    try {
      const req = res.request();
      if (req.method() !== 'POST' || !new URL(res.url()).pathname.endsWith('/api/chat/proxy')) return;
      const sent = decodeProxyBody(req.postData());
      const sr = sent?.body?.skillsRequest;
      if (sr?.action !== 'create' || sr.data?.name !== name) return;
      endpoint = sent?.endpoint;
      const out = unwrapSkillsResponse(await res.json());
      if (out?.success && typeof out.data?.id === 'string') id = out.data.id;
    } catch {
      /* not ours, or not readable: the by-name path still works */
    }
  };
  page.on('response', onResponse);
  return { id: () => id, endpoint: () => endpoint, stop: () => void page.off('response', onResponse) };
}

/** Call the skills backend the way the app does (POST /api/chat/proxy, b64 envelope), with the page's own cookies. */
async function skillsCall(page: Page, endpoint: string | null | undefined, action: string, data: unknown): Promise<any> {
  const payload = JSON.stringify({ endpoint, body: { skillsRequest: { action, data } } });
  const res = await page.request.post('/api/chat/proxy', {
    headers: { 'Content-Type': 'application/json' },
    data: JSON.stringify({ enc: 'b64', data: Buffer.from(payload, 'utf8').toString('base64') }),
    failOnStatusCode: false,
    timeout: 60_000,
  });
  if (!res.ok()) return { success: false, message: `HTTP ${res.status()}` };
  return unwrapSkillsResponse(await res.json());
}

/** Does the skill with this id still exist? Reads the item itself, not the (cached) list. Only our own skills are ever asked about. */
export async function skillExists(page: Page, id: string, endpoint: string | null | undefined): Promise<boolean> {
  const out = await skillsCall(page, endpoint, 'get', { skillId: id });
  if (out?.success === true) return true;
  if (/not found/i.test(String(out?.message ?? ''))) return false;
  throw new Error(`Could not tell whether skill ${id} still exists (${String(out?.message ?? 'no message').slice(0, 120)}).`);
}

/** Delete one of OUR skills by id (the caller got the id from its own create call). */
export async function deleteSkillById(page: Page, id: string, endpoint: string | null | undefined): Promise<void> {
  const out = await skillsCall(page, endpoint, 'delete', { skillId: id });
  if (out?.success !== true && !/not found/i.test(String(out?.message ?? ''))) throw new Error(`Deleting skill ${id} by id failed (${String(out?.message ?? 'no message').slice(0, 120)}).`);
}

/** Wait until the skill is really gone (by id), polling: a read just after a delete may still see the item for a moment. */
export async function waitForSkillGone(page: Page, id: string, endpoint: string | null | undefined, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (await skillExists(page, id, endpoint)) {
    if (Date.now() > deadline) throw new Error(`The skill ${id} still exists ${timeoutMs / 1000}s after it was deleted (checked by id, not by the list).`);
    await page.waitForTimeout(2_000);
  }
}

/**
 * Wait out the list cache, looking for copies of `name`, and return how many are listed when it ends or as soon as one appears.
 * Used when the id is unknown (the create response was not seen): a single empty read must not be taken as "nothing was created".
 */
export async function listedWithinLag(page: Page, name: string, lagMs = LIST_LAG_MS): Promise<number> {
  const deadline = Date.now() + lagMs;
  for (;;) {
    const refresh = settingsDialog(page).getByRole('button', { name: 'Refresh', exact: true });
    if (await refresh.isVisible().catch(() => false)) await refresh.click().catch(() => undefined);
    await page.waitForTimeout(2_500);
    const copies = (await listSkillNames(page)).filter((n) => n === name).length;
    if (copies > 0 || Date.now() > deadline) return copies;
  }
}

/** Create a skill with this name and description, and wait for the form to close. It may take a few seconds to appear in the list. */
export async function createSkill(page: Page, s: { name: string; description: string }): Promise<void> {
  const dlg = settingsDialog(page);
  // A failed create raises a native alert; Playwright would dismiss it silently, so keep what it said for the error.
  const alerts: string[] = [];
  const onDialog = async (d: { message(): string; dismiss(): Promise<void> }) => {
    alerts.push(d.message());
    await d.dismiss();
  };
  page.on('dialog', onDialog);
  try {
    await createSkillForm(page, dlg, s, alerts);
  } finally {
    page.off('dialog', onDialog);
  }
}

async function createSkillForm(_page: Page, dlg: Locator, s: { name: string; description: string }, alerts: string[]): Promise<void> {
  await dlg.getByRole('button', { name: 'New Skill' }).click();
  const form = dlg.getByRole('heading', { name: 'Create New Skill' });
  await expect(form).toBeVisible();
  await dlg.getByRole('textbox', { name: 'Skill name' }).fill(s.name);
  await dlg.getByRole('textbox', { name: 'Brief description of what this skill does' }).fill(s.description);
  await dlg.getByRole('button', { name: 'Create Skill' }).click();
  await expect(form, `the New Skill form did not close after Create Skill${alerts.length ? ` (the app said: "${alerts[0].slice(0, 120)}")` : ''}`).toBeHidden({ timeout: 30_000 });
}

/**
 * Wait, refreshing, until `predicate` holds for the skill names. Reopens the section on each lap, because a plain re-read of the
 * same page can keep showing the old list.
 */
export async function waitForSkillNames(page: Page, predicate: (names: string[]) => boolean, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let names: string[] = [];
  for (;;) {
    const refresh = settingsDialog(page).getByRole('button', { name: 'Refresh', exact: true });
    if (await refresh.isVisible().catch(() => false)) await refresh.click().catch(() => undefined);
    await page.waitForTimeout(2_500);
    names = await listSkillNames(page);
    if (predicate(names)) return;
    if (Date.now() > deadline) break;
  }
  throw new Error(`${what} (still not true after ${timeoutMs / 1000}s; the list was: ${JSON.stringify(names.slice(0, 5))}${names.length > 5 ? ' ...' : ''})`);
}

/**
 * Delete the skill called exactly `name`. Confirms the native dialog only if its message names that skill. A name that starts with a run
 * prefix may be listed more than once (a retried test creates it again): every copy is ours, so one is deleted per call; any other name
 * must be listed exactly once.
 */
export async function deleteSkill(page: Page, name: string): Promise<void> {
  const copies = (await listSkillNames(page)).filter((n) => n === name).length;
  if (copies < 1) throw new Error(`Expected a skill named "${name}", found none. Nothing was deleted.`);
  if (copies > 1 && !PREFIX_RE.test(name)) throw new Error(`Expected exactly one skill named "${name}", found ${copies}. Nothing was deleted.`);

  const seen: { confirm?: string; alert?: string } = {};
  const onDialog = async (d: { type(): string; message(): string; accept(): Promise<void>; dismiss(): Promise<void> }) => {
    if (d.type() === 'confirm') {
      seen.confirm = d.message();
      if (d.message().includes(`"${name}"`)) await d.accept();
      else await d.dismiss();
    } else {
      seen.alert = d.message();
      await d.accept();
    }
  };
  page.on('dialog', onDialog);
  try {
    const card = cardOf(page, name);
    const menu = card.getByRole('button').first();
    await menu.scrollIntoViewIfNeeded();
    // The card's buttons take clicks only after the pointer has entered it: approach the way a person does.
    const at = await menu.boundingBox();
    if (!at) throw new Error(`The menu button of the skill "${name}" has no position.`);
    await page.mouse.move(at.x - 200, at.y + at.height / 2, { steps: 5 });
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 6 });
    await menu.click({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
    await expect.poll(() => seen.confirm ?? seen.alert ?? '', { timeout: 10_000, message: 'no delete confirmation appeared' }).not.toBe('');
    await page.waitForTimeout(500);
  } finally {
    page.off('dialog', onDialog);
  }
  if (!seen.confirm?.includes(`"${name}"`)) throw new Error(`The delete confirmation did not name "${name}" (it said: ${String(seen.confirm ?? seen.alert).slice(0, 120)}). It was dismissed and nothing was deleted.`);
  if (seen.alert) throw new Error(`Deleting "${name}" raised the alert "${seen.alert}".`);
  await waitForSkillNames(page, (names) => names.filter((n) => n === name).length === copies - 1, `a copy of the skill "${name}" is still listed after deleting it`);
}
