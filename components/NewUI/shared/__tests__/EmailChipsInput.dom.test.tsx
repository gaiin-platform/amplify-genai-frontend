// @vitest-environment jsdom
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/apiKeysService', () => ({
    fetchAllSystemIds: vi.fn(async () => [{ systemId: 'Teams-Assistant-422731' }, { systemId: 'TDX-iPaas-150125' }]),
}));

import HomeContext from '@/components/Home/home.context';
import { EmailChipsInput } from '../EmailChipsInput';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ initial = [], extra = {} }: { initial?: string[]; extra?: any }) {
    const [selected, setSelected] = useState<string[]>(initial);
    return (
        <HomeContext.Provider value={{ state: { amplifyUsers: {} } } as any}>
            <EmailChipsInput selected={selected} onChange={setSelected} allowSystemIds {...extra} />
            <output id="out">{selected.join('|')}</output>
        </HomeContext.Provider>
    );
}

async function mount(el: React.ReactElement) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(el));
    return host;
}

function ModalHarness() {
    // Same wiring as NewUIShareModal: controlled input text, error callback, exclusions, ref.
    const [recipients, setRecipients] = useState<string[]>(['Teams-Assistant-422731']);
    const [input, setInput] = useState('');
    const [err, setErr] = useState('');
    const ref = React.useRef<HTMLInputElement>(null);
    return (
        <HomeContext.Provider value={{ state: { amplifyUsers: {} } } as any}>
            <div onClick={(e) => e.stopPropagation()}>
                <EmailChipsInput
                    selected={recipients}
                    onChange={setRecipients}
                    inputValue={input}
                    onInputChange={(v) => { setInput(v); if (err) setErr(''); }}
                    onError={setErr}
                    invalid={!!err}
                    excludeEmails={['me@x.edu']}
                    inputRef={ref}
                    allowSystemIds
                    disabled={false}
                />
            </div>
            <output id="out">{recipients.join('|')}</output>
        </HomeContext.Provider>
    );
}

describe('EmailChipsInput', () => {
    it('removes the chip with the share modal wiring and a full mouse sequence', async () => {
        const host = await mount(<ModalHarness />);
        const input = host.querySelector('input') as HTMLInputElement;
        await act(async () => input.focus());
        const x = host.querySelector('button[aria-label="Remove Teams-Assistant-422731"]') as HTMLButtonElement;
        await act(async () => {
            x.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            x.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            x.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        expect(host.querySelector('#out')!.textContent).toBe('');
    });

    it('removes a System ID chip when × is clicked', async () => {
        const host = await mount(<Harness initial={['Teams-Assistant-422731']} />);
        const x = host.querySelector('button[aria-label="Remove Teams-Assistant-422731"]') as HTMLButtonElement;
        expect(x).toBeTruthy();
        await act(async () => x.click());
        expect(host.querySelector('#out')!.textContent).toBe('');
    });

    it('@ lists the user\'s System IDs and picking one adds a chip', async () => {
        const host = await mount(<Harness />);
        const input = host.querySelector('input') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => {
            setter.call(input, '@');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { await Promise.resolve(); });
        const opts = Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent);
        expect(opts).toEqual(['Teams-Assistant-422731', 'TDX-iPaas-150125']);
    });
});
