// @vitest-environment jsdom
/**
 * Drives the real useFormCopilot hook against a fake streaming chat response.
 * Covers: live writes while streaming, request contents (snapshot, max tokens,
 * routing flags), user edits mid-stream are kept, truncated long field rolled back,
 * invalid final value rolled back, Undo, Stop, and the unsaved-changes flag.
 */
import React, { useMemo, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot, Root } from 'react-dom/client';

const sendMock = vi.fn();
vi.mock('@/services/chatService', () => ({ sendChatRequestWithDocuments: (...args: unknown[]) => sendMock(...args) }));
vi.mock('@/components/Home/home.context', async () => {
    const React = await import('react');
    return {
        default: React.createContext({
            state: { chatEndpoint: 'https://chat.example', defaultAccount: { id: 'acct', rateLimit: { period: 'Unlimited' } } },
            getDefaultModel: () => ({ id: 'model-x', name: 'X' }),
        }),
    };
});

import { useFormCopilot, UseFormCopilot, BUILDER_MAX_TOKENS } from '../useFormCopilot';
import { createPromptCopilotAdapter } from '@/components/NewUI/views/promptCopilotAdapter';

type Values = { name: string; description: string; content: string };

/** A response whose body streams the chunks we push. */
function controllableResponse() {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; } });
    const enc = new TextEncoder();
    return {
        response: new Response(body, { status: 200 }),
        push: (s: string) => ctrl.enqueue(enc.encode(s)),
        end: () => ctrl.close(),
    };
}

let root: Root;
let host: HTMLElement;
let api: UseFormCopilot;
let values: Values;
let setForm: (v: Partial<Values>) => void;

const Harness: React.FC<{ initial: Values }> = ({ initial }) => {
    const [v, setV] = useState(initial);
    const ref = useRef(v);
    ref.current = v;
    values = v;
    setForm = (p) => { ref.current = { ...ref.current, ...p }; setV(ref.current); };
    const adapter = useMemo(() => createPromptCopilotAdapter({
        mode: 'create',
        getValues: () => ref.current,
        setValues: (c) => setForm(c),
    }), []);
    api = useFormCopilot(adapter);
    return <input id="pt-creation-name" value={v.name} onChange={() => {}} />;
};

const flush = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const FENCE = '```amplify-patch';

beforeEach(async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    sendMock.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(<Harness initial={{ name: 'Old', description: '', content: 'Old body' }} />); });
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
});

