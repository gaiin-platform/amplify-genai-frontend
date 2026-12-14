/**
 * Tests for "Download as Word" on a single reply: which replies are exportable, the
 * payload the converter receives, and the shared polling helper's outcomes.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildWordExportOptions,
  buildWordExportPayload,
  canExportAsWord,
} from '@/components/NewUI/shared/messageWordExport';
import { waitForConvertedFile } from '@/services/downloadService';

const msg = (role: string, content: string) => ({ role, content }) as any;

describe('canExportAsWord', () => {
  it('accepts an assistant reply with text', () => {
    expect(canExportAsWord(msg('assistant', 'hello'))).toBe(true);
  });
  it('rejects empty, whitespace-only, user and missing messages', () => {
    expect(canExportAsWord(msg('assistant', ''))).toBe(false);
    expect(canExportAsWord(msg('assistant', '  \n '))).toBe(false);
    expect(canExportAsWord(msg('user', 'hi'))).toBe(false);
    expect(canExportAsWord(undefined)).toBe(false);
  });
});

describe('buildWordExportPayload / options', () => {
  it('sends only the chosen message, normalising a missing folderId', () => {
    const m = msg('assistant', 'answer');
    const payload = buildWordExportPayload({ id: 'c1', name: 'Chat', messages: [msg('user', 'q'), m] } as any, m);
    expect(payload.version).toBe(4);
    expect(payload.history).toHaveLength(1);
    expect(payload.history[0].messages).toEqual([m]);
    expect((payload.history[0] as any).folderId).toBeNull();
  });
  it('requests docx without the conversation name', () => {
    const o = buildWordExportOptions();
    expect(o.format).toBe('docx');
    expect(o.includeConversationName).toBe(false);
  });
});

describe('waitForConvertedFile', () => {
  afterEach(() => vi.unstubAllGlobals());
  const res = (ok: boolean, text = '') => ({ ok, text: async () => text }) as any;

  it('resolves ready once the file exists', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(res(false)).mockResolvedValueOnce(res(true)));
    expect(await waitForConvertedFile('u', undefined, { intervalMs: 0 })).toEqual({ status: 'ready' });
  });
  it('reports the converter error marker with paths stripped', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (u: string) =>
      u === 'err' ? res(true, 'pandoc failed at /tmp/abc/file.md\nstack') : res(false)));
    const out = await waitForConvertedFile('u', 'err', { intervalMs: 0 });
    expect(out).toEqual({ status: 'failed', reason: 'pandoc failed at' });
  });
  it('returns the warning marker with a ready file when the template was not applied', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (u: string) =>
      u === 'warn' ? res(true, "The template 't.pptx' could not be applied, so the default style was used.") : res(true)));
    const out = await waitForConvertedFile('u', 'err', { warningUrl: 'warn', intervalMs: 0 });
    expect(out).toEqual({ status: 'ready', warning: "The template 't.pptx' could not be applied, so the default style was used." });
  });
  it('is plainly ready when there is no warning marker', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (u: string) => (u === 'warn' ? res(false) : res(true))));
    expect(await waitForConvertedFile('u', 'err', { warningUrl: 'warn', intervalMs: 0 })).toEqual({ status: 'ready' });
  });
  it('is still ready when the warning marker cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (u: string) => {
      if (u === 'warn') throw new Error('offline');
      return res(true);
    }));
    expect(await waitForConvertedFile('u', 'err', { warningUrl: 'warn', intervalMs: 0 })).toEqual({ status: 'ready' });
  });
  it('does not look for a warning when the backend gives no warningUrl', async () => {
    const f = vi.fn().mockResolvedValue(res(true));
    vi.stubGlobal('fetch', f);
    expect(await waitForConvertedFile('u', 'err', { intervalMs: 0 })).toEqual({ status: 'ready' });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('does not report a warning for a file that never appears', async () => {
    const f = vi.fn().mockResolvedValue(res(false));
    vi.stubGlobal('fetch', f);
    expect(await waitForConvertedFile('u', undefined, { warningUrl: 'warn', maxTries: 2, intervalMs: 0 })).toEqual({ status: 'timeout' });
    expect(f).not.toHaveBeenCalledWith('warn');
  });
  it('times out after maxTries', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res(false)));
    expect(await waitForConvertedFile('u', undefined, { maxTries: 3, intervalMs: 0 })).toEqual({ status: 'timeout' });
  });
  it('reports unreachable on a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await waitForConvertedFile('u', undefined, { intervalMs: 0 })).toEqual({ status: 'unreachable' });
  });
  it('stops when asked', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await waitForConvertedFile('u', undefined, { shouldStop: () => true })).toEqual({ status: 'stopped' });
    expect(f).not.toHaveBeenCalled();
  });
});
