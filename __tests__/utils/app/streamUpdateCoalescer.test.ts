import { describe, expect, it } from 'vitest';

import { createStreamUpdateCoalescer, STREAM_UPDATE_INTERVAL_MS } from '@/utils/app/streamUpdateCoalescer';

interface FakeTimer {
  id: number;
  callback: () => void;
  delayMs: number;
  dueAt: number;
  cleared: boolean;
}

// A hand-driven clock and timer queue: time only moves through advance(), and a timer only
// fires when advance() passes its due time (or when a test fires it by hand).
const setup = (intervalMs = 50) => {
  let time = 1000;
  let nextId = 1;
  const timers: FakeTimer[] = [];
  const dispatched: string[] = [];

  const coalescer = createStreamUpdateCoalescer<string>({
    dispatch: (value) => dispatched.push(value),
    intervalMs,
    now: () => time,
    setTimer: (callback, delayMs) => {
      const timer = { id: nextId++, callback, delayMs, dueAt: time + delayMs, cleared: false };
      timers.push(timer);
      return timer.id;
    },
    clearTimer: (handle) => {
      const timer = timers.find((t) => t.id === handle);
      if (timer) timer.cleared = true;
    },
  });

  const advance = (ms: number) => {
    const target = time + ms;
    for (;;) {
      const due = timers
        .filter((t) => !t.cleared && t.dueAt <= target)
        .sort((a, b) => a.dueAt - b.dueAt)[0];
      if (!due) break;
      time = due.dueAt;
      due.cleared = true;
      due.callback();
    }
    time = target;
  };

  // Moves the clock without running any timer, as when the browser delays timers.
  const advanceClockOnly = (ms: number) => {
    time += ms;
  };

  const liveTimers = () => timers.filter((t) => !t.cleared);

  return { coalescer, dispatched, timers, liveTimers, advance, advanceClockOnly };
};

