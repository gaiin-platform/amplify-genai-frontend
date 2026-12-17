// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/scheduledTasksService', () => ({
    listScheduledTasks: vi.fn(async () => ({ success: true, data: { tasks: [] } })),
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

const assistantPrompt = { id: 'p1', name: 'My Helper', data: { assistant: { definition: { assistantId: 'astp/1' } } } };

let root: Root | undefined;
let host: HTMLElement | undefined;
async function mount(prompts: unknown[]) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const state = { featureFlags: {}, prompts, statsService: { trackEvent: vi.fn() } };
    await act(async () => root!.render(
        <HomeContext.Provider value={{ state, dispatch: vi.fn() } as any}><NewScheduledTasksView /></HomeContext.Provider>,
    ));
    return host;
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = undefined; });

/** The accessible name a screen reader would announce, from the three ways the page can supply one. */
function accessibleName(el: Element): string {
    const label = el.getAttribute('aria-label');
    if (label) return label.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    return Array.from((el as HTMLSelectElement).labels ?? []).map((l) => l.textContent ?? '').join(' ').trim();
}
const selectsUnder = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLSelectElement>('section[aria-labelledby="scheduled-runs-as-heading"] select'));

describe('NewScheduledTasksView: the "Runs as" selects have accessible names', () => {
    it('names the Task Type select (the control we compare against)', async () => {
        const el = await mount([assistantPrompt]);
        expect(accessibleName(selectsUnder(el)[0])).toBe('Task Type');
    });

    it('names the assistant select with the visible label "Assistant or action"', async () => {
        const el = await mount([assistantPrompt]);
        const selects = selectsUnder(el);
        expect(selects).toHaveLength(2);
        expect(Array.from(selects[1].options).map((o) => o.text)).toEqual(['Select Assistant', 'My Helper']);
        expect(accessibleName(selects[1])).toBe('Assistant or action');
    });
});
