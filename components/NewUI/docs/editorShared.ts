import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import type { DocEditorHandle } from './DocEditor';
import { pendingEditsFor, subscribeSuggestions } from './suggestionsStore';

export interface OfficeEditorProps {
  readOnly?: boolean;
  colorMode?: 'light' | 'dark';
  docId?: string;
  bytes: Uint8Array;
  onEdit: () => void;
  suppressEdits?: () => boolean;
  titleBar?: ReactNode;
  handleRef: RefObject<DocEditorHandle | null>;
}

export interface ReloadableHandle extends DocEditorHandle {
  revision: () => number;
  replace: (bytes: ArrayBuffer | Uint8Array) => Promise<boolean>;
}

export const toArrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
export const toBytes = (b: ArrayBuffer | Uint8Array) => (b instanceof Uint8Array ? b : new Uint8Array(b));

export function usePendingEdits<E>(docId: string | undefined): E[] {
  const [pending, setPending] = useState<E[]>([]);
  useEffect(() => {
    if (!docId) return;
    const update = () => setPending(pendingEditsFor(docId).map((p) => p.edit as unknown as E));
    update();
    return subscribeSuggestions(update);
  }, [docId]);
  return pending;
}

export function useRemeasure(
  rootRef: RefObject<HTMLElement | null>,
  measure: () => void,
  watch: { attributes: string[]; childList?: boolean; windowResize?: boolean },
): () => void {
  const frame = useRef(0);
  const latest = useRef(measure);
  latest.current = measure;
  const schedule = useRef(() => {
    if (!frame.current) {
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        latest.current();
      });
    }
  }).current;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.addEventListener('scroll', schedule, true);
    if (watch.windowResize) window.addEventListener('resize', schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { subtree: true, childList: !!watch.childList, attributes: true, attributeFilter: watch.attributes });
    return () => {
      root.removeEventListener('scroll', schedule, true);
      if (watch.windowResize) window.removeEventListener('resize', schedule);
      resize.disconnect();
      mutations.disconnect();
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [rootRef]); // eslint-disable-line react-hooks/exhaustive-deps

  return schedule;
}

export function useEditTracker(onEdit: () => void, suppressEdits?: () => boolean) {
  const seen = useRef(0);
  const loads = useRef(0);
  const callbacks = useRef({ onEdit, suppressEdits });
  callbacks.current = { onEdit, suppressEdits };
  return useRef({
    changed(ready: boolean, revision: number): boolean {
      if (!ready) {
        seen.current = 0;
        return false;
      }
      if (revision === seen.current) return false;
      seen.current = revision;
      if (!callbacks.current.suppressEdits?.()) callbacks.current.onEdit();
      return true;
    },
    revision: (current: number) => loads.current * 1_000_000 + current,
    reloading() {
      loads.current += 1;
    },
    reloaded(revision: number) {
      seen.current = revision;
    },
  }).current;
}
