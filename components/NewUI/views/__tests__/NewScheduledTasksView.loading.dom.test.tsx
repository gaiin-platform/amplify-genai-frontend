// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const list = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('@/services/scheduledTasksService', () => ({
    listScheduledTasks: list.fn,
    createScheduledTask: vi.fn(),
    updateScheduledTask: vi.fn(),
    deleteScheduledTask: vi.fn(),
    getScheduledTask: vi.fn(),
    executeTask: vi.fn(),
    getTaskExecutionDetails: vi.fn(),
}));

import HomeContext from '@/components/Home/home.context';
import { NewScheduledTasksView } from '../NewScheduledTasksView';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const EMPTY = 'No scheduled tasks yet';
const state = { featureFlags: {}, prompts: [], statsService: { trackEvent: vi.fn() } };

let root: Root | undefined;
let host: HTMLElement | undefined;
async function mount() {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <HomeContext.Provider value={{ state, dispatch: vi.fn() } as any}><NewScheduledTasksView /></HomeContext.Provider>,
    ));
    return host;
}
/** A list read we resolve ourselves, so the test controls when "the server answers". */
function deferredList() {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    list.fn.mockImplementationOnce(() => new Promise((res, rej) => { resolve = res; reject = rej; }));
    return { resolve: (tasks: unknown[]) => act(async () => resolve({ success: true, data: { tasks } })), reject: () => act(async () => reject(new Error('network'))) };
}
const skeletons = (el: HTMLElement) => el.querySelectorAll('.animate-pulse, [class*="animate-pulse"]').length;

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = host = undefined;
    list.fn.mockReset();
});

describe('NewScheduledTasksView: the list before it has loaded', () => {
    it('the very first render (before any effect has started the read) is already the loading state, not the empty message', () => {
        // The browser paints this first render before effects run, so a "No scheduled tasks yet" here is a visible flash.
        const html = renderToStaticMarkup(
            <HomeContext.Provider value={{ state, dispatch: vi.fn() } as any}><NewScheduledTasksView /></HomeContext.Provider>,
        );
        expect(html).not.toContain(EMPTY);
        expect(html).toContain('animate-pulse');
    });

    it('shows loading placeholders, not "No scheduled tasks yet", until the list read returns', async () => {
        const read = deferredList();
        const el = await mount();
        expect(list.fn).toHaveBeenCalledTimes(1);
        expect(el.textContent).not.toContain(EMPTY);
        expect(skeletons(el)).toBeGreaterThan(0);
        await read.resolve([]);
        expect(el.textContent).toContain(EMPTY);
        expect(skeletons(el)).toBe(0);
    });

    it('goes straight from loading to the tasks when there are some, never showing the empty message', async () => {
        const read = deferredList();
        const el = await mount();
        const seen: string[] = [];
        const watch = new MutationObserver(() => seen.push(el.textContent ?? ''));
        watch.observe(el, { childList: true, subtree: true, characterData: true });
        await read.resolve([{ taskId: 't1', taskName: 'Weekly report', taskType: 'assistant', active: true }]);
        watch.disconnect();
        expect(el.textContent).toContain('Weekly report');
        expect(seen.some((t) => t.includes(EMPTY))).toBe(false);
    });

    it('shows the empty message if the read fails, rather than loading forever', async () => {
        const read = deferredList();
        const el = await mount();
        expect(el.textContent).not.toContain(EMPTY);
        await read.reject();
        expect(el.textContent).toContain(EMPTY);
        expect(skeletons(el)).toBe(0);
    });
});
