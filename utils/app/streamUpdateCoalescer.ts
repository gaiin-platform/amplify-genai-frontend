// Shortest gap between two dispatched snapshots: lower values look smoother, higher values leave the main thread more idle time.
export const STREAM_UPDATE_INTERVAL_MS = 50;

export interface StreamUpdateCoalescerOptions<T> {
    dispatch: (value: T) => void;
    intervalMs?: number;
    setTimer?: (callback: () => void, delayMs: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    now?: () => number;
}

export interface StreamUpdateCoalescer<T> {
    push: (value: T) => void;
    flush: () => void;
    dispose: () => void;
    /** The value most recently passed to dispatch, or undefined when nothing has been dispatched. */
    lastDispatched: () => T | undefined;
}

const defaultNow = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

/**
 * Limits how often the latest value of a stream is dispatched.
 *
 * push() keeps only the newest value. It is dispatched at once when at least `intervalMs` has passed
 * since the last dispatch; otherwise a single timer dispatches whatever is newest when the interval
 * is over. flush() dispatches the pending value synchronously, and dispose() drops it for good.
 * lastDispatched() returns the newest value that reached dispatch, which is what the consumer shows.
 */
export function createStreamUpdateCoalescer<T>({
    dispatch,
    intervalMs = STREAM_UPDATE_INTERVAL_MS,
    setTimer = (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now = defaultNow,
}: StreamUpdateCoalescerOptions<T>): StreamUpdateCoalescer<T> {
    let pendingValue: T | undefined;
    let hasPending = false;
    let lastValue: T | undefined;
    let lastDispatchAt = -Infinity;
    let timerHandle: unknown;
    // Identifies the one live timer; a callback whose token is stale does nothing.
    let timerToken = 0;
    let hasTimer = false;
    let disposed = false;

    const cancelTimer = () => {
        if (!hasTimer) return;
        hasTimer = false;
        timerToken++;
        clearTimer(timerHandle);
        timerHandle = undefined;
    };

    const dispatchPending = () => {
        if (!hasPending) return;
        const value = pendingValue as T;
        pendingValue = undefined;
        hasPending = false;
        lastDispatchAt = now();
        lastValue = value;
        dispatch(value);
    };

    const push = (value: T) => {
        if (disposed) return;
        pendingValue = value;
        hasPending = true;
        const elapsed = now() - lastDispatchAt;
        if (elapsed >= intervalMs) {
            cancelTimer();
            dispatchPending();
            return;
        }
        if (hasTimer) return;
        hasTimer = true;
        const token = ++timerToken;
        timerHandle = setTimer(() => {
            if (disposed || token !== timerToken) return;
            hasTimer = false;
            timerHandle = undefined;
            dispatchPending();
        }, intervalMs - elapsed);
    };

    const flush = () => {
        if (disposed) return;
        cancelTimer();
        dispatchPending();
    };

    const dispose = () => {
        disposed = true;
        cancelTimer();
        pendingValue = undefined;
        hasPending = false;
    };

    return { push, flush, dispose, lastDispatched: () => lastValue };
}
