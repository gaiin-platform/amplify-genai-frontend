import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  classifyChatBodyStart,
  nonJsonErrorMessage,
  parseErrorBody,
  sendChatRequestWithDocuments,
} from '@/services/chatService';

const chatBody: any = {
  model: { id: 'test-model' },
  messages: [{ role: 'user', content: 'hi' }],
  prompt: 'system',
  temperature: 0.5,
  maxTokens: 100,
};

const mockFetch = (res: Response) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseErrorBody', () => {
  it('returns the object for a JSON body', () => {
    expect(parseErrorBody('{"error":"boom"}')).toEqual({ error: 'boom' });
  });
  it('returns null for HTML, empty, and non-object JSON', () => {
    expect(parseErrorBody('<html><body>403 Forbidden</body></html>')).toBeNull();
    expect(parseErrorBody('')).toBeNull();
    expect(parseErrorBody('null')).toBeNull();
    expect(parseErrorBody('42')).toBeNull();
  });
});

describe('nonJsonErrorMessage', () => {
  it('names a 403 as a blocked request', () => {
    expect(nonJsonErrorMessage(403)).toMatch(/Request blocked \(403\)/);
  });
  it('includes the status for other codes', () => {
    expect(nonJsonErrorMessage(502)).toMatch(/\(502\)/);
  });
});

describe('sendChatRequestWithDocuments failed responses', () => {
  it('turns an HTML 403 page into a readable error instead of throwing a JSON parse error', async () => {
    mockFetch(new Response('<html><head><title>403 Forbidden</title></head></html>', {
      status: 403,
      headers: { 'Content-Type': 'text/html' },
    }));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(false);
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).toMatch(/Request blocked \(403\)/);
    expect(text).not.toMatch(/Unexpected token/);
  });

  it('still surfaces the error field of a JSON error body', async () => {
    mockFetch(new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429 }));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.status).toBe(429);
    expect(await response.text()).toBe('Rate limit exceeded');
  });

  it('reports the status for a non-403 HTML error page', async () => {
    mockFetch(new Response('<html>Bad Gateway</html>', { status: 502 }));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.status).toBe(502);
    expect(await response.text()).toMatch(/\(502\)/);
  });
});

const chunkedResponse = (chunks: string[]) => {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  }), { status: 200 });
};

const eventStream = 'data: {"d":"Hello","s":"0"}\n\ndata: {"d":" world","s":"0"}\n\n';

describe('classifyChatBodyStart', () => {
  it('returns the error field of a complete JSON error object', () => {
    expect(classifyChatBodyStart('{"error":"Unauthorized"}', true)).toEqual({ kind: 'error', error: 'Unauthorized' });
  });
  it('ignores leading whitespace before the JSON object', () => {
    expect(classifyChatBodyStart(' \n\t{"error":"boom"}', true)).toEqual({ kind: 'error', error: 'boom' });
  });
  it('serialises a non-string error field', () => {
    expect(classifyChatBodyStart('{"error":{"code":42}}', true)).toEqual({ kind: 'error', error: '{"code":42}' });
  });
  it('waits while the body is empty, whitespace, or an incomplete "{"-leading body', () => {
    expect(classifyChatBodyStart('', false)).toEqual({ kind: 'wait' });
    expect(classifyChatBodyStart('  \n', false)).toEqual({ kind: 'wait' });
    expect(classifyChatBodyStart('{"error":"bo', false)).toEqual({ kind: 'wait' });
  });
  it('decides stream from a first non-whitespace character other than "{", even before the body ends', () => {
    expect(classifyChatBodyStart('da', false)).toEqual({ kind: 'stream' });
    expect(classifyChatBodyStart('\n: keep-alive', false)).toEqual({ kind: 'stream' });
  });
  it('treats a complete "{"-leading body without an error field, or that does not parse, as a stream', () => {
    expect(classifyChatBodyStart('{"status":"OK"}', true)).toEqual({ kind: 'stream' });
    expect(classifyChatBodyStart('{"error":""}', true)).toEqual({ kind: 'stream' });
    expect(classifyChatBodyStart('{not json', true)).toEqual({ kind: 'stream' });
  });
  it('treats an empty or whitespace-only complete body as a stream', () => {
    expect(classifyChatBodyStart('', true)).toEqual({ kind: 'stream' });
    expect(classifyChatBodyStart(' \n', true)).toEqual({ kind: 'stream' });
  });
});

describe('sendChatRequestWithDocuments 200 responses carrying a JSON error', () => {
  it('returns a non-OK response with the error text for a 200 JSON error body', async () => {
    mockFetch(chunkedResponse(['{"error":"Invalid model: gpt-x"}']));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(false);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Invalid model: gpt-x');
  });

  it('returns the error text when the JSON error body arrives in several chunks', async () => {
    mockFetch(chunkedResponse(['{"err', 'or":"Lambda ', 'terminated"', '}']));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(false);
    expect(await response.text()).toBe('Lambda terminated');
  });

  it('returns the error text when whitespace precedes the JSON error body', async () => {
    mockFetch(chunkedResponse(['\n  ', '\t{"error":"No user models."}']));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(false);
    expect(await response.text()).toBe('No user models.');
  });
});

describe('sendChatRequestWithDocuments 200 event streams', () => {
  it('passes an event stream in one chunk through to the reply text', async () => {
    mockFetch(chunkedResponse([eventStream]));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('Hello world');
  });

  it('passes an event stream whose first chunk is only whitespace through to the reply text', async () => {
    mockFetch(chunkedResponse(['\n', eventStream]));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('Hello world');
  });

  it('passes an event stream whose first chunk is a fragment of the first line through to the reply text', async () => {
    mockFetch(chunkedResponse(['da', eventStream.slice(2)]));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('Hello world');
  });

  it('passes an event stream split into one-character chunks through to the reply text', async () => {
    mockFetch(chunkedResponse(eventStream.split('')));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('Hello world');
  });

  it('passes a "{"-leading body without an error field through as an OK stream', async () => {
    mockFetch(chunkedResponse(['{"status":', '"OK"}\n\n', eventStream]));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('Hello world');
  });

  it('passes a "{"-leading body that does not parse through as an OK stream', async () => {
    mockFetch(chunkedResponse(['{"error":"cut off']));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('');
  });

  it('reports a read failure during the peek as an error of the returned stream', async () => {
    const encoder = new TextEncoder();
    mockFetch(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('  '));
        controller.error(new Error('network lost'));
      },
    }), { status: 200 }));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    await expect(response.text()).rejects.toThrow('network lost');
  });

  it('yields the first event of a stream while the body is still open', async () => {
    const encoder = new TextEncoder();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    mockFetch(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
        controller.enqueue(encoder.encode('data: {"d":"Hi","s":"0"}\n\n'));
      },
    }), { status: 200 }));

    const response = await sendChatRequestWithDocuments(null, chatBody);
    const reader = response.body!.getReader();
    const first = await reader.read();

    expect(response.ok).toBe(true);
    expect(new TextDecoder().decode(first.value)).toBe('Hi');
    source.close();
  });

  it('passes a "{"-leading body longer than the peek limit on as an OK stream without waiting for its end', async () => {
    const encoder = new TextEncoder();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    mockFetch(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
        controller.enqueue(encoder.encode('{"padding":"' + 'x'.repeat(70 * 1024)));
      },
    }), { status: 200 }));

    const response = await sendChatRequestWithDocuments(null, chatBody);

    expect(response.ok).toBe(true);
    source.close();
  });
});
