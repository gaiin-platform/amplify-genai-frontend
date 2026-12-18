// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchStatus = vi.hoisted(() => vi.fn());
vi.mock('@/services/dataDisclosureService', () => ({ fetchDataDisclosureStatus: fetchStatus }));

import { useDataDisclosureGate } from '../useDataDisclosureGate';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let api: ReturnType<typeof useDataDisclosureGate>;
const Probe: React.FC<{ on: boolean | undefined; ready?: boolean }> = ({ on, ready }) => {
    api = useDataDisclosureGate(on, ready);
    return null;
};
const render = async (props: React.ComponentProps<typeof Probe>) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<Probe {...props} />));
    await act(async () => {});
    return root;
};

describe('useDataDisclosureGate', () => {
    beforeEach(() => {
        fetchStatus.mockReset();
        vi.stubGlobal('location', { hostname: 'amplify.example.edu' });
    });

    it('is off, without fetching, when the feature is off', async () => {
        await render({ on: false });
        expect(api.status).toBe('off');
        expect(fetchStatus).not.toHaveBeenCalled();
    });

    it('is off on localhost', async () => {
        vi.stubGlobal('location', { hostname: 'localhost' });
        await render({ on: true });
        expect(api.status).toBe('off');
        expect(fetchStatus).not.toHaveBeenCalled();
    });

    it('does not fetch until ready', async () => {
        await render({ on: true, ready: false });
        expect(fetchStatus).not.toHaveBeenCalled();
    });

    it('requires acceptance and exposes the agreement', async () => {
        fetchStatus.mockResolvedValue({ accepted: false, disclosure: { url: 'u', html: '<p>x</p>' } });
        await render({ on: true });
        expect(api.status).toBe('required');
        expect(api.disclosure?.html).toBe('<p>x</p>');
        await act(async () => api.markAccepted());
        expect(api.status).toBe('accepted');
    });

    it('is accepted when the user already accepted', async () => {
        fetchStatus.mockResolvedValue({ accepted: true, disclosure: null });
        await render({ on: true });
        expect(api.status).toBe('accepted');
    });

    it('fails closed on a failed lookup and recovers on retry', async () => {
        fetchStatus.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ accepted: true, disclosure: null });
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        await render({ on: true });
        expect(api.status).toBe('error');
        await act(async () => api.retry());
        await act(async () => {});
        expect(api.status).toBe('accepted');
        spy.mockRestore();
    });
});
