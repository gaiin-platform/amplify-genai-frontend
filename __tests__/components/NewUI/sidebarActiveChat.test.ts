import { describe, it, expect } from 'vitest';
import {
  getActiveChatId,
  planReselectOfOpenChat,
} from '@/components/NewUI/shared/sidebarActiveChat';

describe('getActiveChatId', () => {
  const chat = { id: 'c1' };

  it('returns the selected id while the chat view is showing', () => {
    expect(getActiveChatId('chat', chat)).toBe('c1');
  });

  it.each(['library', 'chats', 'assistantGallery', 'workflows', 'notebook', 'scheduledTasks', 'home'])(
    'returns undefined on the %s page even though a chat is still selected',
    (page) => {
      expect(getActiveChatId(page, chat)).toBeUndefined();
    },
  );

  it('returns undefined when no conversation is selected', () => {
    expect(getActiveChatId('chat', null)).toBeUndefined();
    expect(getActiveChatId('chat', undefined)).toBeUndefined();
    expect(getActiveChatId('library', null)).toBeUndefined();
  });

  it('returns undefined when the page is unknown', () => {
    expect(getActiveChatId(undefined, chat)).toBeUndefined();
  });
});

describe('planReselectOfOpenChat', () => {
  const selected = { id: 'c1' };

  it('same cloud chat while viewing it: skip with no page change', () => {
    expect(planReselectOfOpenChat('chat', selected, 'c1', true)).toEqual({ skip: true, setPageToChat: false });
  });

  it.each(['library', 'chats', 'assistantGallery', 'workflows', 'notebook', 'scheduledTasks', 'home'])(
    'same cloud chat from the %s page: skip the reload but return to the chat',
    (page) => {
      expect(planReselectOfOpenChat(page, selected, 'c1', true)).toEqual({ skip: true, setPageToChat: true });
    },
  );

  it('same local chat: continue the normal load path from any page', () => {
    expect(planReselectOfOpenChat('chat', selected, 'c1', false)).toEqual({ skip: false, setPageToChat: false });
    expect(planReselectOfOpenChat('library', selected, 'c1', false)).toEqual({ skip: false, setPageToChat: false });
  });

  it('a different chat: continue the normal load path', () => {
    expect(planReselectOfOpenChat('chat', selected, 'c2', true)).toEqual({ skip: false, setPageToChat: false });
    expect(planReselectOfOpenChat('library', selected, 'c2', true)).toEqual({ skip: false, setPageToChat: false });
  });

  it('no selected conversation: continue the normal load path', () => {
    expect(planReselectOfOpenChat('chat', null, 'c1', false)).toEqual({ skip: false, setPageToChat: false });
    expect(planReselectOfOpenChat('library', undefined, 'c1', true)).toEqual({ skip: false, setPageToChat: false });
  });
});
