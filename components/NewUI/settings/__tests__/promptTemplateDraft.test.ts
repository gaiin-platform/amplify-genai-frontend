import { describe, expect, it } from 'vitest';
import { Prompt } from '@/types/prompt';
import { createTemplateDraft, upsertPrompt } from '../promptTemplateDraft';

const saved = (id: string, name: string): Prompt => ({ id, name, description: '', content: 'x', folderId: null } as Prompt);

describe('createTemplateDraft', () => {
    it('starts with an empty name so the editor placeholder shows', () => {
        const draft = createTemplateDraft();
        expect(draft.name).toBe('');
        expect(draft.description).toBe('');
        expect(draft.content).toBe('');
    });

    it('gives every draft its own id', () => {
        expect(createTemplateDraft().id).not.toBe(createTemplateDraft().id);
    });
});

describe('upsertPrompt', () => {
    it('appends a draft that is not in the store yet, without mutating the input', () => {
        const existing = [saved('a', 'A'), saved('b', 'B')];
        const draft = { ...createTemplateDraft(), name: 'New' };
        const next = upsertPrompt(existing, draft);
        expect(next).toHaveLength(3);
        expect(next[2]).toBe(draft);
        expect(existing).toHaveLength(2);
    });

    it('replaces an existing prompt in place', () => {
        const existing = [saved('a', 'A'), saved('b', 'B')];
        const edited = saved('a', 'A renamed');
        expect(upsertPrompt(existing, edited)).toEqual([edited, existing[1]]);
    });

    it('does not duplicate a template that was already saved', () => {
        const draft = { ...createTemplateDraft(), name: 'New' };
        const once = upsertPrompt([], draft);
        const twice = upsertPrompt(once, { ...draft, name: 'New 2' });
        expect(twice).toHaveLength(1);
        expect(twice[0].name).toBe('New 2');
    });
});
