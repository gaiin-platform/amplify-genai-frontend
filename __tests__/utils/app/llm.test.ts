import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/chatService', () => ({
    sendChatRequestWithDocuments: vi.fn(),
}));

import { sendChatRequestWithDocuments } from '@/services/chatService';
import { promptForData } from '@/utils/app/llm';
import { Model } from '@/types/model';

const model = { id: 'test-model' } as Model;
const send = vi.mocked(sendChatRequestWithDocuments);

afterEach(() => {
    vi.restoreAllMocks();
    send.mockReset();
});

describe('promptForData', () => {
    it('returns the collected text of a successful response', async () => {
        send.mockResolvedValue(new Response('Hello there', { status: 200 }));

        expect(await promptForData('endpoint', [], model, 'prompt')).toBe('Hello there');
    });

    it('returns null for a failed response instead of the error text', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        send.mockResolvedValue(new Response('Invalid model: test-model', { status: 500 }));

        expect(await promptForData('endpoint', [], model, 'prompt')).toBeNull();
    });
});
