/**
 * domObserverUtils — small React-free helpers for the new-UI layers that watch
 * `.chatcontainer` while a reply streams.
 *
 * Every streamed token mutates the transcript, so anything those observers do
 * per mutation batch runs dozens of times a second. These helpers let the
 * layers do only the work that changed:
 *   - diffObservedElements: which elements a ResizeObserver must start / stop
 *     watching, so it is never disconnected and re-attached to every message.
 *   - sameSlots / sameHostEntries: skip a setState whose new list matches the
 *     previous one, so an unchanged scan does not re-render the layer.
 *   - createFrameCoalescer / observeSubtreePerFrame: run an observer callback
 *     at most once per animation frame however many batches arrive.
 */

// ─── ResizeObserver bookkeeping ──────────────────────────────────────────────

export interface ObservedElementsDiff<T> {
  /** In `current` but not yet observed: call observe() on these. */
  added: T[];
  /** Observed but no longer in `current`: call unobserve() on these. */
  removed: T[];
}

/** Set difference between what is observed and what is present now. */
export function diffObservedElements<T>(
  observed: ReadonlySet<T>,
  current: Iterable<T>,
): ObservedElementsDiff<T> {
  const currentSet = new Set(current);
  const added: T[] = [];
  currentSet.forEach((el) => {
    if (!observed.has(el)) added.push(el);
  });
  const removed: T[] = [];
  observed.forEach((el) => {
    if (!currentSet.has(el)) removed.push(el);
  });
  return { added, removed };
}

// ─── setState equality checks ────────────────────────────────────────────────

/** The fields of a NewUIMessageActionsLayer slot that sameSlots compares; the layer checks at compile time that these are all of them. */
export const SLOT_FIELDS = ['key', 'el', 'role', 'message', 'rawIndex', 'top', 'align', 'left', 'right'] as const;
export type SlotFieldName = (typeof SLOT_FIELDS)[number];
export type SlotFields = { [K in SlotFieldName]?: unknown };

/** True when both slot lists have the same length and every field of every slot is identical. */
export function sameSlots(prev: readonly SlotFields[], next: readonly SlotFields[]): boolean {
  if (prev.length !== next.length) return false;
  return prev.every((a, i) => SLOT_FIELDS.every((field) => a[field] === next[i][field]));
}

/** Every field of a NewUIUserMessageMarkdownLayer portal host entry. */
export interface HostEntryFields {
  key: string;
  hostEl: unknown;
  content: string;
}

/** True when both entry lists match in key, host element identity and content, in order. */
export function sameHostEntries(
  prev: readonly HostEntryFields[],
  next: readonly HostEntryFields[],
): boolean {
  if (prev.length !== next.length) return false;
  return prev.every(
    (a, i) => a.key === next[i].key && a.hostEl === next[i].hostEl && a.content === next[i].content,
  );
}

// ─── Once-per-frame scheduling ───────────────────────────────────────────────

export type RequestFrame = (cb: () => void) => number;
export type CancelFrame = (id: number) => void;

export interface FrameCoalescer {
  /** Ask for `run` on the next frame. Further calls before that frame are absorbed. */
  schedule: () => void;
  /** Drop a pending run, if any. */
  cancel: () => void;
}

/**
 * Runs `run` at most once per animation frame. The pending flag is cleared
 * before `run` starts, so DOM writes made by `run` that re-trigger the caller
 * schedule the next frame instead of running again synchronously.
 */
export function createFrameCoalescer(
  run: () => void,
  requestFrame: RequestFrame = (cb) => requestAnimationFrame(cb),
  cancelFrame: CancelFrame = (id) => cancelAnimationFrame(id),
): FrameCoalescer {
  let pending: number | null = null;
  return {
    schedule: () => {
      if (pending !== null) return;
      pending = requestFrame(() => {
        pending = null;
        run();
      });
    },
    cancel: () => {
      if (pending === null) return;
      cancelFrame(pending);
      pending = null;
    },
  };
}

/**
 * Watches `target` for childList changes anywhere in its subtree and runs `run`
 * at most once per animation frame. Returns a function that disconnects the
 * observer and cancels a pending run.
 */
export function observeSubtreePerFrame(
  target: Node,
  run: () => void,
  requestFrame?: RequestFrame,
  cancelFrame?: CancelFrame,
): () => void {
  const frame = createFrameCoalescer(run, requestFrame, cancelFrame);
  const observer = new MutationObserver(frame.schedule);
  observer.observe(target, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    frame.cancel();
  };
}
