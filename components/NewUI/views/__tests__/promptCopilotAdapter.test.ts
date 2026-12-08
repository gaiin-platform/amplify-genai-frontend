import { describe, it, expect } from 'vitest';
import { validatePromptChanges, PROMPT_NAME_MAX } from '../promptCopilotAdapter';
import { buildVarSyntax, findVariableProblems, replaceVarInContent, syncVarOptions } from '../promptVariableSyntax';

describe('validatePromptChanges', () => {
    it('accepts the three fields and normalises short text', () => {
        const r = validatePromptChanges({ name: '  Essay   feedback ', description: 'Use it\nfor essays', content: 'Grade {{essay:file}}' });
        expect(r.valid).toEqual({ name: 'Essay feedback', description: 'Use it for essays', content: 'Grade {{essay:file}}' });
        expect(r.rejected).toEqual({});
    });

    it('rejects fields the AI may not touch, without blocking the rest', () => {
        const r = validatePromptChanges({ name: 'Ok', folderId: 'f1', type: 'root', data: {} });
        expect(r.valid).toEqual({ name: 'Ok' });
        expect(Object.keys(r.rejected).sort()).toEqual(['data', 'folderId', 'type']);
    });

    it('rejects wrong types, empty names and over-long values', () => {
        const r = validatePromptChanges({ name: '   ', description: 42, content: 'x'.repeat(40_000) });
        expect(r.valid).toEqual({});
        expect(Object.keys(r.rejected).sort()).toEqual(['content', 'description', 'name']);
        expect(validatePromptChanges({ name: 'x'.repeat(PROMPT_NAME_MAX + 1) }).rejected.name).toBeDefined();
    });

    it('rejects broken placeholders only on the final pass', () => {
        expect(validatePromptChanges({ content: 'Hi {{topic' }).rejected.content).toMatch(/Unbalanced/);
        expect(validatePromptChanges({ content: 'Hi {{topic' }, true).valid.content).toBe('Hi {{topic');
        expect(validatePromptChanges({ content: 'Hi {{x:colour}}' }).rejected.content).toMatch(/Unknown variable type/);
    });
});

describe('promptVariableSyntax (moved from the modal — behaviour unchanged)', () => {
    it('builds the four syntaxes', () => {
        expect(buildVarSyntax('a', 'text', false)).toBe('{{a}}');
        expect(buildVarSyntax('a', 'text', true)).toBe('{{a:text(optional:true)}}');
        expect(buildVarSyntax('a', 'file', false)).toBe('{{a:file}}');
        expect(buildVarSyntax('a', 'file', true)).toBe('{{a:file(optional:true)}}');
    });

    it('replaces every occurrence of a variable', () => {
        expect(replaceVarInContent('{{a}} and {{ a:file }}', 'a', '{{a:file}}')).toBe('{{a:file}} and {{a:file}}');
    });

    it('syncs options with content, keeping existing choices', () => {
        const first = syncVarOptions('{{a}} {{b:file(optional:true)}}', []);
        expect(first).toEqual([
            { name: 'a', type: 'text', optional: false },
            { name: 'b', type: 'file', optional: true },
        ]);
        const kept = syncVarOptions('{{b}}', [{ name: 'b', type: 'file', optional: true }]);
        expect(kept).toEqual([{ name: 'b', type: 'file', optional: true }]);
    });

    it('finds no problems in valid templates', () => {
        expect(findVariableProblems('Summarise {{Article}} in {{Word Limit}} words. {{doc:file(optional:true)}}')).toEqual([]);
    });
});
