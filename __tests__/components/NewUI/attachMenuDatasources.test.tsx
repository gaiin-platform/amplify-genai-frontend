// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HomeContext, { type HomeContextProps } from '@/components/Home/home.context';
import { AttachMenu } from '@/components/NewUI/shared/AttachMenu';
import {
  type SavedChatContextControls,
  useSavedChatContext,
} from '@/components/NewUI/shared/useSavedChatContext';
import { type Conversation, newMessage } from '@/types/chat';

vi.mock('@/components/NewUI/shared/useStableFeatureFlags', () => ({
  useStableFeatureFlags: () => ({}),
}));
vi.mock('@/components/NewUI/shared/useChatWorkflowTemplates', () => ({
  useChatWorkflowTemplates: () => ({ templates: [], refresh: vi.fn() }),
}));
vi.mock('@/services/artifactsService', () => ({ getArtifact: vi.fn(), getAllArtifacts: vi.fn() }));
vi.mock('@/hooks/useConversationContextLoader', () => ({
  useConversationContextLoader: () => ({ loadedStates: {}, loadConversation: vi.fn() }),
}));

const doc = (id: string, name: string) => ({ id, name, type: 'application/pdf', raw: null, data: null });

const chat = (removedDocumentIds: string[] = [], withDocs = true): Conversation =>
  ({
    id: 'c1',
    name: 'Chat',
    removedDocumentIds,
    messages: [
      newMessage({
        role: 'user',
        content: 'hi',
        data: withDocs ? { dataSources: [doc('a', 'Budget.pdf'), doc('b', 'Notes.pdf'), doc('c', 'Plan.pdf')] } : {},
      }),
    ],
  }) as unknown as Conversation;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Menu({ conversation, update }: { conversation: Conversation | null; update: (c: Conversation) => void }) {
  const savedContext: SavedChatContextControls = useSavedChatContext(conversation, update);
  const context = { state: { conversations: [], prompts: [], featureFlags: {} }, dispatch: vi.fn(), handleUpdateConversation: vi.fn() } as unknown as HomeContextProps;
  return (
    <HomeContext.Provider value={context}>
      <AttachMenu onAddFiles={() => {}} onAddFromLibrary={() => {}} savedContext={savedContext} />
    </HomeContext.Provider>
  );
}

const openMenu = () => act(() => (host.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement).click());
const row = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((el) =>
    el.textContent?.startsWith('Datasources'),
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('AttachMenu datasources row', () => {
  it('is hidden when the chat has no datasources', () => {
    act(() => root.render(<Menu conversation={chat([], false)} update={vi.fn()} />));
    openMenu();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(row()).toBeUndefined();
  });

  it('is hidden for a new chat with no conversation yet', () => {
    act(() => root.render(<Menu conversation={null} update={vi.fn()} />));
    openMenu();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(row()).toBeUndefined();
  });

  it('shows "N of M" and opens a checkbox list that saves toggles', () => {
    const update = vi.fn();
    act(() => root.render(<Menu conversation={chat(['b'])} update={update} />));
    expect(host.querySelector('button[aria-haspopup="menu"]')?.getAttribute('aria-label')).toContain('Tools active');
    openMenu();
    expect(row()?.textContent).toBe('Datasources2 of 3');

    act(() => row()!.click());
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('section[aria-label="Datasources"] input[type="checkbox"]'));
    expect(boxes.map((box) => box.checked)).toEqual([true, false, true]);
    act(() => boxes[1].click());
    expect(update.mock.calls[0][0].removedDocumentIds).toEqual([]);
  });

  it('does not flag the trigger as active while every datasource is on', () => {
    act(() => root.render(<Menu conversation={chat([])} update={vi.fn()} />));
    expect(host.querySelector('button[aria-haspopup="menu"]')?.getAttribute('aria-label')).toBe('Add to chat');
  });
});
