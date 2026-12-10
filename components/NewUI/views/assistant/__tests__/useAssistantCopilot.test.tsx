// @vitest-environment jsdom
/**
 * Drives the real useAssistantCopilot (+ useFormCopilot) against a fake streamed reply
 * and a fake modal state, checking how AI values map onto the modal's own state:
 * text, comma-separated tags, library documents (add + remove via the modal's helpers),
 * skills, enforced model, Undo, and that side effects only happen on Add.
 */
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot, Root } from 'react-dom/client';

const sendMock = vi.fn();
vi.mock('@/services/chatService', () => ({ sendChatRequestWithDocuments: (...a: unknown[]) => sendMock(...a) }));
vi.mock('@/services/fileService', () => ({
    queryUserFiles: vi.fn(async () => ({ success: true, data: { items: [
        { id: 'lib/apa.pdf', name: 'APA 7 guide.pdf', type: 'application/pdf', data: { metadata: {} } },
    ] } })),
}));
vi.mock('@/services/skillsService', () => ({
    getUserSkills: vi.fn(async () => ({ success: true, data: [{ id: 'skill-cite', name: 'Citations', description: '', isEnabled: true }] })),
}));
vi.mock('@/components/Home/home.context', async () => {
    const React = await import('react');
    return { default: React.createContext({ state: { chatEndpoint: 'https://chat.example', defaultAccount: { id: 'acct' } }, getDefaultModel: () => ({ id: 'm', name: 'M' }) }) };
});

import { useAssistantCopilot, AssistantCopilotState } from '../useAssistantCopilot';
import type { UseFormCopilot } from '@/components/NewUI/shared/formCopilot/useFormCopilot';
import type { AttachedDocument } from '@/types/attacheddocument';

const FENCE = '```amplify-patch';

function stream(text: string) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode(text)); c.close(); } }), { status: 200 });
}

let api: UseFormCopilot;
let st: AssistantCopilotState;
const added: string[] = [];
const removed: string[] = [];
const websites: string[] = [];

const Harness: React.FC = () => {
    const [name, setName] = useState('Old');
    const [description, setDescription] = useState('');
    const [instructions, setInstructions] = useState('Old instructions');
    const [disclaimer, setDisclaimer] = useState('');
    const [tags, setTags] = useState('legacy');
    const [conversationTags, setConversationTags] = useState('');
    const [dataSources, setDataSources] = useState<AttachedDocument[]>([
        { id: 'old/doc.pdf', name: 'Old doc.pdf', raw: null, type: 'application/pdf', data: '' },
        { id: 'https://site.org/', name: 'https://site.org/', raw: null, type: 'website/url', data: '' },
    ]);
    const [selectedSkills, setSelectedSkills] = useState<any[]>([]);
    const [enforceModel, setEnforceModel] = useState(false);
    const [enforcedModelId, setEnforcedModelId] = useState<string | undefined>();
    const [effortLevel, setEffortLevel] = useState<any>('off');
    const [selectedApis, setSelectedApis] = useState<any[]>([]);
    st = {
        name, setName, description, setDescription, instructions, setInstructions, disclaimer, setDisclaimer,
        tags, setTags, conversationTags, setConversationTags, dataSources,
        addLibraryFiles: (files) => { files.forEach((f) => added.push(f.id)); setDataSources((p) => [...p, ...files.map((f) => ({ id: f.id, name: f.name, raw: null, type: f.type, data: '' }))]); },
        removeDataSources: (r) => { r.forEach((d) => removed.push(d.id)); setDataSources((p) => p.filter((d) => !r.includes(d))); },
        selectedSkills, setSelectedSkills, enforceModel, setEnforceModel, enforcedModelId, setEnforcedModelId, effortLevel, setEffortLevel,
        selectedApis, setSelectedApis: (fn) => setSelectedApis(fn), availableApis: null, requestTools: () => {},
        websiteUrls: [{ url: 'https://site.org/' }], addWebsite: (u) => websites.push(u),
        enableEmailEvents: false, setupEmailEvents: () => {}, accessSummary: 'Private',
    };
    const { copilot } = useAssistantCopilot({
        mode: 'edit', active: true, state: st,
        models: [{ id: 'model-a', name: 'Model A', supportsReasoning: true } as any],
        chatEndpoint: 'https://chat.example',
        flags: { skills: true, integrations: false, websiteUrls: true, emailEvents: false },
    });
    api = copilot;
    return null;
};

