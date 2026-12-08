import { describe, it, expect } from 'vitest';
import { planApply, planRevert, sameValue } from '../formCopilotProvenance';

const base = { name: 'Old', content: 'Body', tags: ['a'] };

describe('planApply', () => {
    it('applies changed fields when nobody touched them', () => {
        const p = planApply({ proposed: { name: 'New' }, turnStart: base, aiWrites: {}, current: base, userClaimed: new Set() });
        expect(p.toApply).toEqual({ name: 'New' });
        expect(p.newlyClaimed).toEqual([]);
    });

    it('skips the focused field without claiming it', () => {
        const p = planApply({ proposed: { name: 'New' }, turnStart: base, aiWrites: {}, current: base, userClaimed: new Set(), focusedField: 'name' });
        expect(p.toApply).toEqual({});
        expect(p.deferred).toEqual(['name']);
    });

    it('claims a field the user edited after the request was sent', () => {
        const p = planApply({ proposed: { name: 'New' }, turnStart: base, aiWrites: {}, current: { ...base, name: 'Typed' }, userClaimed: new Set() });
        expect(p.toApply).toEqual({});
        expect(p.newlyClaimed).toEqual(['name']);
    });

    it('claims a field the user edited after the AI wrote it', () => {
        const p = planApply({
            proposed: { content: 'Body grown more' },
            turnStart: base,
            aiWrites: { content: ['Body grown'] },
            current: { ...base, content: 'Body grown — user tweak' },
            userClaimed: new Set(),
        });
        expect(p.newlyClaimed).toEqual(['content']);
    });

    it('does not mistake a not-yet-rendered earlier AI write for a user edit', () => {
        // Form still shows the first AI write while the second is pending a re-render.
        const p = planApply({
            proposed: { content: 'abc' },
            turnStart: { content: '' },
            aiWrites: { content: ['a', 'ab'] },
            current: { content: 'a' },
            userClaimed: new Set(),
        });
        expect(p.newlyClaimed).toEqual([]);
        expect(p.toApply).toEqual({ content: 'abc' });
    });

    it('never writes a claimed field again in the same turn', () => {
        const p = planApply({ proposed: { name: 'New' }, turnStart: base, aiWrites: {}, current: base, userClaimed: new Set(['name']) });
        expect(p.toApply).toEqual({});
    });

    it('skips values that are already in place', () => {
        const p = planApply({ proposed: { tags: ['a'] }, turnStart: base, aiWrites: {}, current: base, userClaimed: new Set() });
        expect(p.toApply).toEqual({});
    });
});

describe('planRevert', () => {
    it('restores untouched AI writes to their start value', () => {
        const r = planRevert({ fields: ['name'], turnStart: base, aiWrites: { name: ['New'] }, current: { ...base, name: 'New' } });
        expect(r.restore).toEqual({ name: 'Old' });
    });

    it('leaves a field the user changed after the AI wrote it', () => {
        const r = planRevert({ fields: ['name'], turnStart: base, aiWrites: { name: ['New'] }, current: { ...base, name: 'Mine' } });
        expect(r.restore).toEqual({});
        expect(r.skipped).toEqual(['name']);
    });

    it('ignores fields the turn never wrote', () => {
        const r = planRevert({ fields: ['content'], turnStart: base, aiWrites: {}, current: base });
        expect(r.restore).toEqual({});
    });
});

describe('sameValue', () => {
    it('treats undefined, null and empty string alike for form fields', () => {
        expect(sameValue(undefined, '')).toBe(true);
        expect(sameValue(null, '')).toBe(true);
        expect(sameValue(['a'], ['a'])).toBe(true);
        expect(sameValue('a', 'b')).toBe(false);
    });
});
