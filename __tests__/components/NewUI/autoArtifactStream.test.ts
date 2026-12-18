import { describe, expect, it } from 'vitest';
import { appendAutoArtifactChunk, mergeAutoArtifactMessage, replaceConversationById, stripArtifactEndMarker } from '@/components/NewUI/shared/autoArtifactStream';
import { conversationWithCompressedMessages, conversationWithUncompressedMessages } from '@/utils/app/conversation';

describe('appendAutoArtifactChunk', () => {
  it('routes artifact contents and assistant commentary across split markers', () => {
    const first = appendAutoArtifactChunk('', 'State,Capital\nAlabama,Montgomery\n<', false);
    expect(first.artifactText).toBe('State,Capital\nAlabama,Montgomery\n');
    expect(first.assistantText).toBe('');
    expect(first.buffer).toBe('<');
    expect(first.inAssistantText).toBe(false);

    const second = appendAutoArtifactChunk(first.buffer, '>What would you like me to do with this data?<', first.inAssistantText);
    expect(second.artifactText).toBe('');
    expect(second.assistantText).toBe('What would you like me to do with this data?');
    expect(second.inAssistantText).toBe(true);
    expect(second.buffer).toBe('<');

    const third = appendAutoArtifactChunk(second.buffer, '/>State,Capital\nAlabama,Montgomery', second.inAssistantText, true);
    expect(third.assistantText).toBe('');
    expect(third.artifactText).toBe('State,Capital\nAlabama,Montgomery');
    expect(third.inAssistantText).toBe(false);
  });

  it('updates the originating assistant message by id without losing messages appended during generation', () => {
    const original = {
      id: 'conv-1',
      name: 'Conversation',
      messages: [
        { id: 'assistant-1', role: 'assistant', content: 'before', data: { state: {} } },
        { id: 'user-2', role: 'user', content: 'new turn', data: {} },
        { id: 'assistant-2', role: 'assistant', content: 'new answer', data: {} },
      ],
    } as any;

    const updated = mergeAutoArtifactMessage(original, 'assistant-1', {
      content: 'before\n\nDone.',
      artifactStatus: 'complete',
      artifactDetails: [{ artifactId: 'artifact-1', version: 1 }],
    });

    expect(updated.messages).toHaveLength(3);
    expect(updated.messages[0].content).toBe('before\n\nDone.');
    expect(updated.messages[0].data.artifactStatus).toBe('complete');
    expect(updated.messages[0].data.artifacts).toEqual([{ artifactId: 'artifact-1', version: 1 }]);
    expect(updated.messages[1].content).toBe('new turn');
    expect(updated.messages[2].content).toBe('new answer');

    const persisted = conversationWithCompressedMessages(updated);
    const restored = conversationWithUncompressedMessages(persisted);
    expect(restored.messages[0].data.artifacts[0].artifactId).toBe('artifact-1');
    expect(restored.messages[0].content).toBe('before\n\nDone.');
    expect(restored.messages).toHaveLength(3);
  });

  it('records a failed artifact request, then clears it and does not duplicate the detail on a successful retry', () => {
    const original = {
      id: 'conv-1',
      messages: [{ id: 'assistant-1', role: 'assistant', content: 'before', data: {} }],
    } as any;
    const detail = { artifactId: 'artifact-1', version: 1 };

    const failed = mergeAutoArtifactMessage(original, 'assistant-1', {
      artifactStatus: 'cancelled',
      artifactDetails: [detail],
      artifactResume: { prompt: 'write it', type: 'document' },
      artifactError: 'Request blocked (403)',
    });
    expect(failed.messages[0].data.artifactError).toBe('Request blocked (403)');
    expect(failed.messages[0].data.artifacts).toEqual([detail]);

    const untouched = mergeAutoArtifactMessage(failed, 'assistant-1', { content: 'more' });
    expect(untouched.messages[0].data.artifactError).toBe('Request blocked (403)');

    const retried = mergeAutoArtifactMessage(failed, 'assistant-1', {
      artifactStatus: 'complete',
      artifactDetails: [detail],
      artifactError: null,
    });
    expect(retried.messages[0].data.artifactError).toBeUndefined();
    expect(retried.messages[0].data.artifacts).toEqual([detail]);
    expect('artifactError' in retried.messages[0].data).toBe(false);
  });

  it('splits the artifact end marker and excludes commentary from artifact text', () => {
    const first = appendAutoArtifactChunk('', '# Report\ncontent\n<>Summary begins here<', false);
    expect(first.artifactText).toBe('# Report\ncontent\n');
    expect(first.assistantText).toBe('Summary begins here');
    expect(first.buffer).toBe('<');
    expect(first.inAssistantText).toBe(true);

    const second = appendAutoArtifactChunk(first.buffer, '/>More artifact', first.inAssistantText, true);
    expect(second.artifactText).toBe('More artifact');
    expect(second.assistantText).toBe('');
    expect(second.inAssistantText).toBe(false);
  });
});

describe('replaceConversationById', () => {
  it('writes the streamed conversation back by id without touching the chat the user opened since', () => {
    const source = { id: 'source', name: 'Source', messages: [] } as any;
    const opened = { id: 'new-chat', name: 'New Conversation', messages: [] } as any;
    const finished = { ...source, artifacts: { a1: [{ artifactId: 'a1' }] } };

    const all = replaceConversationById([source, opened], finished, (c) => ({ ...c, condensed: true }) as any);

    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ id: 'source', condensed: true, artifacts: { a1: [{ artifactId: 'a1' }] } });
    expect(all[1]).toBe(opened);
  });
});


