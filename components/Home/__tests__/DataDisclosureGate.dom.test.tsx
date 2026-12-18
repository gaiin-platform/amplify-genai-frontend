// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const accept = vi.hoisted(() => vi.fn());
vi.mock('@/services/dataDisclosureService', () => ({ acceptDataDisclosure: accept }));
vi.mock('@/components/Loader/Loader', () => ({ default: () => <span>loader</span> }));

import { DataDisclosureGate } from '../DataDisclosureGate';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mount = async (props: Partial<React.ComponentProps<typeof DataDisclosureGate>> = {}) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onAccepted = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(
        <DataDisclosureGate disclosure={{ url: null, html: '<p>Terms</p>' }} userEmail="a@b.edu" onAccepted={onAccepted} {...props} />,
    ));
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    return { host, onAccepted };
};
const type = (input: HTMLInputElement, value: string) => act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
});
const clickAccept = (host: HTMLElement) => act(async () => {
    (Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Accept') as HTMLButtonElement).click();
});

describe('DataDisclosureGate', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        accept.mockReset();
        vi.spyOn(window, 'alert').mockImplementation(() => {});
    });

    it('does not accept with a mismatching email', async () => {
        const { host, onAccepted } = await mount();
        await type(host.querySelector('input')!, 'other@b.edu');
        await clickAccept(host);
        expect(accept).not.toHaveBeenCalled();
        expect(onAccepted).not.toHaveBeenCalled();
    });

    it('saves, then accepts, when the email matches (jsdom has no layout, so the text counts as read)', async () => {
        accept.mockResolvedValue(true);
        const { host, onAccepted } = await mount();
        await type(host.querySelector('input')!, 'A@B.edu');
        await clickAccept(host);
        expect(accept).toHaveBeenCalledTimes(1);
        expect(onAccepted).toHaveBeenCalledTimes(1);
    });

    it('does not accept when the save fails, and says so', async () => {
        accept.mockResolvedValue(false);
        const { host, onAccepted } = await mount();
        await type(host.querySelector('input')!, 'a@b.edu');
        await clickAccept(host);
        expect(onAccepted).not.toHaveBeenCalled();
        expect(host.textContent).toContain('Could not save your acceptance');
    });

    it('offers Retry instead of an endless spinner when the agreement failed to load', async () => {
        const onRetry = vi.fn();
        const { host } = await mount({ disclosure: null, loadError: true, onRetry });
        expect(host.textContent).not.toContain('Loading agreement');
        await act(async () => { (Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Retry') as HTMLButtonElement).click(); });
        expect(onRetry).toHaveBeenCalled();
    });
});