describe('createStreamUpdateCoalescer', () => {
  it('exports a 50 ms default interval', () => {
    expect(STREAM_UPDATE_INTERVAL_MS).toBe(50);
  });

  it('dispatches the first push at once without starting a timer', () => {
    const { coalescer, dispatched, timers } = setup();
    coalescer.push('a');
    expect(dispatched).toEqual(['a']);
    expect(timers).toHaveLength(0);
  });

  it('collapses a burst of pushes inside one interval into one timer that dispatches only the newest value', () => {
    const { coalescer, dispatched, timers, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    advance(10);
    coalescer.push('c');
    coalescer.push('d');

    expect(dispatched).toEqual(['a']);
    expect(timers).toHaveLength(1);
    expect(timers[0].delayMs).toBe(40);

    advance(29);
    expect(dispatched).toEqual(['a']);
    advance(1);
    expect(dispatched).toEqual(['a', 'd']);
  });

  it('dispatches at most once per interval while pushes keep arriving every 10 ms', () => {
    const { coalescer, dispatched, advance } = setup();
    for (let i = 0; i < 20; i++) {
      coalescer.push(`v${i}`);
      advance(10);
    }
    // The first push goes out at once; each timer then fires at 50, 100, 150 and 200 ms,
    // just before the push due at that same moment, with the newest value so far.
    expect(dispatched).toEqual(['v0', 'v4', 'v9', 'v14', 'v19']);
  });

  it('dispatches a push at once after a quiet period of at least one interval', () => {
    const { coalescer, dispatched, liveTimers, advance } = setup();
    coalescer.push('a');
    advance(50);
    coalescer.push('b');
    expect(dispatched).toEqual(['a', 'b']);
    expect(liveTimers()).toHaveLength(0);
  });

  it('when the timer is late (past its due time but not yet fired), the next push dispatches at once and the late timer then dispatches nothing', () => {
    const { coalescer, dispatched, liveTimers, advanceClockOnly } = setup();
    coalescer.push('a');
    advanceClockOnly(10);
    coalescer.push('b');
    const late = liveTimers()[0];

    advanceClockOnly(100);
    coalescer.push('c');
    expect(dispatched).toEqual(['a', 'c']);
    expect(late.cleared).toBe(true);

    late.callback();
    expect(dispatched).toEqual(['a', 'c']);
  });

  it('never dispatches values out of order or an older value after a newer one', () => {
    const { coalescer, dispatched, advance } = setup();
    const pushed: string[] = [];
    const gaps = [0, 3, 70, 1, 1, 49, 2, 120, 5, 5, 5, 60, 0, 0, 10];
    gaps.forEach((gap, i) => {
      advance(gap);
      const value = String(i).padStart(2, '0');
      pushed.push(value);
      coalescer.push(value);
    });
    advance(1000);

    const positions = dispatched.map((v) => pushed.indexOf(v));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(dispatched).size).toBe(dispatched.length);
    expect(dispatched[dispatched.length - 1]).toBe(pushed[pushed.length - 1]);
  });

  it('flush dispatches the pending value synchronously and cancels the timer', () => {
    const { coalescer, dispatched, liveTimers, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    expect(liveTimers()).toHaveLength(1);

    coalescer.flush();
    expect(dispatched).toEqual(['a', 'b']);
    expect(liveTimers()).toHaveLength(0);

    advance(1000);
    expect(dispatched).toEqual(['a', 'b']);
  });

  it('flush with nothing pending dispatches nothing', () => {
    const { coalescer, dispatched } = setup();
    coalescer.flush();
    expect(dispatched).toEqual([]);

    coalescer.push('a');
    coalescer.flush();
    expect(dispatched).toEqual(['a']);
  });

  it('a timer callback that runs after flush dispatches nothing', () => {
    const { coalescer, dispatched, timers, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    const timer = timers[0];
    coalescer.flush();

    timer.callback();
    expect(dispatched).toEqual(['a', 'b']);
  });

  it('a stale timer callback from before a flush does not dispatch a value pushed after the flush early', () => {
    const { coalescer, dispatched, timers, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    const staleTimer = timers[0];
    coalescer.flush();
    advance(10);
    coalescer.push('c');

    staleTimer.callback();
    expect(dispatched).toEqual(['a', 'b']);

    advance(40);
    expect(dispatched).toEqual(['a', 'b', 'c']);
  });

  it('pushes after a flush are paced from the flush time', () => {
    const { coalescer, dispatched, timers, advance } = setup();
    coalescer.push('a');
    advance(30);
    coalescer.push('b');
    coalescer.flush();
    advance(20);
    coalescer.push('c');
    expect(dispatched).toEqual(['a', 'b']);
    expect(timers[timers.length - 1].delayMs).toBe(30);

    advance(30);
    expect(dispatched).toEqual(['a', 'b', 'c']);

    advance(50);
    coalescer.push('d');
    expect(dispatched).toEqual(['a', 'b', 'c', 'd']);
  });

  it('dispose drops the pending value and nothing is dispatched afterwards', () => {
    const { coalescer, dispatched, liveTimers, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');

    coalescer.dispose();
    expect(liveTimers()).toHaveLength(0);
    advance(1000);
    expect(dispatched).toEqual(['a']);

    coalescer.push('c');
    coalescer.flush();
    advance(1000);
    expect(dispatched).toEqual(['a']);
  });

  it('a timer callback that runs after dispose dispatches nothing', () => {
    const { coalescer, dispatched, timers, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    const timer = timers[0];
    coalescer.dispose();

    timer.callback();
    expect(dispatched).toEqual(['a']);
  });

  it('uses the injected interval', () => {
    const { coalescer, dispatched, timers, advance } = setup(200);
    coalescer.push('a');
    advance(150);
    coalescer.push('b');
    expect(dispatched).toEqual(['a']);
    expect(timers[0].delayMs).toBe(50);
  });

  it('lastDispatched is undefined before anything is dispatched', () => {
    const { coalescer } = setup();
    expect(coalescer.lastDispatched()).toBeUndefined();
  });

  it('lastDispatched returns the dispatched value, not a newer one that is still pending', () => {
    const { coalescer, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');

    expect(coalescer.lastDispatched()).toBe('a');
  });

  it('lastDispatched follows a flush', () => {
    const { coalescer, advance } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    coalescer.flush();

    expect(coalescer.lastDispatched()).toBe('b');
  });

  it('after dispose, lastDispatched still returns the last value that was dispatched, not the dropped one', () => {
    const { coalescer, advance, dispatched } = setup();
    coalescer.push('a');
    advance(10);
    coalescer.push('b');
    coalescer.dispose();
    advance(200);

    expect(coalescer.lastDispatched()).toBe('a');
    expect(dispatched).toEqual(['a']);
  });
});
