// @vitest-environment jsdom
/**
 * useComposerDraft + RichComposer: the unsent text survives remounting (switching chats,
 * refresh), is saved debounced and flushed on unmount / tab hidden / page unload, is removed
 * by a send or by emptying the box, and is kept per user and per slot.
 *
 * Storage is an in-memory fake; jsdom has no innerText (getValue relies on it), so a minimal
 * stand-in is installed. Only setTimeout/clearTimeout are faked so promises still settle.
 */
import React, { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

const store = vi.hoisted(() => new Map<string, string>());
const gate = vi.hoisted(() => ({ wait: null as Promise<void> | null }));
vi.mock('@/utils/app/storage', () => ({
  storageGet: vi.fn(async (key: string) => {
    if (gate.wait) await gate.wait;
    return store.has(key) ? store.get(key)! : null;
  }),
  storageSet: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
  storageRemove: vi.fn(async (key: string) => {
    store.delete(key);
  }),
  storageKeys: vi.fn(async (prefix: string) => Array.from(store.keys()).filter((k) => k.startsWith(prefix))),
}));

const session = vi.hoisted(() => ({ email: 'alice@example.com' as string | null }));
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: session.email ? { user: { email: session.email } } : null }),
}));

import { RichComposer, type RichComposerHandle } from '@/components/NewUI/shared/RichComposer';
import { DRAFT_SAVE_DEBOUNCE_MS, useComposerDraft } from '@/components/NewUI/shared/useComposerDraft';
import { draftKey, hashUserEmail, MAX_DRAFT_CHARS, NEW_CHAT_SLOT } from '@/utils/app/composerDrafts';
import * as storage from '@/utils/app/storage';
import { hasUserInteracted, markUserInteraction, resetUserInteraction } from '@/components/NewUI/shared/lastViewedChat';

const realSetTimeout = globalThis.setTimeout;

const textOf = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeName === 'BR') return '\n';
  return Array.from(node.childNodes).map(textOf).join('');
};

// Mirrors how NewHome / ConversationComposer wire the hook: onChange forwards, a successful
// send clears the composer and then discards the draft.
let handle: RichComposerHandle;
let draftControls: ReturnType<typeof useComposerDraft>;
const Harness = ({ slot }: { slot: string | undefined }) => {
  const ref = useRef<RichComposerHandle>(null);
  const draft = useComposerDraft(ref, slot);
  draftControls = draft;
  return (
    <RichComposer
      ref={(h) => {
        (ref as React.MutableRefObject<RichComposerHandle | null>).current = h;
        if (h) handle = h;
      }}
      onSend={() => {
        ref.current?.clear();
        draft.discard();
      }}
      onChange={(value) => {
        draft.onChange();
        if (value.trim().length > 0) markUserInteraction(); // as NewHome / ConversationComposer do
      }}
    />
  );
};

let host: HTMLElement;
let root: Root;
const editor = () => host.querySelector('[role="textbox"]') as HTMLElement;

const settle = () =>
  act(async () => {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 20));
  });
