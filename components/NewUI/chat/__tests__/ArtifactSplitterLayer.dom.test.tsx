// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ArtifactSplitterLayer } from '../ArtifactSplitterLayer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = 'nui-artifact-panel-ratio';

let shell: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let captured: Set<number>;
let observerCallbacks: Array<() => void>;
let shellWidth = 1600;

class StubResizeObserver {
    constructor(cb: () => void) { observerCallbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
}

const resizeShell = (width: number) =>
    act(async () => { shellWidth = width; observerCallbacks.forEach((cb) => cb()); });

beforeEach(async () => {
    shellWidth = 1600;
    observerCallbacks = [];
    (globalThis as any).ResizeObserver = StubResizeObserver;
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => store.clear(),
    });
    document.body.innerHTML = '';
    document.body.style.userSelect = '';
    captured = new Set();

    shell = document.createElement('div');
    Object.defineProperty(shell, 'clientWidth', { get: () => shellWidth, configurable: true });
    document.body.appendChild(shell);

    // jsdom has no pointer capture API.
    (HTMLElement.prototype as any).setPointerCapture = (id: number) => { captured.add(id); };
    (HTMLElement.prototype as any).releasePointerCapture = (id: number) => { captured.delete(id); };
    (HTMLElement.prototype as any).hasPointerCapture = (id: number) => captured.has(id);

    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<ArtifactSplitterLayer shellRef={{ current: shell }} />));
    await act(async () => { window.dispatchEvent(new CustomEvent('openArtifactsTrigger', { detail: { isOpen: true } })); });
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
});

afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
});

const splitter = () => document.querySelector('.new-ui-artifact-splitter') as HTMLElement;
const fire = (el: Element, type: string, init: Record<string, unknown> = {}) =>
    act(async () => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
        Object.defineProperty(event, 'pointerId', { value: 1 });
        el.dispatchEvent(event);
    });

const startDrag = () => fire(splitter(), 'pointerdown', { clientX: 800, buttons: 1 });

describe('ArtifactSplitterLayer', () => {
    it('writes --nui-panel-w as whole pixels and no longer writes --nui-artifact-panel-w', () => {
        expect(shell.style.getPropertyValue('--nui-panel-w')).toMatch(/^\d+px$/);
        expect(shell.style.getPropertyValue('--nui-artifact-panel-w')).toBe('');
    });

    it('marks the drag in progress on pointer down', async () => {
        await startDrag();
        expect(shell.getAttribute('data-resizing')).toBe('true');
        expect(document.body.style.userSelect).toBe('none');
    });

    it.each([
        ['pointerup', {}],
        ['pointercancel', {}],
        ['lostpointercapture', {}],
    ])('ends the drag on %s and clears data-resizing / userSelect', async (type, init) => {
        await startDrag();
        await fire(splitter(), type, init);
        expect(shell.hasAttribute('data-resizing')).toBe(false);
        expect(document.body.style.userSelect).toBe('');
        expect(splitter().getAttribute('data-dragging')).toBeNull();
    });

    it('ends the drag, instead of following the cursor, when a move arrives with no button held', async () => {
        await startDrag();
        const before = shell.style.getPropertyValue('--nui-panel-w');
        await fire(splitter(), 'pointermove', { clientX: 500, buttons: 0 });
        expect(shell.hasAttribute('data-resizing')).toBe(false);
        expect(document.body.style.userSelect).toBe('');
        expect(shell.style.getPropertyValue('--nui-panel-w')).toBe(before);
        // Later moves are ignored
        await fire(splitter(), 'pointermove', { clientX: 300, buttons: 0 });
        expect(shell.style.getPropertyValue('--nui-panel-w')).toBe(before);
    });

    it('still resizes while a button is held', async () => {
        await startDrag();
        const before = parseFloat(shell.style.getPropertyValue('--nui-panel-w'));
        await fire(splitter(), 'pointermove', { clientX: 740, buttons: 1 }); // 60px left => wider panel
        expect(parseFloat(shell.style.getPropertyValue('--nui-panel-w'))).toBe(before + 60);
    });

    it('persists the ratio once, and teardown is idempotent (pointerup then lostpointercapture)', async () => {
        await startDrag();
        await fire(splitter(), 'pointermove', { clientX: 740, buttons: 1 });
        await fire(splitter(), 'pointerup');
        const stored = localStorage.getItem(STORAGE_KEY);
        expect(stored).not.toBeNull();
        localStorage.setItem(STORAGE_KEY, 'sentinel');
        await fire(splitter(), 'lostpointercapture');
        expect(localStorage.getItem(STORAGE_KEY)).toBe('sentinel'); // second teardown did nothing
    });

    it('clears drag side effects if the panel closes mid-drag', async () => {
        await startDrag();
        await act(async () => { window.dispatchEvent(new CustomEvent('openArtifactsTrigger', { detail: { isOpen: false } })); });
        expect(shell.hasAttribute('data-resizing')).toBe(false);
        expect(document.body.style.userSelect).toBe('');
        expect(shell.style.getPropertyValue('--nui-panel-w')).toBe('');
    });
});

