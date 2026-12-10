// @vitest-environment jsdom
/**
 * Retry drives the message editor through the DOM: NewUIMessageActionsLayer's
 * retryFromUserMessageEl clicks #editPrompt, waits for textarea#editResponse and
 * button#saveTextChange, nudges the text with a trailing space (so the edit is a
 * real change) through the native value setter + an input event, then clicks Save.
 *
 * This runs that exact bridge against the real NewUIMessageEditor. The harness
 * mirrors ChatMessage's edit state (open on #editPrompt, content reset on open,
 * handleEditMessage only submits when the text changed).
 */
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { NewUIMessageEditor } from '@/components/NewUI/chat/NewUIMessageEditor';
import { retryFromUserMessageEl } from '@/components/NewUI/chat/NewUIMessageActionsLayer';

let onEdit: Mock<(content: string) => void>;

const UserMessage: React.FC<{ content: string }> = ({ content }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [messageContent, setMessageContent] = useState(content);
  const handleEditMessage = () => {
    if (content !== messageContent) onEdit(messageContent);
    setIsEditing(false);
  };
  return (
    <div className="enhanced-chat-message user-message" id="msg">
      <div id="chatHover">
        {isEditing ? (
          <NewUIMessageEditor
            message={{ role: 'user', content } as any}
            handleEditMessage={handleEditMessage}
            setIsEditing={setIsEditing}
            messageContent={messageContent}
            setMessageContent={setMessageContent}
          />
        ) : (
          <div id="userMessage">{content}</div>
        )}
        <button
          id="editPrompt"
          onClick={() => {
            if (!isEditing) setMessageContent(content);
            setIsEditing(!isEditing);
          }}
        />
      </div>
    </div>
  );
};

let host: HTMLElement;
let root: Root;

const mount = async (content: string) => {
  await act(async () => {
    root.render(<UserMessage content={content} />);
  });
  return host.querySelector('#msg') as HTMLElement;
};

/** Let the bridge's 40ms poll and 30ms click timers run. */
const runBridge = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  onEdit = vi.fn<(content: string) => void>();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
});

describe('Retry bridge against NewUIMessageEditor', () => {
  it('exposes every selector the bridge queries, scoped inside the message element', async () => {
    const msg = await mount('hello');
    await act(async () => msg.querySelector<HTMLButtonElement>('#editPrompt')!.click());
    expect(msg.querySelector('textarea#editResponse')).not.toBeNull();
    expect(msg.querySelector('button#saveTextChange')).not.toBeNull();
    expect(msg.querySelector('button#cancelTextChange')).not.toBeNull();
  });

  it('resubmits the message with a one-character change and closes the editor', async () => {
    const msg = await mount('what is the capital of France?');
    retryFromUserMessageEl(msg);
    await runBridge();

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith('what is the capital of France? ');
    expect(msg.querySelector('#editResponse')).toBeNull();
    expect(msg.querySelector('#userMessage')).not.toBeNull();
  });

  it('toggles the trailing space off when the text already ends with one', async () => {
    const msg = await mount('ends with a space ');
    retryFromUserMessageEl(msg);
    await runBridge();

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith('ends with a space');
  });

  it('works for multi-line text and leaves it intact apart from the nudge', async () => {
    const msg = await mount('line one\nline two');
    retryFromUserMessageEl(msg);
    await runBridge();

    expect(onEdit).toHaveBeenCalledWith('line one\nline two ');
  });

  it('does nothing when the message has no #editPrompt button', async () => {
    const msg = await mount('hello');
    msg.querySelector('#editPrompt')!.remove();
    retryFromUserMessageEl(msg);
    await runBridge();

    expect(onEdit).not.toHaveBeenCalled();
    expect(msg.querySelector('#editResponse')).toBeNull();
  });
});