const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle();
};
const mount = async (slot: string | null = 'conv-1') => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<Harness slot={slot ?? undefined} />);
  });
  await settle();
};
const unmount = async () => {
  await act(async () => {
    root.unmount();
  });
  await settle();
  host.remove();
};
const type = async (text: string) => {
  await act(async () => {
    editor().textContent = text;
    editor().dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const seed = async (email: string, slot: string, text: string, updatedAt = 1000) => {
  const hash = (await hashUserEmail(email))!;
  store.set(draftKey(hash, slot), JSON.stringify({ v: 1, text, updatedAt }));
  return draftKey(hash, slot);
};
const keyFor = async (email: string, slot: string) => draftKey((await hashUserEmail(email))!, slot);
const stored = (key: string) => {
  const raw = store.get(key);
  return raw === undefined ? undefined : (JSON.parse(raw) as { v: number; text: string; updatedAt: number });
};
const setVisibility = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return textOf(this);
    },
  });
  store.clear();
  gate.wait = null;
  resetUserInteraction();
  session.email = 'alice@example.com';
  vi.mocked(storage.storageSet).mockClear();
  vi.mocked(storage.storageRemove).mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  document.body.innerHTML = '';
  delete (HTMLElement.prototype as any).innerText;
  delete (document as any).visibilityState;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('restore', () => {
  it('puts the stored draft back into an empty composer on mount', async () => {
    await seed('alice@example.com', 'conv-1', 'half-written prompt\nsecond line');
    await mount('conv-1');
    expect(handle.getValue()).toBe('half-written prompt\nsecond line');
    expect(host.textContent).not.toContain('Ask anything'); // has-content state updated
  });

  it('restoring a draft does not count as the user typing (so the last-chat restore still runs)', async () => {
    await seed('alice@example.com', NEW_CHAT_SLOT, 'draft left in the new-chat box');
    await mount(NEW_CHAT_SLOT);
    expect(handle.getValue()).toBe('draft left in the new-chat box');
    expect(hasUserInteracted()).toBe(false);
  });

  it('typing after a restore does count as the user typing', async () => {
    await seed('alice@example.com', NEW_CHAT_SLOT, 'draft left in the new-chat box');
    await mount(NEW_CHAT_SLOT);
    await type('more');
    expect(hasUserInteracted()).toBe(true);
  });

  it('restores a ``` section as a real code block', async () => {
    await seed('alice@example.com', 'conv-1', 'look:\n```\nlet x = 1;\n```\nthanks');
    await mount('conv-1');
    expect(editor().querySelectorAll('.rich-code-block')).toHaveLength(1);
    expect(handle.getValue()).toBe('look:\n```\nlet x = 1;\n```\nthanks');
  });

  it('restores markup as inert text, never as HTML', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    await seed('alice@example.com', 'conv-1', evil);
    await mount('conv-1');
    expect(editor().querySelector('img')).toBeNull();
    expect(editor().textContent).toBe(evil);
  });

  it('does not clobber text typed before the stored draft arrived', async () => {
    await seed('alice@example.com', 'conv-1', 'old draft');
    let release!: () => void;
    gate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mount('conv-1');
    await type('typed right away');
    release();
    await settle();
    expect(handle.getValue()).toBe('typed right away');
  });

  it('does not restore over a composer the user already emptied again', async () => {
    await seed('alice@example.com', 'conv-1', 'old draft');
    let release!: () => void;
    gate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mount('conv-1');
    await type('oops');
    await type('');
    release();
    await settle();
    expect(handle.getValue()).toBe('');
  });

  it('does not clobber text already in the composer even if no input event ran', async () => {
    await seed('alice@example.com', 'conv-1', 'old draft');
    let release!: () => void;
    gate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mount('conv-1');
    editor().textContent = 'already here';
    release();
    await settle();
    expect(handle.getValue()).toBe('already here');
  });

  it('does not save the restored text again (no write until the user edits)', async () => {
    const key = await seed('alice@example.com', 'conv-1', 'old draft', 1234);
    await mount('conv-1');
    await advance(DRAFT_SAVE_DEBOUNCE_MS * 3);
    await unmount();
    expect(stored(key)).toEqual({ v: 1, text: 'old draft', updatedAt: 1234 });
    expect(storage.storageSet).not.toHaveBeenCalled();
  });

  it('restores only the matching slot', async () => {
    await seed('alice@example.com', 'conv-2', 'for chat two');
    await seed('alice@example.com', NEW_CHAT_SLOT, 'for the new chat box');
    await mount('conv-1');
    expect(handle.getValue()).toBe('');
    await unmount();
    await mount(NEW_CHAT_SLOT);
    expect(handle.getValue()).toBe('for the new chat box');
  });

  it("never shows another user's draft", async () => {
    await seed('bob@example.com', 'conv-1', "bob's secret draft");
    await mount('conv-1');
    expect(handle.getValue()).toBe('');
  });

  it('does nothing while the user (or slot) is unknown, and never writes under a shared key', async () => {
    session.email = null;
    await mount('conv-1');
    await type('typed while signed out');
    await advance(DRAFT_SAVE_DEBOUNCE_MS * 2);
    await unmount();
    expect(store.size).toBe(0);

    session.email = 'alice@example.com';
    await mount(null);
    await type('no slot yet');
    await advance(DRAFT_SAVE_DEBOUNCE_MS * 2);
    await unmount();
    expect(store.size).toBe(0);
  });
});