describe('useFormCopilot', () => {
    it('sends the snapshot with a large output budget and routing disabled', async () => {
        const s = controllableResponse();
        sendMock.mockResolvedValue(s.response);
        await act(async () => api.send('Make a summary template'));
        const [, body] = sendMock.mock.calls[0];
        expect(body.maxTokens).toBe(BUILDER_MAX_TOKENS);
        expect(body).toMatchObject({ skipRag: true, disableWebSearch: true, disableArtifacts: true, disableCodeInterpreter: true, accountId: 'acct' });
        expect(body.prompt).toContain('```amplify-patch');
        const last = body.messages[body.messages.length - 1];
        expect(last.content).toContain('Make a summary template');
        expect(last.content).toContain('"content": "Old body"');
        s.end();
        await flush(150);
    });

    it('fills the form while streaming and records a summary', async () => {
        const s = controllableResponse();
        sendMock.mockResolvedValue(s.response);
        await act(async () => api.send('go'));
        await act(async () => { s.push(`Drafted.\n${FENCE}\n{"changes":{"name":"Meeting summary"}}\n<<field:content>>\nSummarise {{notes}}`); });
        await flush(200);
        expect(values.name).toBe('Meeting summary');
        expect(values.content).toBe('Summarise {{notes}}');
        expect(api.isStreaming).toBe(true);
        await act(async () => { s.push(' with action items.\n<</field>>\n```'); s.end(); });
        await flush(200);
        expect(values.content).toBe('Summarise {{notes}} with action items.');
        expect(api.isStreaming).toBe(false);
        const reply = api.messages[api.messages.length - 1];
        expect(reply.content).toBe('Drafted.');
        expect(reply.summary?.applied.sort()).toEqual(['content', 'name']);
        expect(api.hasUnsavedAiChanges).toBe(true);
        expect(api.recentlyChanged.has('name')).toBe(true);
    });

    it('keeps a field the user edits while the AI is writing it', async () => {
        const s = controllableResponse();
        sendMock.mockResolvedValue(s.response);
        await act(async () => api.send('go'));
        await act(async () => { s.push(`${FENCE}\n<<field:content>>\nFirst part`); });
        await flush(200);
        expect(values.content).toBe('First part');
        await act(async () => setForm({ content: 'My own text' }));
        await act(async () => { s.push(' and more\n<</field>>\n```'); s.end(); });
        await flush(200);
        expect(values.content).toBe('My own text');
        expect(api.messages[api.messages.length - 1].summary?.keptUserEdit).toEqual(['content']);
    });

    it('rolls back a long field when the reply is cut off', async () => {
        const s = controllableResponse();
        sendMock.mockResolvedValue(s.response);
        await act(async () => api.send('go'));
        await act(async () => { s.push(`${FENCE}\n{"changes":{"name":"Kept"}}\n<<field:content>>\nHalf a templ`); });
        await flush(200);
        expect(values.content).toBe('Half a templ');
        await act(async () => s.end());
        await flush(200);
        expect(values.name).toBe('Kept');
        expect(values.content).toBe('Old body');
        const reply = api.messages[api.messages.length - 1];
        expect(reply.summary?.truncated).toEqual(['content']);
        expect(reply.error).toMatch(/cut off/);
    });

    it('rolls back a streamed value that fails final validation', async () => {
        const s = controllableResponse();
        sendMock.mockResolvedValue(s.response);
        await act(async () => api.send('go'));
        await act(async () => { s.push(`${FENCE}\n<<field:content>>\nHi {{broken\n<</field>>\n\`\`\``); s.end(); });
        await flush(250);
        expect(values.content).toBe('Old body');
        expect(api.messages[api.messages.length - 1].summary?.rejected.content).toMatch(/Unbalanced/);
    });

    it('Undo restores the previous values', async () => {
        const s = controllableResponse();
        sendMock.mockResolvedValue(s.response);
        await act(async () => api.send('go'));
        await act(async () => { s.push(`${FENCE}\n{"changes":{"name":"New","description":"D"}}\n\`\`\``); s.end(); });
        await flush(200);
        expect(values.name).toBe('New');
        const id = api.messages[api.messages.length - 1].id;
        await act(async () => api.undo(id));
        expect(values.name).toBe('Old');
        expect(values.description).toBe('');
        expect(api.messages[api.messages.length - 1].undone).toBe(true);
        expect(api.hasUnsavedAiChanges).toBe(false);
    });

    it('Stop keeps completed fields and drops a half-written long field', async () => {
        const s = controllableResponse();
        sendMock.mockImplementation((_e: string, _b: unknown, signal: AbortSignal) => {
            signal.addEventListener('abort', () => { try { s.end(); } catch { /* closed */ } });
            return Promise.resolve(s.response);
        });
        await act(async () => api.send('go'));
        await act(async () => { s.push(`${FENCE}\n{"changes":{"name":"Done"}}\n<<field:content>>\nhalf`); });
        await flush(200);
        await act(async () => api.stop());
        await flush(200);
        expect(api.isStreaming).toBe(false);
        expect(values.name).toBe('Done');
        expect(values.content).toBe('Old body');
        expect(api.messages[api.messages.length - 1].error).toBeUndefined();
    });

    it('shows a readable error when the request fails', async () => {
        sendMock.mockResolvedValue(new Response('Rate limit reached', { status: 429 }));
        await act(async () => api.send('go'));
        await flush(50);
        const reply = api.messages[api.messages.length - 1];
        expect(reply.error).toBe('Rate limit reached');
        expect(api.isStreaming).toBe(false);
        expect(values.name).toBe('Old');
    });

    it('tells the model about manual edits on the next turn', async () => {
        const s1 = controllableResponse();
        sendMock.mockResolvedValueOnce(s1.response);
        await act(async () => api.send('first'));
        await act(async () => { s1.push('Ok.'); s1.end(); });
        await flush(150);
        await act(async () => setForm({ description: 'typed by hand' }));
        const s2 = controllableResponse();
        sendMock.mockResolvedValueOnce(s2.response);
        await act(async () => api.send('second'));
        const body = sendMock.mock.calls[1][1];
        const last = body.messages[body.messages.length - 1].content;
        expect(last).toContain('edited these fields by hand since your last reply: description');
        expect(last).toContain('"description": "typed by hand"');
        s2.end();
        await flush(150);
    });
});
