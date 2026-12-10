/**
 * Unsent prompt text ("drafts") for the new-UI composers.
 *
 * One draft per conversation id, plus the fixed NEW_CHAT_SLOT shared by the
 * new-chat box (a blank chat gets a fresh id on every load, so a per-blank-chat
 * key would never be found again after a refresh).
 *
 * Stored through the shared storage helpers (IndexedDB, localStorage fallback)
 * under `composerDraft:<userHash>:<slot>`. The hash is derived from the signed-in
 * user's e-mail so another user of the same browser never sees the draft. Only
 * plain text / markdown is stored, never HTML.
 *
 * This module is React-free so the key, size, pruning and sign-out rules are
 * unit-testable.
 */
import { storageGet, storageKeys, storageRemove, storageSet } from '@/utils/app/storage';

export const COMPOSER_DRAFT_PREFIX = 'composerDraft:';
/** Slot used by the new-chat box. */
export const NEW_CHAT_SLOT = 'new-chat';
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_DRAFTS_PER_USER = 50;
export const MAX_DRAFT_CHARS = 200_000;
/** Longest a sign-out waits for the drafts to be deleted. */
export const SIGN_OUT_CLEAR_TIMEOUT_MS = 1500;

interface StoredDraft {
  v: 1;
  text: string;
  updatedAt: number;
}

export interface ComposerDraft {
  text: string;
  updatedAt: number;
}

/** Set once an explicit sign-out starts: the page is about to unload, and its flush must not re-save. */
let savesSuspended = false;

const userPrefix = (userHash: string) => `${COMPOSER_DRAFT_PREFIX}${userHash}:`;

export const draftKey = (userHash: string, slot: string) => userPrefix(userHash) + slot;

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** FNV-1a, only used where crypto.subtle is missing (e.g. a non-secure http origin). */
const fallbackHash = (input: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'f' + h.toString(16).padStart(8, '0');
};

/**
 * Stable per-user key part: SHA-256 of the lower-cased e-mail, hex, truncated.
 * Returns null when there is no e-mail yet, so nothing is ever stored under a shared key.
 */
export const hashUserEmail = async (email: string | null | undefined): Promise<string | null> => {
  const normalized = email?.trim().toLowerCase();
  if (!normalized) return null;
  try {
    const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
    if (subtle) {
      const digest = await subtle.digest('SHA-256', new TextEncoder().encode(normalized));
      return toHex(new Uint8Array(digest)).slice(0, 32);
    }
  } catch {
    // fall through to the non-cryptographic hash
  }
  return fallbackHash(normalized);
};

const parseDraft = (raw: string | null): ComposerDraft | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDraft> | null;
    if (!parsed || parsed.v !== 1 || typeof parsed.text !== 'string' || typeof parsed.updatedAt !== 'number') return null;
    return { text: parsed.text, updatedAt: parsed.updatedAt };
  } catch {
    return null;
  }
};

export const deleteDraft = async (userHash: string, slot: string): Promise<void> => {
  try {
    await storageRemove(draftKey(userHash, slot));
  } catch (e) {
    console.warn('Could not delete composer draft', e);
  }
};

/** Stored draft for a slot, or null (missing, unreadable or malformed — a bad value is dropped). */
export const loadDraft = async (userHash: string, slot: string): Promise<ComposerDraft | null> => {
  try {
    const key = draftKey(userHash, slot);
    const raw = await storageGet(key);
    const draft = parseDraft(raw);
    if (raw && !draft) await deleteDraft(userHash, slot);
    return draft;
  } catch (e) {
    console.warn('Could not read composer draft', e);
    return null;
  }
};

/**
 * Save the text for a slot. Empty / whitespace-only text deletes the draft.
 * Text over MAX_DRAFT_CHARS is not saved and the previously stored value is kept.
 */
export const saveDraft = async (
  userHash: string,
  slot: string,
  text: string,
  now: number = Date.now(),
): Promise<'saved' | 'deleted' | 'skipped'> => {
  if (savesSuspended) return 'skipped';
  if (!text.trim()) {
    await deleteDraft(userHash, slot);
    return 'deleted';
  }
  if (text.length > MAX_DRAFT_CHARS) {
    console.warn(`Composer draft not saved: ${text.length} characters exceeds the ${MAX_DRAFT_CHARS} limit`);
    return 'skipped';
  }
  try {
    const value: StoredDraft = { v: 1, text, updatedAt: now };
    await storageSet(draftKey(userHash, slot), JSON.stringify(value));
    return 'saved';
  } catch (e) {
    console.warn('Could not save composer draft', e);
    return 'skipped';
  }
};

/**
 * Remove this user's drafts that are older than DRAFT_MAX_AGE_MS or unreadable, then keep only
 * the MAX_DRAFTS_PER_USER most recently updated. Other users' keys are never touched.
 * Returns how many drafts were removed.
 */
export const pruneDrafts = async (userHash: string, now: number = Date.now()): Promise<number> => {
  let removed = 0;
  try {
    const keys = await storageKeys(userPrefix(userHash));
    const kept: { key: string; updatedAt: number }[] = [];
    for (const key of keys) {
      const draft = parseDraft(await storageGet(key));
      if (!draft || now - draft.updatedAt > DRAFT_MAX_AGE_MS) {
        await storageRemove(key);
        removed++;
      } else {
        kept.push({ key, updatedAt: draft.updatedAt });
      }
    }
    kept.sort((a, b) => b.updatedAt - a.updatedAt);
    for (const { key } of kept.slice(MAX_DRAFTS_PER_USER)) {
      await storageRemove(key);
      removed++;
    }
  } catch (e) {
    console.warn('Could not prune composer drafts', e);
  }
  return removed;
};

const prunedUsers = new Set<string>();

/** pruneDrafts, at most once per user per page load. */
export const pruneDraftsOnce = (userHash: string): void => {
  if (prunedUsers.has(userHash)) return;
  prunedUsers.add(userHash);
  void pruneDrafts(userHash);
};

/** Delete every draft belonging to one user. */
/** Test hook: lets saves run again after clearDraftsBeforeSignOut. */
export const resumeDraftSaves = () => {
  savesSuspended = false;
};

export const clearAllDrafts = async (userHash: string): Promise<void> => {
  const keys = await storageKeys(userPrefix(userHash));
  await Promise.all(keys.map((key) => storageRemove(key)));
};

/**
 * Privacy step for the explicit "Log out" buttons: delete the user's drafts before signing out.
 * Waits at most `timeoutMs` and never throws, so a storage problem cannot block the sign-out.
 * (Not used for inactivity or session-expiry sign-outs, so a timeout never costs a long prompt.)
 */
export const clearDraftsBeforeSignOut = async (
  email: string | null | undefined,
  timeoutMs: number = SIGN_OUT_CLEAR_TIMEOUT_MS,
): Promise<void> => {
  savesSuspended = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async () => {
      const userHash = await hashUserEmail(email);
      if (userHash) await clearAllDrafts(userHash);
    })();
    work.catch(() => undefined);
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch (e) {
    console.warn('Could not clear composer drafts before sign-out', e);
  } finally {
    if (timer) clearTimeout(timer);
  }
};
