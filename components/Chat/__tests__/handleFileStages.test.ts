// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    addFile: vi.fn(),
    checkContentReady: vi.fn(),
    deleteFile: vi.fn(),
}));
vi.mock('@/services/fileService', () => mocks);
vi.mock('@/utils/app/files', () => ({ extractSensitivityLabel: vi.fn(async () => null) }));
vi.mock('../JsPDF', () => ({ getDocument: vi.fn(), Util: {} }));
vi.mock('read-excel-file', () => ({ default: vi.fn() }));
vi.mock('mammoth', () => ({ default: {} }));

import { handleFile } from '../AttachFile';

const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

const run = (events: string[], extra: { failed?: (m: string) => void } = {}) => {
    const file = new File([new Uint8Array(10)], 'shot.png', { type: 'image/png' });
    return handleFile(
        file,
        () => events.push('attach'),
        (_d: any, p: number) => events.push(`progress:${p}`),
        () => events.push('key'),
        () => events.push('metadata'),
        () => {},
        true,
        undefined,
        false,
        {},
        [],
        undefined,
        (_d: any, m: string) => { events.push('failed'); extra.failed?.(m); },
        (_d: any, stage: string) => events.push(`stage:${stage}`),
    );
};

describe('handleFile upload stages', () => {
    beforeEach(() => {
        Object.values(mocks).forEach((m) => m.mockReset());
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
    });

    it('reports "processing" only after the PUT resolves, and ready only after the metadata poll succeeds', async () => {
        const put = deferred<boolean>();
        const poll = deferred<any>();
        mocks.addFile.mockResolvedValue({ key: 'u/k', response: put.promise, metadataUrl: 'm', abortController: new AbortController() });
        mocks.checkContentReady.mockReturnValue(poll.promise);
        const events: string[] = [];
        const done = run(events);
        await flush();
        expect(events).not.toContain('stage:processing');
        expect(mocks.checkContentReady).not.toHaveBeenCalled();

        put.resolve(true);
        await flush();
        expect(events).toContain('stage:processing');
        expect(events).not.toContain('progress:100'); // not ready yet: #329 guarantee

        poll.resolve({ success: true, metadata: { isImage: true } });
        await done;
        expect(events.indexOf('stage:processing')).toBeLessThan(events.indexOf('progress:100'));
        expect(events).toContain('progress:100');
    });

    it('never reports processing or ready when the PUT fails, and shows the failed state', async () => {
        const put = deferred<boolean>();
        mocks.addFile.mockResolvedValue({ key: 'u/k', response: put.promise, metadataUrl: 'm', abortController: new AbortController() });
        const events: string[] = [];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const done = run(events);
        await flush();
        put.reject(new Error('Network error'));
        await done;
        expect(events).toContain('failed');
        expect(events).not.toContain('stage:processing');
        expect(events).not.toContain('progress:100');
    });

    it('fails (Retry) instead of becoming ready when processing never completes', async () => {
        mocks.addFile.mockResolvedValue({ key: 'u/k', response: Promise.resolve(true), metadataUrl: 'm', abortController: new AbortController() });
        mocks.checkContentReady.mockResolvedValue({ success: false });
        const events: string[] = [];
        await run(events);
        expect(events).toContain('stage:processing');
        expect(events).toContain('failed');
        expect(events).not.toContain('progress:100');
    });
});