// Feeds chunks the way AutoArtifactBlock does: each chunk is appended to the carried-over buffer, then a
// final call with done = true flushes what is left.
function runStream(chunks: string[], startInAssistant = false) {
  let buffer = '';
  let inAssistant = startInAssistant;
  let artifact = '';
  let assistant = '';
  for (const chunk of chunks) {
    const result = appendAutoArtifactChunk(buffer, chunk, inAssistant);
    buffer = result.buffer;
    inAssistant = result.inAssistantText;
    artifact += result.artifactText;
    assistant += result.assistantText;
  }
  const last = appendAutoArtifactChunk(buffer, '', inAssistant, true);
  return { artifact: artifact + last.artifactText, assistant: assistant + last.assistantText };
}

const splitAt = (text: string, index: number) => [text.slice(0, index), text.slice(index)];

describe('completion marker (~END_A~) never reaches the client', () => {
  // The buffers from the issue's table, as artifact text and as chat commentary.
  const buffers = [
    '~END_A~',
    'done.\n~END_A~',
    '~END_A~\n',
    '~END_A~</>',
    'about ~5 min ~END_A~',
    '~END_A',
  ];

  it.each(buffers)('strips it from artifact text: %j', (buffer) => {
    const { artifact, assistant } = runStream([buffer]);
    expect(artifact).not.toContain('END_A');
    expect(assistant).not.toContain('END_A');
  });

  it.each(buffers)('strips it from chat commentary: %j', (buffer) => {
    const { artifact, assistant } = runStream(['<>' + buffer.replace('</>', '') + '</>']);
    expect(artifact).not.toContain('END_A');
    expect(assistant).not.toContain('END_A');
  });

  it('keeps the surrounding text', () => {
    expect(runStream(['Intro\n~END_A~\nOutro']).artifact).toBe('Intro\n\nOutro');
    expect(runStream(['<>Done. ~END_A~</>doc']).assistant).toBe('Done. ');
    expect(runStream(['<>Done. ~END_A~</>doc']).artifact).toBe('doc');
    expect(runStream(['about ~5 min ~END_A~']).artifact).toBe('about ~5 min ');
  });

  it('strips the marker when the model leaves out the closing tilde and keeps writing', () => {
    expect(runStream(['text ~END_A more']).artifact).toBe('text  more');
    expect(runStream(['<>text ~END_A\nmore</>']).assistant).toBe('text \nmore');
  });

  it('strips a marker split across two chunks at every position, in artifact and chat text', () => {
    const marker = '~END_A~';
    for (const wrapped of [`intro ${marker} outro`, `<>intro ${marker} outro</>`]) {
      const start = wrapped.indexOf(marker);
      for (let offset = 1; offset < marker.length; offset += 1) {
        const { artifact, assistant } = runStream(splitAt(wrapped, start + offset));
        expect(artifact + assistant, `split ${offset} of ${JSON.stringify(wrapped)}`).not.toContain('END_A');
        expect(artifact + assistant).not.toContain('~END');
        expect(artifact + assistant).toContain('intro ');
        expect(artifact + assistant).toContain(' outro');
      }
    }
  });

  it('strips the marker when the stream is cut into single characters', () => {
    const text = 'Table\nrow ~5%\n~END_A~\n';
    const { artifact } = runStream(text.split(''));
    expect(artifact).toBe('Table\nrow ~5%\n\n');
  });

  it('drops a dangling partial marker when the stream ends, but keeps ordinary tildes', () => {
    expect(runStream(['text ~END_']).artifact).toBe('text ');
    expect(runStream(['text ~END_A']).artifact).toBe('text ');
    expect(runStream(['text ~END']).artifact).toBe('text ');
    expect(runStream(['<>text ~END_A</>doc']).assistant).toBe('text ');
    // Too short to be a marker: legitimate content survives the end of the stream.
    expect(runStream(['wait ~']).artifact).toBe('wait ~');
    expect(runStream(['wait ~E']).artifact).toBe('wait ~E');
    expect(runStream(['cost ~5']).artifact).toBe('cost ~5');
    expect(runStream(['~~struck~~']).artifact).toBe('~~struck~~');
  });

  it('does not change text without a marker, however it is chunked', () => {
    const text = 'State,Capital\nAlabama,Montgomery\n<>Anything else? ~5 or so<';
    const whole = runStream([text]);
    for (let i = 1; i < text.length; i += 1) {
      const split = runStream(splitAt(text, i));
      expect(split).toEqual(whole);
    }
    expect(whole.artifact).toBe('State,Capital\nAlabama,Montgomery\n');
  });
});

describe('stripArtifactEndMarker', () => {
  it('removes every marker, with or without the closing tilde', () => {
    expect(stripArtifactEndMarker('a~END_A~b~END_A~c~END_Ad')).toBe('abcd');
  });

  it('only removes a trailing partial marker when asked', () => {
    expect(stripArtifactEndMarker('a ~END_')).toBe('a ~END_');
    expect(stripArtifactEndMarker('a ~END_', true)).toBe('a ');
  });
});
