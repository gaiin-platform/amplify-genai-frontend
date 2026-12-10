import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for the IndexedDB-backed storage helpers.
const store = vi.hoisted(() => new Map<string, string>());
vi.mock('@/utils/app/storage', () => ({
  storageGet: vi.fn(async (key: string) => (store.has(key) ? store.get(key)! : null)),
  storageSet: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
  storageRemove: vi.fn(async (key: string) => {
    store.delete(key);
  }),
  storageKeys: vi.fn(async (prefix: string) => Array.from(store.keys()).filter((k) => k.startsWith(prefix))),
}));

import {
  clearAllDrafts,
  clearDraftsBeforeSignOut,
  COMPOSER_DRAFT_PREFIX,
  DRAFT_MAX_AGE_MS,
  draftKey,
  hashUserEmail,
  loadDraft,
  MAX_DRAFT_CHARS,
  MAX_DRAFTS_PER_USER,
  NEW_CHAT_SLOT,
  pruneDrafts,
  resumeDraftSaves,
  saveDraft,
} from '@/utils/app/composerDrafts';
import * as storage from '@/utils/app/storage';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

beforeEach(() => {
  store.clear();
  resumeDraftSaves();
  vi.restoreAllMocks();
});

describe('hashUserEmail / draftKey', () => {
  it('is stable, case- and whitespace-insensitive, and differs per user', async () => {
    const a = await hashUserEmail('Alice@Example.com');
    expect(a).toBeTruthy();
    expect(await hashUserEmail('  alice@example.com ')).toBe(a);
    expect(await hashUserEmail('bob@example.com')).not.toBe(a);
  });

  it('has no hash for a missing e-mail, so nothing is stored under a shared key', async () => {
    expect(await hashUserEmail(undefined)).toBeNull();
    expect(await hashUserEmail(null)).toBeNull();
    expect(await hashUserEmail('   ')).toBeNull();
  });

  it('never puts the e-mail itself in the key', async () => {
    const hash = (await hashUserEmail('alice@example.com'))!;
    expect(hash).not.toContain('alice');
    expect(hash).not.toContain(':');
  });

  it('builds composerDraft:<userHash>:<slot> keys', () => {
    expect(draftKey('abc', 'conv-1')).toBe('composerDraft:abc:conv-1');
    expect(draftKey('abc', NEW_CHAT_SLOT)).toBe('composerDraft:abc:new-chat');
    expect(COMPOSER_DRAFT_PREFIX).toBe('composerDraft:');
  });
});

describe('saveDraft / loadDraft', () => {
  it('stores {v:1,text,updatedAt} JSON and reads it back', async () => {
    expect(await saveDraft('u1', 'c1', 'hello **world**', NOW)).toBe('saved');
    expect(JSON.parse(store.get('composerDraft:u1:c1')!)).toEqual({ v: 1, text: 'hello **world**', updatedAt: NOW });
    expect(await loadDraft('u1', 'c1')).toEqual({ text: 'hello **world**', updatedAt: NOW });
  });

  it('keeps code fences and markup characters verbatim (plain text, no HTML handling)', async () => {
    const text = 'see:\n```\n<img src=x onerror=alert(1)>\n```';
    await saveDraft('u1', 'c1', text);
    expect((await loadDraft('u1', 'c1'))!.text).toBe(text);
  });

  it('keeps users separate, and slots separate', async () => {
    await saveDraft('u1', 'c1', 'mine');
    await saveDraft('u2', 'c1', 'theirs');
    await saveDraft('u1', NEW_CHAT_SLOT, 'new chat');
    expect((await loadDraft('u1', 'c1'))!.text).toBe('mine');
    expect((await loadDraft('u2', 'c1'))!.text).toBe('theirs');
    expect((await loadDraft('u1', NEW_CHAT_SLOT))!.text).toBe('new chat');
    expect(await loadDraft('u3', 'c1')).toBeNull();
  });

  it('deletes the draft for empty or whitespace-only text', async () => {
    await saveDraft('u1', 'c1', 'something');
    expect(await saveDraft('u1', 'c1', '  \n ')).toBe('deleted');
    expect(store.has('composerDraft:u1:c1')).toBe(false);
  });

  it('skips text over the cap, with a warning, and keeps the previous value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await saveDraft('u1', 'c1', 'previous', NOW);
    expect(await saveDraft('u1', 'c1', 'x'.repeat(MAX_DRAFT_CHARS + 1), NOW + 1)).toBe('skipped');
    expect(warn).toHaveBeenCalled();
    expect(await loadDraft('u1', 'c1')).toEqual({ text: 'previous', updatedAt: NOW });
  });

  it('saves text of exactly the cap', async () => {
    expect(await saveDraft('u1', 'c1', 'x'.repeat(MAX_DRAFT_CHARS))).toBe('saved');
  });

  it.each([
    ['not JSON', '{oops'],
    ['wrong version', JSON.stringify({ v: 2, text: 'a', updatedAt: 1 })],
    ['text not a string', JSON.stringify({ v: 1, text: 5, updatedAt: 1 })],
    ['no timestamp', JSON.stringify({ v: 1, text: 'a' })],
    ['JSON null', 'null'],
  ])('tolerates an unreadable stored value (%s) and drops it', async (_label, raw) => {
    store.set('composerDraft:u1:c1', raw);
    expect(await loadDraft('u1', 'c1')).toBeNull();
    expect(store.has('composerDraft:u1:c1')).toBe(false);
  });

  it('does not throw when storage fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(storage.storageGet).mockRejectedValueOnce(new Error('boom'));
    expect(await loadDraft('u1', 'c1')).toBeNull();
    vi.mocked(storage.storageSet).mockRejectedValueOnce(new Error('quota'));
    expect(await saveDraft('u1', 'c1', 'text')).toBe('skipped');
  });
});

