// @vitest-environment jsdom
/**
 * LastChatRestore must never move a user who has already taken over.
 *
 * `availableModels` arrives from a network call, so the restore can become eligible long
 * after the page is usable. By then the user may be in a new chat, in another
 * conversation, or typing. These tests pin down that:
 *   - models landing late after a new chat does NOT re-select the remembered chat,
 *   - a blank chat the user created, or text typed in a composer, blocks the restore,
 *   - the restore waits for a stored chat that has not synced yet instead of giving up,
 *   - an untouched refresh still restores exactly once.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import HomeContext from '@/components/Home/home.context';
import { LastChatRestore } from '@/components/NewUI/shared/LastChatRestore';
import {
  LAST_CHAT_KEY,
  markUserInteraction,
  resetUserInteraction,
} from '@/components/NewUI/shared/lastViewedChat';

const oldChat = {
  id: 'old',
  name: 'Old chat',
  messages: [{ role: 'user', content: 'hello' }],
  isLocal: true,
} as any;
const blank = (id: string) => ({ id, name: 'New Conversation', messages: [], isLocal: true }) as any;
const models = { 'gpt-x': { id: 'gpt-x' } } as any;

let container: HTMLElement;
let root: Root;
let handleSelectConversation: ReturnType<typeof vi.fn>;

const render = (state: Record<string, any>) =>
  act(() => {
    root.render(
      <HomeContext.Provider
        value={
          {
            state: { conversationStateId: 'post-init', page: 'chat', availableModels: {}, ...state },
            handleSelectConversation,
          } as any
        }
      >
        <LastChatRestore />
      </HomeContext.Provider>,
    );
  });

beforeEach(() => {
  sessionStorage.clear();
  resetUserInteraction();
  handleSelectConversation = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  sessionStorage.setItem(LAST_CHAT_KEY, 'old');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('LastChatRestore', () => {
  it('restores the remembered chat once on an untouched refresh', () => {
    const newBlank = blank('new');
    render({ conversations: [oldChat, newBlank], selectedConversation: newBlank });
    expect(handleSelectConversation).not.toHaveBeenCalled(); // models not loaded yet

    render({ conversations: [oldChat, newBlank], selectedConversation: newBlank, availableModels: models });
    expect(handleSelectConversation).toHaveBeenCalledTimes(1);
    expect(handleSelectConversation.mock.calls[0][0].id).toBe('old');

    render({ conversations: [oldChat, newBlank], selectedConversation: oldChat, availableModels: models });
    render({ conversations: [oldChat, newBlank], selectedConversation: oldChat, availableModels: { ...models } });
    expect(handleSelectConversation).toHaveBeenCalledTimes(1);
  });

  it('does not restore when the user created a blank chat before the models landed', () => {
    const startup = blank('startup');
    const userChat = blank('user-created');
    render({ conversations: [oldChat, startup], selectedConversation: startup });

    // handleNewConversation marks the interaction before it selects the new chat.
    markUserInteraction();
    render({ conversations: [oldChat, startup, userChat], selectedConversation: userChat });
    render({
      conversations: [oldChat, startup, userChat],
      selectedConversation: userChat,
      availableModels: models,
    });

    expect(handleSelectConversation).not.toHaveBeenCalled();
  });

  it('does not restore when the user typed in a composer before the models landed', () => {
    const startup = blank('startup');
    render({ conversations: [oldChat, startup], selectedConversation: startup });

    markUserInteraction(); // RichComposer onChange with non-empty text
    render({ conversations: [oldChat, startup], selectedConversation: startup, availableModels: models });

    expect(handleSelectConversation).not.toHaveBeenCalled();
  });

  it('does not restore when the user picked a conversation themselves', () => {
    const startup = blank('startup');
    const other = { ...oldChat, id: 'other' };
    render({ conversations: [oldChat, other, startup], selectedConversation: startup });

    markUserInteraction(); // a user-initiated handleSelectConversation
    render({ conversations: [oldChat, other, startup], selectedConversation: other, availableModels: models });

    expect(handleSelectConversation).not.toHaveBeenCalled();
  });

  it('does not restore from a non-chat page', () => {
    const startup = blank('startup');
    render({ conversations: [oldChat, startup], selectedConversation: startup, availableModels: models, page: 'library' });
    expect(handleSelectConversation).not.toHaveBeenCalled();
  });

  it('waits for a stored chat that has not synced yet, then restores it', () => {
    const startup = blank('startup');
    render({ conversations: [startup], selectedConversation: startup, availableModels: models });
    expect(handleSelectConversation).not.toHaveBeenCalled();

    // Cloud sync finishes and the remembered chat shows up.
    render({ conversations: [startup, oldChat], selectedConversation: startup, availableModels: models });
    expect(handleSelectConversation).toHaveBeenCalledTimes(1);
    expect(handleSelectConversation.mock.calls[0][0].id).toBe('old');
  });

  it('does not restore a late-arriving chat once the user has taken over', () => {
    const startup = blank('startup');
    render({ conversations: [startup], selectedConversation: startup, availableModels: models });
    markUserInteraction();
    render({ conversations: [startup, oldChat], selectedConversation: startup, availableModels: models });
    expect(handleSelectConversation).not.toHaveBeenCalled();
  });

  it('records the viewed chat again once the user has taken over', () => {
    const startup = blank('startup');
    const chatting = { ...blank('chatting'), messages: [{ role: 'user', content: 'hi' }] };
    render({ conversations: [oldChat, startup], selectedConversation: startup });
    markUserInteraction();
    render({ conversations: [oldChat, startup], selectedConversation: startup, availableModels: models });
    render({ conversations: [oldChat, startup, chatting], selectedConversation: chatting, availableModels: models });
    expect(sessionStorage.getItem(LAST_CHAT_KEY)).toBe('chatting');
  });
});
