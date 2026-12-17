import { describe, expect, it } from 'vitest';
import {
    interpretShareResult,
    joinEmails,
    noneSignedInMessage,
    partialSignedInMessage,
} from '../shareOutcome';

const emails = ['Ann@x.com', 'bob@x.com', 'cy@x.com'];
const sentAs = ['ann', 'bob@x.com', 'cy'];

describe('interpretShareResult', () => {
    it('full success when nothing is invalid (or an older backend sends no list)', () => {
        for (const r of [{ success: true, invalidUsers: [] }, { success: true }]) {
            expect(interpretShareResult(r, emails, sentAs)).toEqual({
                status: 'all',
                reached: emails,
                notSignedIn: [],
            });
        }
    });

    it('partial: maps invalid usernames AND raw emails back to the typed addresses, case-insensitively', () => {
        const out = interpretShareResult({ success: true, invalidUsers: ['ANN', 'bob@x.com'] }, emails, sentAs);
        expect(out.status).toBe('partial');
        expect(out.notSignedIn).toEqual(['Ann@x.com', 'bob@x.com']);
        expect(out.reached).toEqual(['cy@x.com']);
    });

    it('none: failure listing every recipient as invalid', () => {
        const out = interpretShareResult(
            { success: false, message: 'No valid users to share with.', invalidUsers: ['ann', 'bob@x.com', 'cy'] },
            emails,
            sentAs,
        );
        expect(out).toEqual({ status: 'none', reached: [], notSignedIn: emails });
    });

    it('none: older backend that only sends the message', () => {
        const out = interpretShareResult({ success: false, message: 'No valid users to share with.' }, emails, sentAs);
        expect(out.status).toBe('none');
        expect(out.notSignedIn).toEqual(emails);
    });

    it('failed: any other failure stays generic', () => {
        expect(interpretShareResult({ success: false, message: 'Error sharing: boom' }, emails, sentAs).status).toBe('failed');
        expect(interpretShareResult(undefined, emails, sentAs).status).toBe('failed');
    });

    it('ignores junk in invalidUsers', () => {
        const out = interpretShareResult({ success: true, invalidUsers: [null, 5, {}, ''] }, emails, sentAs);
        expect(out.status).toBe('all');
    });
});

describe('messages', () => {
    it('joins addresses in plain English', () => {
        expect(joinEmails(['a'])).toBe('a');
        expect(joinEmails(['a', 'b'])).toBe('a and b');
        expect(joinEmails(['a', 'b', 'c'])).toBe('a, b and c');
    });
    it('agrees in number', () => {
        expect(noneSignedInMessage(['a@x.com'])).toContain('a@x.com hasn’t signed in');
        expect(noneSignedInMessage(['a@x.com', 'b@x.com'])).toContain('a@x.com and b@x.com haven’t signed in');
        expect(partialSignedInMessage(['a@x.com'])).toBe('Not shared with a@x.com — they haven’t signed in to Amplify yet.');
    });
});

describe('System IDs', () => {
    const ids = ['TDX-iPaas-150125'];

    it('are matched back from invalidUsers case-sensitively-agnostic like addresses', () => {
        const out = interpretShareResult(
            { success: false, message: 'No valid users to share with.', invalidUsers: ['TDX-iPaas-150125'] },
            ids,
            ids,
        );
        expect(out).toEqual({ status: 'none', reached: [], notSignedIn: ids });
    });

    it('a System ID that is not valid is not described as someone who has not signed in', () => {
        const none = noneSignedInMessage(ids);
        expect(none).toBe(
            'TDX-iPaas-150125 isn’t a valid System ID. Check it against the System ID shown on its API key.',
        );
        expect(none).not.toMatch(/signed in/);
        expect(partialSignedInMessage(ids)).toMatch(/^Not shared with TDX-iPaas-150125 isn’t a valid System ID/);
    });

    it('people and System IDs in one list each get their own wording', () => {
        const mixed = ['a@x.com', 'TDX-iPaas-150125', 'THK-265484'];
        const none = noneSignedInMessage(mixed);
        expect(none).toContain('a@x.com hasn’t signed in to Amplify yet.');
        expect(none).toContain('TDX-iPaas-150125 and THK-265484 aren’t valid System IDs.');
        expect(partialSignedInMessage(mixed)).toContain('Not shared with a@x.com — they haven’t signed in');
    });

    it('leaves the wording for addresses alone', () => {
        expect(noneSignedInMessage(['a@x.com'])).toContain('a@x.com hasn’t signed in');
    });
});
