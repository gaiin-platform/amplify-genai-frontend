/**
 * useComposerDraft — keeps the unsent text of a RichComposer so it survives switching chats,
 * opening another page and refreshing.
 *
 * The composer stays uncontrolled; this hook only
 *   - restores the stored draft into it once, if the user has not typed yet,
 *   - saves its markdown (debounced) after the user changes it,
 *   - flushes a pending save when the composer unmounts, the tab is hidden or the page unloads,
 *   - deletes the draft when it becomes empty or when `discard()` is called after a send.
 *
 * Nothing is read or written until the signed-in user's e-mail is known, so a draft is never
 * stored under a shared key. See utils/app/composerDrafts.ts for the storage rules.
 */
import { useSession } from 'next-auth/react';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  deleteDraft,
  hashUserEmail,
  loadDraft,
  pruneDraftsOnce,
  saveDraft,
} from '@/utils/app/composerDrafts';

import type { RichComposerHandle } from './RichComposer';
import { runAsRestore } from './lastViewedChat';

export const DRAFT_SAVE_DEBOUNCE_MS = 400;

// useLayoutEffect warns during server rendering; the unmount flush below needs it on the client.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface ComposerDraftControls {
  /** Call from the composer's onChange. Ignored while the hook is restoring a draft. */
  onChange: () => void;
  /** Call once a send has gone through: drops the stored draft and any pending save. */
  discard: () => void;
}

/**
 * @param composerRef the RichComposer to keep a draft for
 * @param slot conversation id, or NEW_CHAT_SLOT for the new-chat box; nothing happens while undefined
 */
export const useComposerDraft = (
  composerRef: RefObject<RichComposerHandle>,
  slot: string | undefined,
): ComposerDraftControls => {
  const { data: session } = useSession();
  const email = session?.user?.email ?? null;
  const [userHash, setUserHash] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setUserHash(null);
    void hashUserEmail(email).then((hash) => {
      if (!cancelled) setUserHash(hash);
    });
    return () => {
      cancelled = true;
    };
  }, [email]);

  const scopeRef = useRef<{ userHash: string; slot: string } | null>(null);
  /** The user changed the text since the last save. */
  const dirtyRef = useRef(false);
  /** The user typed or sent before the draft was restored, so the restore must not run. */
  const touchedRef = useRef(false);
  const restoringRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    const scope = scopeRef.current;
    const composer = composerRef.current;
    if (!scope || !composer || !dirtyRef.current) return;
    dirtyRef.current = false;
    void saveDraft(scope.userHash, scope.slot, composer.getValue());
  }, [composerRef]);

  const onChange = useCallback(() => {
    if (restoringRef.current) return;
    touchedRef.current = true;
    dirtyRef.current = true;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(flush, DRAFT_SAVE_DEBOUNCE_MS);
  }, [flush]);

  const discard = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    touchedRef.current = true;
    const scope = scopeRef.current;
    if (scope) {
      dirtyRef.current = false;
      void deleteDraft(scope.userHash, scope.slot);
    } else {
      // Not ready yet: the (now empty) composer is saved, i.e. the draft deleted, once it is.
      dirtyRef.current = true;
    }
  }, []);

  // The unmount flush has to read the composer while its ref is still attached, which is true in
  // a layout-effect cleanup of the parent but not in a passive one.
  useIsomorphicLayoutEffect(() => {
    if (!userHash || !slot) return;
    scopeRef.current = { userHash, slot };
    let cancelled = false;

    pruneDraftsOnce(userHash);

    void loadDraft(userHash, slot).then((draft) => {
      if (cancelled || !draft || touchedRef.current) return;
      const composer = composerRef.current;
      if (!composer || composer.getValue().trim()) return;
      restoringRef.current = true;
      try {
        // Putting a stored draft back is not the user typing: it must not stop the last-chat restore.
        runAsRestore(() => composer.setText(draft.text));
      } finally {
        restoringRef.current = false;
      }
    });

    // Typed or sent before the user was known: save what is there now.
    if (dirtyRef.current) timerRef.current = setTimeout(flush, DRAFT_SAVE_DEBOUNCE_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      flush();
      scopeRef.current = null;
      touchedRef.current = false;
    };
  }, [userHash, slot, composerRef, flush]);

  return useMemo(() => ({ onChange, discard }), [onChange, discard]);
};