describe('pruneDrafts', () => {
  const put = (user: string, slot: string, updatedAt: number) =>
    store.set(draftKey(user, slot), JSON.stringify({ v: 1, text: `t-${slot}`, updatedAt }));

  it('removes drafts older than 30 days and keeps newer ones', async () => {
    put('u1', 'old', NOW - DRAFT_MAX_AGE_MS - 1);
    put('u1', 'edge', NOW - DRAFT_MAX_AGE_MS);
    put('u1', 'fresh', NOW - DAY);
    expect(await pruneDrafts('u1', NOW)).toBe(1);
    expect(store.has(draftKey('u1', 'old'))).toBe(false);
    expect(store.has(draftKey('u1', 'edge'))).toBe(true);
    expect(store.has(draftKey('u1', 'fresh'))).toBe(true);
  });

  it('keeps only the newest MAX_DRAFTS_PER_USER drafts', async () => {
    for (let i = 0; i < MAX_DRAFTS_PER_USER + 5; i++) put('u1', `c${i}`, NOW - i * 1000);
    expect(await pruneDrafts('u1', NOW)).toBe(5);
    const remaining = Array.from(store.keys());
    expect(remaining).toHaveLength(MAX_DRAFTS_PER_USER);
    // the five oldest (highest i) are the ones dropped
    for (let i = MAX_DRAFTS_PER_USER; i < MAX_DRAFTS_PER_USER + 5; i++) {
      expect(store.has(draftKey('u1', `c${i}`))).toBe(false);
    }
    expect(store.has(draftKey('u1', 'c0'))).toBe(true);
  });

  it('removes unreadable drafts', async () => {
    store.set(draftKey('u1', 'bad'), '{nope');
    put('u1', 'good', NOW);
    await pruneDrafts('u1', NOW);
    expect(Array.from(store.keys())).toEqual([draftKey('u1', 'good')]);
  });

  it("never touches another user's drafts or unrelated keys", async () => {
    put('u2', 'ancient', NOW - 100 * DAY);
    for (let i = 0; i < MAX_DRAFTS_PER_USER + 3; i++) put('u2', `c${i}`, NOW - i);
    store.set('pendingConversationUpload:x', 'keep');
    put('u1', 'old', NOW - 100 * DAY);
    const before = Array.from(store.keys()).filter((k) => !k.startsWith('composerDraft:u1:')).sort();
    await pruneDrafts('u1', NOW);
    expect(Array.from(store.keys()).sort()).toEqual(before);
  });

  it('does not match a different user whose hash starts with the same characters', async () => {
    put('ab', 'old', NOW - 100 * DAY);
    put('abc', 'old', NOW - 100 * DAY);
    await pruneDrafts('ab', NOW);
    expect(store.has(draftKey('ab', 'old'))).toBe(false);
    expect(store.has(draftKey('abc', 'old'))).toBe(true);
  });
});

describe('sign-out clearing', () => {
  it("clearAllDrafts deletes every draft of that user and no one else's", async () => {
    await saveDraft('u1', 'c1', 'a');
    await saveDraft('u1', NEW_CHAT_SLOT, 'b');
    await saveDraft('u2', 'c1', 'c');
    await clearAllDrafts('u1');
    expect(Array.from(store.keys())).toEqual([draftKey('u2', 'c1')]);
  });

  it('clearDraftsBeforeSignOut removes the signed-in user drafts (found through the e-mail)', async () => {
    const mine = (await hashUserEmail('Alice@example.com'))!;
    const other = (await hashUserEmail('bob@example.com'))!;
    await saveDraft(mine, 'c1', 'a');
    await saveDraft(mine, NEW_CHAT_SLOT, 'b');
    await saveDraft(other, 'c1', 'c');
    await clearDraftsBeforeSignOut('alice@example.com');
    expect(Array.from(store.keys())).toEqual([draftKey(other, 'c1')]);
  });

  it('stops later saves, so the unload flush cannot bring a draft back', async () => {
    const mine = (await hashUserEmail('alice@example.com'))!;
    await clearDraftsBeforeSignOut('alice@example.com');
    expect(await saveDraft(mine, 'c1', 'typed just before logging out')).toBe('skipped');
    expect(store.size).toBe(0);
  });

  it('does nothing without an e-mail', async () => {
    await saveDraft('u1', 'c1', 'a');
    await clearDraftsBeforeSignOut(undefined);
    expect(store.size).toBe(1);
  });

  it('never throws and gives up after the timeout when storage fails or hangs', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(storage.storageKeys).mockRejectedValueOnce(new Error('idb down'));
    await expect(clearDraftsBeforeSignOut('alice@example.com')).resolves.toBeUndefined();

    vi.mocked(storage.storageKeys).mockImplementationOnce(() => new Promise<string[]>(() => undefined));
    const started = Date.now();
    await expect(clearDraftsBeforeSignOut('alice@example.com', 30)).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
