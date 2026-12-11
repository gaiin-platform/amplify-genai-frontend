import { describe, expect, it, vi } from 'vitest';

import { parseLatestDataDisclosure, waitForDataDisclosure } from '@/utils/app/dataDisclosure';

const latest = (pdfId: string, version = 3) => ({
  statusCode: 200,
  body: JSON.stringify({
    latest_agreement: { pdf_id: pdfId, version, timestamp: '2026-01-01T00:00:00' },
    pdf_pre_signed_url: 'https://example.invalid/x',
  }),
});

describe('parseLatestDataDisclosure', () => {
  it('reads the file name (without folder), version and timestamp', () => {
    expect(parseLatestDataDisclosure(latest('dataDisclosure/data_disclosure_1.pdf'))).toEqual({
      fileName: 'data_disclosure_1.pdf',
      version: 3,
      timestamp: '2026-01-01T00:00:00',
    });
  });

  it('returns null for errors, empty and malformed responses', () => {
    expect(parseLatestDataDisclosure(undefined)).toBeNull();
    expect(parseLatestDataDisclosure({ statusCode: 404, body: JSON.stringify({ error: 'none' }) })).toBeNull();
    expect(parseLatestDataDisclosure({ body: 'not json' })).toBeNull();
    expect(parseLatestDataDisclosure({ success: false })).toBeNull();
  });
});

describe('waitForDataDisclosure', () => {
  const opts = { intervalMs: 10, timeoutMs: 50, sleep: async () => {} };

  it('resolves once the uploaded file becomes the latest document', async () => {
    const fetchLatest = vi
      .fn()
      .mockResolvedValueOnce(latest('dataDisclosure/old.pdf'))
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(latest('dataDisclosure/new.pdf', 4));
    const result = await waitForDataDisclosure(fetchLatest, 'new.pdf', opts);
    expect(result?.version).toBe(4);
    expect(fetchLatest).toHaveBeenCalledTimes(3);
  });

  it('gives up with null when the upload never shows up', async () => {
    const fetchLatest = vi.fn().mockResolvedValue(latest('dataDisclosure/old.pdf'));
    expect(await waitForDataDisclosure(fetchLatest, 'new.pdf', opts)).toBeNull();
    expect(fetchLatest).toHaveBeenCalledTimes(5);
  });

  it('stops when cancelled', async () => {
    const fetchLatest = vi.fn();
    expect(await waitForDataDisclosure(fetchLatest, 'new.pdf', { ...opts, isCancelled: () => true })).toBeNull();
    expect(fetchLatest).not.toHaveBeenCalled();
  });
});
