/**
 * Pure helpers behind the new-UI transcript observers (issue #361 item 7):
 * ResizeObserver set difference, setState equality checks for the actions and
 * user-markdown layers, and the once-per-frame coalescer.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createFrameCoalescer,
  diffObservedElements,
  sameHostEntries,
  sameSlots,
  type SlotFields,
} from '@/components/NewUI/chat/domObserverUtils';

/** A manual frame queue: requestFrame queues, flush() runs one frame. */
const manualFrames = () => {
  let nextId = 1;
  const queue = new Map<number, () => void>();
  return {
    request: vi.fn((cb: () => void) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    }),
    cancel: vi.fn((id: number) => {
      queue.delete(id);
    }),
    flush: () => {
      const callbacks = Array.from(queue.values());
      queue.clear();
      callbacks.forEach((cb) => cb());
    },
    get size() {
      return queue.size;
    },
  };
};

describe('diffObservedElements', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const c = { id: 'c' };

  it('returns nothing to add or remove when the same elements are present', () => {
    expect(diffObservedElements(new Set([a, b]), [a, b])).toEqual({ added: [], removed: [] });
  });

  it('lists only the elements that are new as added', () => {
    const diff = diffObservedElements(new Set([a, b]), [a, b, c]);
    expect(diff.added).toEqual([c]);
    expect(diff.removed).toEqual([]);
  });

  it('lists only the elements that are gone as removed', () => {
    const diff = diffObservedElements(new Set([a, b, c]), [a, c]);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([b]);
  });

  it('reports added and removed together when elements are swapped', () => {
    expect(diffObservedElements(new Set([a]), [b])).toEqual({ added: [b], removed: [a] });
  });

  it('lists an element that appears twice in the current list as added only once', () => {
    expect(diffObservedElements(new Set(), [a, a]).added).toEqual([a]);
  });

  it('does not modify the observed set', () => {
    const observed = new Set([a]);
    diffObservedElements(observed, [b]);
    expect(Array.from(observed)).toEqual([a]);
  });
});

describe('sameSlots', () => {
  const el = { tag: 'div' };
  const message = { content: 'hi' };
  const slot = (over: Partial<SlotFields> = {}): SlotFields => ({
    key: 'm1',
    el,
    role: 'user',
    message,
    rawIndex: 0,
    top: 100,
    align: 'right',
    right: 12,
    ...over,
  });

  it('is true for two different arrays holding slots with identical fields', () => {
    expect(sameSlots([slot()], [slot()])).toBe(true);
  });

  it('is true for two empty lists', () => {
    expect(sameSlots([], [])).toBe(true);
  });

  it('is false when the lengths differ', () => {
    expect(sameSlots([slot()], [slot(), slot({ key: 'm2' })])).toBe(false);
  });

  it.each<[string, Partial<SlotFields>]>([
    ['key', { key: 'm2' }],
    ['el', { el: { tag: 'div' } }],
    ['role', { role: 'assistant' }],
    ['message (by reference)', { message: { content: 'hi' } }],
    ['rawIndex', { rawIndex: 1 }],
    ['top', { top: 101 }],
    ['align', { align: 'left' }],
    ['left', { left: 4 }],
    ['right', { right: 13 }],
  ])('is false when only %s differs', (_field, over) => {
    expect(sameSlots([slot()], [slot(over)])).toBe(false);
  });
});

describe('sameHostEntries', () => {
  const hostEl = { tag: 'div' };
  const entry = { key: 'u1', hostEl, content: 'hello' };

  it('is true for two different arrays holding equal entries', () => {
    expect(sameHostEntries([{ ...entry }], [{ ...entry }])).toBe(true);
  });

  it('is false when the lengths differ', () => {
    expect(sameHostEntries([entry], [])).toBe(false);
  });

  it('is false when only the key differs', () => {
    expect(sameHostEntries([entry], [{ ...entry, key: 'u2' }])).toBe(false);
  });

  it('is false when the host element is a different object', () => {
    expect(sameHostEntries([entry], [{ ...entry, hostEl: { tag: 'div' } }])).toBe(false);
  });

  it('is false when only the content differs', () => {
    expect(sameHostEntries([entry], [{ ...entry, content: 'hello!' }])).toBe(false);
  });
});

describe('createFrameCoalescer', () => {
  it('runs once on the next frame however many times it is scheduled before it', () => {
    const frames = manualFrames();
    const run = vi.fn();
    const coalescer = createFrameCoalescer(run, frames.request, frames.cancel);

    for (let i = 0; i < 50; i++) coalescer.schedule();
    expect(run).not.toHaveBeenCalled();
    expect(frames.request).toHaveBeenCalledTimes(1);

    frames.flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs again on a later frame when scheduled after the previous run', () => {
    const frames = manualFrames();
    const run = vi.fn();
    const coalescer = createFrameCoalescer(run, frames.request, frames.cancel);

    coalescer.schedule();
    frames.flush();
    coalescer.schedule();
    frames.flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('defers a schedule() made from inside run to the next frame instead of running synchronously', () => {
    const frames = manualFrames();
    let coalescer: ReturnType<typeof createFrameCoalescer>;
    const run = vi.fn(() => coalescer.schedule());
    coalescer = createFrameCoalescer(run, frames.request, frames.cancel);

    coalescer.schedule();
    frames.flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);

    frames.flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('cancel() drops the pending frame so run never fires', () => {
    const frames = manualFrames();
    const run = vi.fn();
    const coalescer = createFrameCoalescer(run, frames.request, frames.cancel);

    coalescer.schedule();
    coalescer.cancel();
    expect(frames.cancel).toHaveBeenCalledWith(1);
    frames.flush();
    expect(run).not.toHaveBeenCalled();
  });

  it('cancel() with nothing pending does not call cancelFrame', () => {
    const frames = manualFrames();
    const coalescer = createFrameCoalescer(vi.fn(), frames.request, frames.cancel);
    coalescer.cancel();
    expect(frames.cancel).not.toHaveBeenCalled();
  });

  it('can be scheduled again after cancel()', () => {
    const frames = manualFrames();
    const run = vi.fn();
    const coalescer = createFrameCoalescer(run, frames.request, frames.cancel);

    coalescer.schedule();
    coalescer.cancel();
    coalescer.schedule();
    frames.flush();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
