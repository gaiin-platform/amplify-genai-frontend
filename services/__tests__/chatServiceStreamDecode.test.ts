import { afterEach, describe, expect, it, vi } from 'vitest';

const postToChatProxy = vi.fn();
vi.mock('@/utils/app/chatProxy', () => ({
    postToChatProxy: (...args: unknown[]) => postToChatProxy(...args),
}));

import { sendChatRequestWithDocuments } from '@/services/chatService';

const REPLACEMENT = '�';

const chatBody: any = {
    model: { id: 'test-model' },
    messages: [],
    prompt: '',
    temperature: 0,
    maxTokens: 10,
};

// One SSE event per piece of text, in the backend's {s, d} shape.
const sse = (text: string) => `data: ${JSON.stringify({ s: 'x', d: text })}\n\n`;

// Replies with `bytes` cut into the given chunk sizes, then reads the whole chat response as text.
async function readChat(bytes: Uint8Array, cuts: number[]): Promise<string> {
    const chunks: Uint8Array[] = [];
    let start = 0;
    for (const cut of [...cuts, bytes.length]) {
        chunks.push(bytes.slice(start, cut));
        start = cut;
    }
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            chunks.forEach((c) => controller.enqueue(c));
            controller.close();
        },
    });
    postToChatProxy.mockResolvedValue({ status: 200, statusText: 'OK', headers: new Headers(), body });

    const res = await sendChatRequestWithDocuments(null, structuredClone(chatBody));
    return await res.text();
}

afterEach(() => {
    postToChatProxy.mockReset();
});

describe('sendChatRequestWithDocuments stream decoding', () => {
    // Every character here is split inside its byte sequence at each possible offset.
    const cases: Array<[string, string]> = [
        ['4-byte emoji (U+1FAA6)', '\u{1FAA6}'],
        ['3-byte check mark (U+2705)', '✅'],
        ['3-byte curly quote (U+201C)', '“'],
    ];

    for (const [label, char] of cases) {
        const text = `before ${char} after`;
        const bytes = new TextEncoder().encode(sse(text));
        // Byte offset of the character's first byte inside the encoded event.
        const charStart = bytes.length - new TextEncoder().encode(`${char} after"}\n\n`).length;
        const charLen = new TextEncoder().encode(char).length;

        for (let offset = 1; offset < charLen; offset++) {
            it(`keeps a ${label} intact when a chunk ends ${offset} byte(s) into it`, async () => {
                const cut = charStart + offset;
                // sanity: the cut really falls inside the character
                expect(bytes[cut] & 0b1100_0000).toBe(0b1000_0000);
                const out = await readChat(bytes, [cut]);
                expect(out).toBe(text);
                expect(out).not.toContain(REPLACEMENT);
            });
        }
    }

    it('keeps every character when the stream is cut into single bytes', async () => {
        const text = 'a \u{1FAA6} b ✅ c “q”';
        const bytes = new TextEncoder().encode(sse(text));
        const cuts = Array.from({ length: bytes.length - 1 }, (_, i) => i + 1);
        const out = await readChat(bytes, cuts);
        expect(out).toBe(text);
        expect(out).not.toContain(REPLACEMENT);
    });

    it('is unchanged for ASCII text delivered in one chunk', async () => {
        const out = await readChat(new TextEncoder().encode(sse('plain ascii')), []);
        expect(out).toBe('plain ascii');
    });
});
