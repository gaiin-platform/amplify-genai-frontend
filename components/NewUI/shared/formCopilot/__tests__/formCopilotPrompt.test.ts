import { describe, it, expect } from 'vitest';
import { buildRequestMessages, buildSystemPrompt, capSnapshot, SNAPSHOT_TEXT_LIMIT } from '../formCopilotPrompt';
import { createPromptCopilotAdapter } from '@/components/NewUI/views/promptCopilotAdapter';
import type { CopilotMessage } from '../formCopilotTypes';

const adapter = createPromptCopilotAdapter({
    mode: 'edit',
    getValues: () => ({ name: 'Live name', description: '', content: 'Live body' }),
    setValues: () => {},
});

describe('buildSystemPrompt', () => {
    it('lists the fields, the patch format and the no-save rule', () => {
        const s = buildSystemPrompt(adapter);
        expect(s).toContain('edit an existing prompt template');
        expect(s).toContain('- content (Prompt; long text — send in a <<field:content>> section');
        expect(s).toContain('```amplify-patch');
        expect(s).toMatch(/cannot save/i);
        expect(s).toContain('{{name:file}}');
    });
});

describe('buildRequestMessages', () => {
    const history: CopilotMessage[] = [
        { id: '1', role: 'user', content: 'Make a summary template' },
        { id: '2', role: 'assistant', content: 'Done.', summary: { applied: ['name', 'content'], keptUserEdit: [], rejected: {}, truncated: [] } },
        { id: '3', role: 'user', content: 'Shorter please' },
    ];

    it('puts the live snapshot on the latest user message only', () => {
        const msgs = buildRequestMessages(history, adapter, []);
        expect(msgs).toHaveLength(3);
        expect(msgs[0].content).toBe('Make a summary template');
        expect(msgs[2].content).toContain('Shorter please');
        expect(msgs[2].content).toContain('"name": "Live name"');
    });

    it('compacts earlier assistant turns to a changed-fields note', () => {
        const msgs = buildRequestMessages(history, adapter, []);
        expect(msgs[1].content).toBe('Done.\n(changed: Name, Prompt)');
    });

    it('tells the model which fields the user edited by hand', () => {
        const msgs = buildRequestMessages(history, adapter, ['description']);
        expect(msgs[2].content).toContain('edited these fields by hand since your last reply: description');
    });

    it('drops pending turns and empty error turns', () => {
        const msgs = buildRequestMessages([
            { id: 'a', role: 'user', content: 'hi' },
            { id: 'b', role: 'assistant', content: '', error: 'boom' },
            { id: 'c', role: 'user', content: 'again' },
        ], adapter, []);
        expect(msgs.map((m) => m.role)).toEqual(['user', 'user']);
    });
});

describe('capSnapshot', () => {
    it('caps long text and long arrays', () => {
        const big = 'x'.repeat(SNAPSHOT_TEXT_LIMIT + 10);
        const out = capSnapshot({ t: big, a: Array.from({ length: 60 }, (_, i) => i) });
        expect((out.t as string).length).toBeLessThan(big.length + 60);
        expect(out.t as string).toContain('[truncated, 10 more characters]');
        expect((out.a as unknown[]).length).toBe(51);
    });
});
