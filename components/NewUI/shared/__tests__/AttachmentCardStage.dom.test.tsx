// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentCard } from '../AttachmentCard';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const base: any = { id: 'a', kind: 'image', status: 'uploading', name: 'shot.png', ext: null, bytes: 10, mime: 'image/png', previewState: 'available' };

const render = async (attachment: any) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    await act(async () => createRoot(host).render(<ul><AttachmentCard attachment={attachment} onPreview={vi.fn()} onRemove={vi.fn()} /></ul>));
    return host;
};

describe('AttachmentCard processing stage', () => {
    it('shows "Processing…" and an indeterminate spinner after the upload finished', async () => {
        const host = await render({ ...base, stage: 'processing' });
        expect(host.textContent).toContain('Processing…');
        const bar = host.querySelector('[role="progressbar"]')!;
        expect(bar.getAttribute('aria-label')).toBe('Processing shot.png');
        expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    });

    it('keeps the determinate "Uploading" state while bytes are still going up', async () => {
        const host = await render({ ...base, stage: 'uploading', progress: 0.4 });
        expect(host.textContent).not.toContain('Processing');
        const bar = host.querySelector('[role="progressbar"]')!;
        expect(bar.getAttribute('aria-label')).toBe('Uploading shot.png');
        expect(bar.getAttribute('aria-valuenow')).toBe('40');
    });
});
