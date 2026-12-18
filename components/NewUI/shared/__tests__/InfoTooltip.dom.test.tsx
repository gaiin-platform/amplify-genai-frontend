// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { InfoTooltip } from '../InfoTooltip';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(el: React.ReactElement) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(el));
    return { host, root };
}

describe('InfoTooltip portalRoot', () => {
    it('portals into document.body by default', async () => {
        const { host } = await mount(<InfoTooltip text="Body help" />);
        const button = host.querySelector('button')!;
        await act(async () => { button.focus(); });
        const tip = document.querySelector('[role="tooltip"]');
        expect(tip?.textContent).toBe('Body help');
        expect(host.contains(tip)).toBe(false);
    });

    it('portals into the supplied root (e.g. a top-layer <dialog>)', async () => {
        const dialog = document.createElement('dialog');
        document.body.appendChild(dialog);
        const { host } = await mount(<InfoTooltip text="Dialog help" portalRoot={dialog} />);
        const button = host.querySelector('button')!;
        await act(async () => { button.focus(); });
        const tip = document.querySelector('[role="tooltip"]');
        expect(tip?.textContent).toBe('Dialog help');
        expect(dialog.contains(tip)).toBe(true);
        expect(button.getAttribute('aria-describedby')).toBe(tip?.id);
    });
});