describe('save', () => {
  it('writes after the debounce, not before', async () => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await type('hello');
    await advance(DRAFT_SAVE_DEBOUNCE_MS - 1);
    expect(stored(key)).toBeUndefined();
    await advance(1);
    expect(stored(key)).toMatchObject({ v: 1, text: 'hello' });
    expect(typeof stored(key)!.updatedAt).toBe('number');
  });

  it('coalesces rapid edits into one write of the latest text', async () => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await type('a');
    await advance(300);
    await type('ab');
    await advance(300);
    expect(storage.storageSet).not.toHaveBeenCalled();
    await advance(100);
    expect(storage.storageSet).toHaveBeenCalledTimes(1);
    expect(stored(key)!.text).toBe('ab');
  });

  it('stores code fences as markdown with ``` markers (plain text, never HTML)', async () => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await act(async () => {
      handle.setText('intro\n```\ncode <b>here</b>\n```');
    });
    await advance(DRAFT_SAVE_DEBOUNCE_MS);
    const text = stored(key)!.text;
    expect(text).toBe('intro\n```\ncode <b>here</b>\n```');
    expect(text).not.toContain('rich-code-block');
  });

  it('flushes a pending save when the composer unmounts (switching chats)', async () => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await type('typed just before switching');
    await unmount();
    expect(stored(key)!.text).toBe('typed just before switching');
    // ...and it comes back when the chat is opened again
    await mount('conv-1');
    expect(handle.getValue()).toBe('typed just before switching');
  });

  it('does not write on unmount when the user changed nothing', async () => {
    await mount('conv-1');
    await unmount();
    expect(storage.storageSet).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('flushes when the tab becomes hidden, but not when it becomes visible', async () => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await type('before hiding');
    await act(async () => setVisibility('visible'));
    await settle();
    expect(stored(key)).toBeUndefined();
    await act(async () => setVisibility('hidden'));
    await settle();
    expect(stored(key)!.text).toBe('before hiding');
  });

  it.each(['pagehide', 'beforeunload'])('flushes on %s', async (eventName) => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await type('about to refresh');
    await act(async () => {
      window.dispatchEvent(new Event(eventName));
    });
    await settle();
    expect(stored(key)!.text).toBe('about to refresh');
  });

  it('removes its page listeners on unmount', async () => {
    const winRemove = vi.spyOn(window, 'removeEventListener');
    const docRemove = vi.spyOn(document, 'removeEventListener');
    await mount('conv-1');
    await unmount();
    const removed = (spy: typeof winRemove) => spy.mock.calls.map(([type]) => type);
    expect(removed(winRemove)).toEqual(expect.arrayContaining(['pagehide', 'beforeunload']));
    expect(removed(docRemove)).toContain('visibilitychange');
  });

  it('keeps users apart: the same chat id under another account is a different draft', async () => {
    await mount('conv-1');
    await type('alice text');
    await unmount();
    session.email = 'bob@example.com';
    await mount('conv-1');
    expect(handle.getValue()).toBe('');
    await type('bob text');
    await unmount();
    expect(stored(await keyFor('alice@example.com', 'conv-1'))!.text).toBe('alice text');
    expect(stored(await keyFor('bob@example.com', 'conv-1'))!.text).toBe('bob text');
  });

  it('does not save text over the size cap and keeps the previous draft', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const key = await seed('alice@example.com', 'conv-1', 'earlier version', 5);
    await mount('conv-1');
    await type('y'.repeat(MAX_DRAFT_CHARS + 1));
    await advance(DRAFT_SAVE_DEBOUNCE_MS);
    expect(stored(key)).toEqual({ v: 1, text: 'earlier version', updatedAt: 5 });
    expect(warn).toHaveBeenCalled();
  });
});

describe('clear', () => {
  it('deleting all the text removes the draft', async () => {
    const key = await seed('alice@example.com', 'conv-1', 'to be erased');
    await mount('conv-1');
    await type('');
    await advance(DRAFT_SAVE_DEBOUNCE_MS);
    expect(store.has(key)).toBe(false);
  });

  it('whitespace-only text removes the draft too', async () => {
    const key = await seed('alice@example.com', 'conv-1', 'to be erased');
    await mount('conv-1');
    await type('   ');
    await advance(DRAFT_SAVE_DEBOUNCE_MS);
    expect(store.has(key)).toBe(false);
  });

  it('a send deletes the draft at once and a pending save cannot bring it back', async () => {
    await mount('conv-1');
    const key = await keyFor('alice@example.com', 'conv-1');
    await type('first part');
    await advance(DRAFT_SAVE_DEBOUNCE_MS);
    expect(stored(key)!.text).toBe('first part');
    await type('first part, more');
    await act(async () => {
      // The path the composers take after a successful send.
      handle.clear();
      draftControls.discard();
    });
    await settle();
    expect(store.has(key)).toBe(false);
    await advance(DRAFT_SAVE_DEBOUNCE_MS * 2);
    await unmount();
    expect(store.has(key)).toBe(false);
  });

  it('the new-chat slot is cleared by a send without touching chat drafts', async () => {
    const chatKey = await seed('alice@example.com', 'conv-1', 'chat draft');
    const newKey = await seed('alice@example.com', NEW_CHAT_SLOT, 'new chat draft');
    await mount(NEW_CHAT_SLOT);
    expect(handle.getValue()).toBe('new chat draft');
    await act(async () => {
      handle.clear();
      draftControls.discard();
    });
    await settle();
    expect(store.has(newKey)).toBe(false);
    expect(store.has(chatKey)).toBe(true);
  });
});

describe('housekeeping on load', () => {
  it("prunes this user's expired drafts once the user is known", async () => {
    session.email = 'prune-test@example.com';
    const old = await seed('prune-test@example.com', 'old-chat', 'ancient', Date.now() - 31 * 24 * 60 * 60 * 1000);
    const fresh = await seed('prune-test@example.com', 'fresh-chat', 'recent', Date.now() - 1000);
    const others = await seed('bob@example.com', 'old-chat', 'bob ancient', 1);
    await mount('some-chat');
    expect(store.has(old)).toBe(false);
    expect(store.has(fresh)).toBe(true);
    expect(store.has(others)).toBe(true);
  });
});
