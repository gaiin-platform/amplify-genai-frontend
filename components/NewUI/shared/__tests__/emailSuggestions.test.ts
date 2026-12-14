import { describe, expect, it } from 'vitest';
import {
    isSystemIdQuery,
    looksLikeEmail,
    looksLikeRecipient,
    looksLikeSystemId,
    rankSystemIdSuggestions,
    recipientsForDisplay,
    resolveEmailForUsername,
    resolveUsernameForEmail,
    systemIdQuery,
} from '../emailSuggestions';

const UUID_A = '4488a448-60f1-7015-9d03-0b67b9fdf5ce';
const UUID_B = '1111aaaa-2222-3333-4444-555566667777';
const UUID_C = '99999999-8888-7777-6666-555555555555';

const users = { [UUID_A]: 'Ann@x.com', [UUID_B]: 'bob@x.com' };

describe('resolveEmailForUsername', () => {
    it('maps a stored username (Cognito id) to its address', () => {
        expect(resolveEmailForUsername(UUID_A, users)).toBe('Ann@x.com');
    });

    it('matches the username case-insensitively', () => {
        expect(resolveEmailForUsername(UUID_A.toUpperCase(), users)).toBe('Ann@x.com');
    });

    it('returns an address that is already an address', () => {
        expect(resolveEmailForUsername('cy@x.com', users)).toBe('cy@x.com');
        expect(resolveEmailForUsername('cy@x.com', null)).toBe('cy@x.com');
    });

    it('returns "" for an unmapped id, so a raw UUID is never shown', () => {
        expect(resolveEmailForUsername(UUID_C, users)).toBe('');
        expect(resolveEmailForUsername(UUID_C, undefined)).toBe('');
    });

    it('ignores a map value that is itself a raw UUID', () => {
        expect(resolveEmailForUsername(UUID_C, { [UUID_C]: UUID_C })).toBe('');
    });

    it('returns "" for empty or non-string input', () => {
        expect(resolveEmailForUsername('', users)).toBe('');
        expect(resolveEmailForUsername('   ', users)).toBe('');
        expect(resolveEmailForUsername(undefined as unknown as string, users)).toBe('');
    });

    it('round-trips with resolveUsernameForEmail', () => {
        const username = resolveUsernameForEmail('bob@x.com', users);
        expect(username).toBe(UUID_B);
        expect(resolveEmailForUsername(username, users)).toBe('bob@x.com');
    });
});

describe('recipientsForDisplay', () => {
    it('lists resolved addresses', () => {
        expect(recipientsForDisplay([UUID_A, UUID_B], users)).toEqual(['Ann@x.com', 'bob@x.com']);
    });

    it('counts unresolved ids instead of showing them', () => {
        expect(recipientsForDisplay([UUID_A, UUID_C], users)).toEqual(['Ann@x.com', '1 more']);
        expect(recipientsForDisplay([UUID_C], users)).toEqual(['1 person']);
        expect(recipientsForDisplay([UUID_C, '99999999-0000-0000-0000-000000000000'], users)).toEqual(['2 people']);
    });

    it('works before the user map has loaded', () => {
        expect(recipientsForDisplay([UUID_A], undefined)).toEqual(['1 person']);
        expect(recipientsForDisplay(['cy@x.com'], undefined)).toEqual(['cy@x.com']);
    });

    it('handles a missing list', () => {
        expect(recipientsForDisplay(undefined, users)).toEqual([]);
        expect(recipientsForDisplay([], users)).toEqual([]);
    });
});

describe('System IDs (System API keys)', () => {
    it('recognizes the shapes the backend accepts', () => {
        for (const id of [
            'TDX-iPaas-150125',
            'THK-265484',
            'Team-Alpha-42',
            'Engineering_3f2b8a10-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
        ]) {
            expect(looksLikeSystemId(id), id).toBe(true);
            expect(looksLikeRecipient(id), id).toBe(true);
        }
    });

    it('is not an email, and is rejected for things that are neither', () => {
        expect(looksLikeEmail('TDX-iPaas-150125')).toBe(false);
        for (const text of ['', '   ', 'ann', 'TDX-iPaas', '-150125', 'ann smith-12', 'a@x.com']) {
            expect(looksLikeSystemId(text), text).toBe(false);
        }
        expect(looksLikeRecipient('a@x.com')).toBe(true);
        expect(looksLikeRecipient('not a person')).toBe(false);
        expect(looksLikeSystemId(undefined as unknown as string)).toBe(false);
    });

    it('never treats a bare user id as a System ID, even when its last segment is all digits', () => {
        const uuidEndingInDigits = 'a1b2c3d4-1234-5678-9abc-123456789012';
        expect(looksLikeSystemId(uuidEndingInDigits)).toBe(false);
        expect(resolveEmailForUsername(uuidEndingInDigits, users)).toBe('');
    });

    it('is shown as typed, never as "1 person", and case is kept', () => {
        expect(resolveEmailForUsername('TDX-iPaas-150125', users)).toBe('TDX-iPaas-150125');
        expect(recipientsForDisplay(['TDX-iPaas-150125', UUID_A], users)).toEqual([
            'TDX-iPaas-150125',
            'Ann@x.com',
        ]);
    });

    it('is sent to the share API unchanged when no username is mapped', () => {
        expect(resolveUsernameForEmail('TDX-iPaas-150125', users)).toBe('TDX-iPaas-150125');
    });
});

describe('System ID "@" suggestions', () => {
    const ids = ['Teams-Assistant-422731', 'TDX-iPaas-150125', 'Reports_9f1c2d3e-0000-4000-8000-000000000001'];

    it('treats a leading @ as the System ID trigger', () => {
        expect(isSystemIdQuery('@')).toBe(true);
        expect(isSystemIdQuery('  @tea')).toBe(true);
        expect(isSystemIdQuery('me@x.edu')).toBe(false);
        expect(systemIdQuery('@ Tea')).toBe('Tea');
    });

    it('lists every id for a bare @, minus the ones already chosen', () => {
        expect(rankSystemIdSuggestions(ids, '', ['TDX-iPaas-150125'])).toEqual([ids[0], ids[2]]);
    });

    it('puts prefix matches before contains matches, case-insensitively, without altering case', () => {
        expect(rankSystemIdSuggestions(ids, 'tea')).toEqual(['Teams-Assistant-422731']);
        expect(rankSystemIdSuggestions(ids, 'ipaas')).toEqual(['TDX-iPaas-150125']);
        expect(rankSystemIdSuggestions(['A-x-1', 'b-A-2'], 'a')).toEqual(['A-x-1', 'b-A-2']);
    });

    it('never throws on junk and de-duplicates', () => {
        expect(rankSystemIdSuggestions(['A-1', 'A-1', '' as any], '')).toEqual(['A-1']);
        expect(rankSystemIdSuggestions([], 'x')).toEqual([]);
    });
});