describe('ArtifactSplitterLayer responsive layout', () => {
    it('uses the shell width, not the viewport, to switch to overlay mode', async () => {
        expect(shell.hasAttribute('data-artifact-overlay')).toBe(false);
        await resizeShell(700);
        expect(shell.getAttribute('data-artifact-overlay')).toBe('true');
        expect(shell.style.getPropertyValue('--nui-panel-w')).toBe('');
        expect(splitter()).toBeNull();
        await resizeShell(1200);
        expect(shell.hasAttribute('data-artifact-overlay')).toBe(false);
        expect(shell.style.getPropertyValue('--nui-panel-w')).toMatch(/^\d+px$/);
        expect(splitter()).not.toBeNull();
    });

    it('keeps both proportional floors satisfiable on a narrow two-column shell', async () => {
        await resizeShell(780);
        const panelW = parseFloat(shell.style.getPropertyValue('--nui-panel-w'));
        expect(panelW).toBeGreaterThanOrEqual(0.45 * 780 - 1);
        expect(780 - panelW).toBeGreaterThanOrEqual(0.55 * 780 - 1);
    });

    it('restores the preferred ratio after a narrow shell (zoom in, then back out)', async () => {
        localStorage.setItem(STORAGE_KEY, '0.6');
        // re-open to pick up the stored preference
        await act(async () => { window.dispatchEvent(new CustomEvent('openArtifactsTrigger', { detail: { isOpen: false } })); });
        await act(async () => { window.dispatchEvent(new CustomEvent('openArtifactsTrigger', { detail: { isOpen: true } })); });
        await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
        expect(parseFloat(shell.style.getPropertyValue('--nui-panel-w'))).toBe(960);

        await resizeShell(800); // clamped to the 55% chat floor: panel <= 360 ... 
        const clamped = parseFloat(shell.style.getPropertyValue('--nui-panel-w'));
        expect(clamped).toBeLessThanOrEqual(0.45 * 800 + 1);

        await resizeShell(1600); // zoom back out
        expect(parseFloat(shell.style.getPropertyValue('--nui-panel-w'))).toBe(960);
        expect(localStorage.getItem(STORAGE_KEY)).toBe('0.6'); // never overwritten by the clamp
    });

    it('sets data-chat-col from the chat column width', async () => {
        await resizeShell(1000); // 50% panel => chat 500 => narrow
        expect(shell.getAttribute('data-chat-col')).toBe('narrow');
        await resizeShell(900); // chat floor min(480, 495)=480... panel 450 => chat 450 => tight
        expect(shell.getAttribute('data-chat-col')).toBe('tight');
        await resizeShell(1600); // chat 800
        expect(shell.hasAttribute('data-chat-col')).toBe(false);
    });

    it('removes the layout attributes when the panel closes', async () => {
        await resizeShell(700);
        await act(async () => { window.dispatchEvent(new CustomEvent('openArtifactsTrigger', { detail: { isOpen: false } })); });
        expect(shell.hasAttribute('data-artifact-overlay')).toBe(false);
        expect(shell.hasAttribute('data-chat-col')).toBe(false);
        expect(shell.style.getPropertyValue('--nui-panel-w')).toBe('');
    });
});