let root: Root;
let host: HTMLElement;
const settle = async (ms = 250) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

beforeEach(async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    sendMock.mockReset();
    added.length = 0; removed.length = 0; websites.length = 0;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(<Harness />); });
    await settle(30); // option lists load
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('useAssistantCopilot', () => {
    it('shows the AI the library, skills and models, and the read-only access', async () => {
        sendMock.mockResolvedValue(stream('Ok.'));
        await act(async () => api.send('hi'));
        await settle();
        const body = sendMock.mock.calls[0][1];
        expect(body.prompt).toContain('- lib/apa.pdf — APA 7 guide.pdf');
        expect(body.prompt).toContain('- skill-cite — Citations');
        expect(body.prompt).toContain('- model-a — Model A');
        const last = body.messages[body.messages.length - 1].content;
        expect(last).toContain('"documents": [\n    "old/doc.pdf"\n  ]');
        expect(last).toContain('"access": "Private"');
    });

    it('maps text, tags, documents, skills and model onto the modal state', async () => {
        sendMock.mockResolvedValue(stream([
            'Updated.', FENCE,
            '{"changes":{"name":"Thesis reviewer","tags":["writing","apa"],"documents":["lib/apa.pdf"],"skills":["skill-cite"],"model":"model-a","effort":"high"}}',
            '<<field:instructions>>', 'You review thesis chapters.', '<</field>>', '```',
        ].join('\n')));
        await act(async () => api.send('make it a thesis reviewer'));
        await settle();
        expect(st.name).toBe('Thesis reviewer');
        expect(st.instructions).toBe('You review thesis chapters.');
        expect(st.tags).toBe('writing, apa');
        expect(added).toEqual(['lib/apa.pdf']);
        expect(removed).toEqual(['old/doc.pdf']);
        // The website source is not a "document" and is left alone.
        expect(st.dataSources.map((d) => d.id).sort()).toEqual(['https://site.org/', 'lib/apa.pdf']);
        expect(st.selectedSkills.map((s: any) => s.skillId)).toEqual(['skill-cite']);
        expect(st.enforceModel).toBe(true);
        expect(st.enforcedModelId).toBe('model-a');
        expect(st.effortLevel).toBe('high');
        expect(api.messages[api.messages.length - 1].summary?.applied.sort())
            .toEqual(['documents', 'effort', 'instructions', 'model', 'name', 'skills', 'tags']);
    });

    it('Undo restores the previous documents and model', async () => {
        sendMock.mockResolvedValue(stream(`${FENCE}\n{"changes":{"documents":["old/doc.pdf","lib/apa.pdf"],"model":"model-a"}}\n\`\`\``));
        await act(async () => api.send('attach the APA guide'));
        await settle();
        expect(st.dataSources.map((d) => d.id)).toContain('lib/apa.pdf');
        await act(async () => api.undo(api.messages[api.messages.length - 1].id));
        await settle(30);
        expect(st.dataSources.map((d) => d.id)).not.toContain('lib/apa.pdf');
        expect(st.enforceModel).toBe(false);
    });

    it('rejects access changes and unknown documents without touching the form', async () => {
        sendMock.mockResolvedValue(stream(`${FENCE}\n{"changes":{"accessType":"managed","documents":["evil/secret.pdf"]}}\n\`\`\``));
        await act(async () => api.send('share it publicly'));
        await settle();
        const sum = api.messages[api.messages.length - 1].summary!;
        expect(Object.keys(sum.rejected).sort()).toEqual(['accessType', 'documents']);
        expect(added).toEqual([]);
        expect(removed).toEqual([]);
    });

    it('adds a suggested website only when the user presses Add', async () => {
        sendMock.mockResolvedValue(stream(`Try this.\n${FENCE}\n{"changes":{},"suggestions":{"websites":[{"url":"https://apa.org/guide","reason":"style rules"}]}}\n\`\`\``));
        await act(async () => api.send('use the APA website'));
        await settle();
        const msg = api.messages[api.messages.length - 1];
        expect(msg.suggestions?.map((s) => s.id)).toEqual(['https://apa.org/guide']);
        expect(websites).toEqual([]);
        await act(async () => api.resolveSuggestion(msg.id, 'websites', 'https://apa.org/guide', 'add'));
        expect(websites).toEqual(['https://apa.org/guide']);
        expect(api.messages[api.messages.length - 1].suggestions?.[0].status).toBe('added');
        expect(api.hasUnsavedAiChanges).toBe(true);
    });
});
