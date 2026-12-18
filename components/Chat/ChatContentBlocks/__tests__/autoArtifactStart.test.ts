import { describe, expect, it } from 'vitest';
import { decideArtifactStart } from '../autoArtifactStart';

const base = { ready: true, alreadyPrompted: false, artifactStatus: undefined, artifactIsStreaming: false, messageIsStreaming: false };

describe('decideArtifactStart', () => {
    it('waits (without consuming the one-shot) while the message is still streaming', () => {
        expect(decideArtifactStart({ ...base, ready: false })).toBe('wait');
    });

    it('starts when the live block is ready: the instance that mounted mid-stream and was never remounted', () => {
        // mount: ready=false -> wait; later ready flips to true on the same instance -> start
        expect(decideArtifactStart({ ...base, ready: false })).toBe('wait');
        expect(decideArtifactStart({ ...base, ready: true })).toBe('start');
    });

    it('starts when a fresh block mounts already ready (previous behaviour)', () => {
        expect(decideArtifactStart(base)).toBe('start');
    });

    it('never starts twice', () => {
        expect(decideArtifactStart({ ...base, alreadyPrompted: true })).toBe('skip');
        expect(decideArtifactStart({ ...base, alreadyPrompted: true, ready: false })).toBe('skip');
    });

    it('skips a message that already has an artifact status (history, running, finished)', () => {
        for (const artifactStatus of ['RUNNING', 'COMPLETE', 'STOPPED', 'CANCELLED', 'INCOMPLETE', 'RETRY']) {
            expect(decideArtifactStart({ ...base, artifactStatus })).toBe('skip');
        }
    });

    it('skips while another artifact or reply is streaming', () => {
        expect(decideArtifactStart({ ...base, artifactIsStreaming: true })).toBe('skip');
        expect(decideArtifactStart({ ...base, messageIsStreaming: true })).toBe('skip');
    });
});
