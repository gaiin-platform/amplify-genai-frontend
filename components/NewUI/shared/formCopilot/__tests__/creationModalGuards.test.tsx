// @vitest-environment jsdom
/**
 * CreationModalShell close guards (review G, H): every close path goes through
 * onBeforeClose, and escapeGuard can consume Escape without closing.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot, Root } from 'react-dom/client';
import { CreationModalShell } from '../../CreationModalShell';

let root: Root;
let host: HTMLElement;

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
});

const render = async (props: Partial<React.ComponentProps<typeof CreationModalShell>>) => {
    const onClose = vi.fn();
    await act(async () => {
        root.render(<CreationModalShell title="T" onClose={onClose} onSave={() => {}} {...props}><input id="f" /></CreationModalShell>);
    });
    return onClose;
};
const press = async (key: string) => act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
const click = async (el: Element | null) => act(async () => { (el as HTMLElement).click(); });

describe('CreationModalShell guards', () => {
    it('closes directly when no guard is given', async () => {
        const onClose = await render({});
        await press('Escape');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('runs onBeforeClose for Escape, ×, backdrop and Cancel and stays open on false', async () => {
        const guard = vi.fn(() => false);
        const onClose = await render({ onBeforeClose: guard });
        await press('Escape');
        await click(host.querySelector('[aria-label="Close"]'));
        await click(host.querySelector('[aria-label="Dialog backdrop"]'));
        await click(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!);
        expect(guard).toHaveBeenCalledTimes(4);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('closes once an async guard resolves true', async () => {
        const onClose = await render({ onBeforeClose: () => Promise.resolve(true) });
        await click(host.querySelector('[aria-label="Close"]'));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('lets escapeGuard consume Escape without closing or asking', async () => {
        const guard = vi.fn(() => true);
        const escapeGuard = vi.fn(() => true);
        const onClose = await render({ onBeforeClose: guard, escapeGuard });
        await press('Escape');
        expect(escapeGuard).toHaveBeenCalledTimes(1);
        expect(guard).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('falls through to the close guard when escapeGuard returns false', async () => {
        const onClose = await render({ escapeGuard: () => false, onBeforeClose: () => true });
        await press('Escape');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not close on clicks inside the panel', async () => {
        const onClose = await render({});
        await click(host.querySelector('#f'));
        expect(onClose).not.toHaveBeenCalled();
    });
});
