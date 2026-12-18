import { describe, expect, it } from 'vitest';
import { appendAssistantDisclaimer } from '../assistantDisclaimer';

describe('appendAssistantDisclaimer', () => {
    it('appends after a blank line', () => expect(appendAssistantDisclaimer('answer', 'Verify this.')).toBe('answer\n\nVerify this.'));
    it('is a no-op without a usable disclaimer', () => {
        for (const d of [undefined, null, '', 42]) expect(appendAssistantDisclaimer('answer', d)).toBe('answer');
    });
});
