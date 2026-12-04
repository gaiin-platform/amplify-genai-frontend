// @vitest-environment jsdom
/**
 * observeSubtreePerFrame is what ConversationViewShell's aria-live and
 * "Thinking…" loading-text effects use to watch .chatcontainer. A streamed token
 * produces many mutation batches; the pass must run at most once per animation
 * frame, and a pass whose own DOM writes re-trigger the observer must not run
 * again synchronously (the shell's comment about a mutation loop freezing the tab).
 *
 * The shell itself is not mounted here (it needs Chat and the whole app); this
 * drives the helper the shell calls, with a real jsdom MutationObserver and an
 * injected frame scheduler.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { observeSubtreePerFrame } from '@/components/NewUI/chat/domObserverUtils';

/** Let pending MutationObserver callbacks run. */
const flushMutations = () => new Promise<void>((resolve) => queueMicrotask(resolve));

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

let container: HTMLElement;
let stop: (() => void) | null = null;

beforeEach(() => {
  document.body.innerHTML = '<div class="chatcontainer"><div class="msg"></div></div>';
  container = document.querySelector('.chatcontainer') as HTMLElement;
});

afterEach(() => {
  stop?.();
  stop = null;
  document.body.innerHTML = '';
});

describe('observeSubtreePerFrame', () => {
  it('runs the pass once for a burst of mutation batches inside one frame', async () => {
    const frames = manualFrames();
    const pass = vi.fn();
    stop = observeSubtreePerFrame(container, pass, frames.request, frames.cancel);

    const msg = container.querySelector('.msg') as HTMLElement;
    for (let i = 0; i < 20; i++) {
      msg.appendChild(document.createElement('span'));
      await flushMutations(); // each token is its own mutation batch
    }
    expect(pass).not.toHaveBeenCalled();
    expect(frames.request).toHaveBeenCalledTimes(1);

    frames.flush();
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it('runs the pass once per frame across consecutive frames of mutations', async () => {
    const frames = manualFrames();
    const pass = vi.fn();
    stop = observeSubtreePerFrame(container, pass, frames.request, frames.cancel);

    for (let frame = 0; frame < 3; frame++) {
      container.appendChild(document.createElement('div'));
      container.appendChild(document.createElement('div'));
      await flushMutations();
      frames.flush();
    }
    expect(pass).toHaveBeenCalledTimes(3);
  });

  it('a pass that inserts into the observed subtree runs again only on the next frame, and stops once it has nothing to do', async () => {
    const frames = manualFrames();
    // Idempotent insert, the shape of the loading-text pass: add a marker if missing.
    const pass = vi.fn(() => {
      if (!container.querySelector('.marker')) {
        const marker = document.createElement('span');
        marker.className = 'marker';
        container.appendChild(marker);
      }
    });
    stop = observeSubtreePerFrame(container, pass, frames.request, frames.cancel);

    container.appendChild(document.createElement('div'));
    await flushMutations();
    frames.flush();
    expect(pass).toHaveBeenCalledTimes(1);

    // The marker insert re-triggered the observer: one more frame is queued, nothing ran yet.
    await flushMutations();
    expect(pass).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);

    frames.flush();
    await flushMutations();
    expect(pass).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(0);
  });

  it('ignores attribute changes, matching the childList-only observer it replaces', async () => {
    const frames = manualFrames();
    const pass = vi.fn();
    stop = observeSubtreePerFrame(container, pass, frames.request, frames.cancel);

    (container.querySelector('.msg') as HTMLElement).setAttribute('aria-live', 'polite');
    await flushMutations();
    expect(frames.request).not.toHaveBeenCalled();
  });

  it('the returned stop function cancels a pending frame and stops observing', async () => {
    const frames = manualFrames();
    const pass = vi.fn();
    stop = observeSubtreePerFrame(container, pass, frames.request, frames.cancel);

    container.appendChild(document.createElement('div'));
    await flushMutations();
    stop();
    stop = null;
    expect(frames.cancel).toHaveBeenCalledTimes(1);
    frames.flush();

    container.appendChild(document.createElement('div'));
    await flushMutations();
    frames.flush();
    expect(pass).not.toHaveBeenCalled();
  });
});
