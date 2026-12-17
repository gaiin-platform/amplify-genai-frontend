// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const svc = vi.hoisted(() => ({
    listScheduledTasks: vi.fn(),
    deleteScheduledTask: vi.fn(),
    getScheduledTask: vi.fn(),
}));
vi.mock('@/services/scheduledTasksService', () => ({
    ...svc,
    createScheduledTask: vi.fn(),
    updateScheduledTask: vi.fn(),
    executeTask: vi.fn(),
    getTaskExecutionDetails: vi.fn(),
}));

import HomeContext from '@/components/Home/home.context';
import { NewScheduledTasksView } from '../NewScheduledTasksView';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const TASKS = [
    { taskId: 't1', taskName: 'Weekly report', taskType: 'assistant', active: true },
    { taskId: 't2', taskName: 'Nightly cleanup', taskType: 'assistant', active: false },
];

let root: Root | undefined;
let host: HTMLElement | undefined;
beforeEach(() => {
    svc.listScheduledTasks.mockResolvedValue({ success: true, data: { tasks: TASKS } });
    svc.deleteScheduledTask.mockResolvedValue({ success: true });
});
afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = host = undefined;
    document.body.innerHTML = '';
    Object.values(svc).forEach((f) => f.mockReset());
});

async function mount() {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const state = { featureFlags: {}, prompts: [], statsService: { trackEvent: vi.fn() } };
    await act(async () => root!.render(
        <HomeContext.Provider value={{ state, dispatch: vi.fn() } as any}><NewScheduledTasksView /></HomeContext.Provider>,
    ));
    return host;
}
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const rowDelete = (name: string) => document.querySelector(`button[aria-label="Delete ${name}"]`) as HTMLButtonElement;
const rows = () => Array.from(document.querySelectorAll('[role="button"][aria-label]')).map((e) => e.getAttribute('aria-label'));
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement | null;
const dialogButton = (label: string) => Array.from(dialog()!.querySelectorAll('button')).find((b) => b.textContent === label)!;

describe('NewScheduledTasksView: deleting a task asks first', () => {
    it('clicking the trash icon opens a dialog that names the task, and deletes nothing yet', async () => {
        await mount();
        await click(rowDelete('Weekly report'));
        expect(dialog(), 'no confirmation appeared').not.toBeNull();
        expect(dialog()!.textContent).toContain('"Weekly report"');
        expect(dialog()!.textContent).not.toContain('Nightly cleanup');
        expect(svc.deleteScheduledTask).not.toHaveBeenCalled();
        expect(rows()).toEqual(['Weekly report', 'Nightly cleanup']);
    });

    it('does not open the task behind the icon when the icon is clicked', async () => {
        await mount();
        await click(rowDelete('Weekly report'));
        expect(svc.getScheduledTask).not.toHaveBeenCalled();
    });

    it('Cancel keeps the task and sends nothing', async () => {
        await mount();
        await click(rowDelete('Weekly report'));
        await click(dialogButton('Cancel'));
        expect(dialog()).toBeNull();
        expect(svc.deleteScheduledTask).not.toHaveBeenCalled();
        expect(rows()).toEqual(['Weekly report', 'Nightly cleanup']);
    });

    it('Escape keeps the task and sends nothing', async () => {
        await mount();
        await click(rowDelete('Nightly cleanup'));
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        expect(dialog()).toBeNull();
        expect(svc.deleteScheduledTask).not.toHaveBeenCalled();
    });

    it('confirming deletes exactly that task, once, and removes its row', async () => {
        await mount();
        await click(rowDelete('Nightly cleanup'));
        expect(dialog()!.textContent).toContain('"Nightly cleanup"');
        await click(dialogButton('Delete'));
        expect(svc.deleteScheduledTask).toHaveBeenCalledTimes(1);
        expect(svc.deleteScheduledTask).toHaveBeenCalledWith('t2');
        expect(dialog()).toBeNull();
        expect(rows()).toEqual(['Weekly report']);
    });

    it('a failed delete keeps the row', async () => {
        svc.deleteScheduledTask.mockResolvedValue({ success: false });
        await mount();
        await click(rowDelete('Weekly report'));
        await click(dialogButton('Delete'));
        expect(svc.deleteScheduledTask).toHaveBeenCalledWith('t1');
        expect(rows()).toEqual(['Weekly report', 'Nightly cleanup']);
    });
});
