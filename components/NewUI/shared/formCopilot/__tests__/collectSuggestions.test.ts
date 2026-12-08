import { describe, it, expect, vi } from 'vitest';

vi.mock('@/services/chatService', () => ({ sendChatRequestWithDocuments: vi.fn() }));
vi.mock('@/components/Home/home.context', async () => {
    const React = await import('react');
    return { default: React.createContext({ state: {}, getDefaultModel: () => ({}) }) };
});

import { collectSuggestions } from '../useFormCopilot';
import { buildSystemPrompt } from '../formCopilotPrompt';
import type { FormCopilotAdapter } from '../formCopilotTypes';

const adapter: FormCopilotAdapter = {
    kind: 'assistant', mode: 'create', objectLabel: 'assistant', fields: [],
    getSnapshot: () => ({}), validate: () => ({ valid: {}, rejected: {} }), apply: () => {},
    describeContext: () => 'Tools you may suggest: readEmail',
    suggestions: [{
        kind: 'integrations', label: 'Suggested tool', shape: '{"id":"<tool id>","reason":"…"}',
        validate: (raw: any) => (raw && raw.id === 'readEmail' ? { kind: 'integrations', id: 'readEmail', title: 'Read email', reason: raw.reason } : null),
        apply: () => {},
    }],
};

describe('collectSuggestions', () => {
    it('keeps only items the adapter validates, deduped, with pending status', () => {
        const out = collectSuggestions(adapter, {
            integrations: [{ id: 'readEmail', reason: 'inbox' }, { id: 'readEmail' }, { id: 'deleteEverything' }],
            accessType: [{ id: 'public' }],
        });
        expect(out).toEqual([{ kind: 'integrations', id: 'readEmail', title: 'Read email', reason: 'inbox', status: 'pending' }]);
    });

    it('ignores a non-array kind', () => {
        expect(collectSuggestions(adapter, { integrations: { id: 'readEmail' } })).toEqual([]);
    });
});

describe('buildSystemPrompt with suggestions and context', () => {
    it('describes the suggestion kinds and appends live context', () => {
        const s = buildSystemPrompt(adapter);
        expect(s).toContain('"integrations": array of {"id":"<tool id>","reason":"…"}');
        expect(s).toContain('under "suggestions" (never under "changes")');
        expect(s.trim().endsWith('Tools you may suggest: readEmail')).toBe(true);
    });
});
