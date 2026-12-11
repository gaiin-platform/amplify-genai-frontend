// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DatasourceContextPicker } from '@/components/NewUI/shared/SavedContextPickers';
import {
  type SavedChatContextControls,
  useSavedChatContext,
} from '@/components/NewUI/shared/useSavedChatContext';
import { type Conversation, newMessage } from '@/types/chat';

vi.mock('@/services/artifactsService', () => ({
  getArtifact: vi.fn(),
  getAllArtifacts: vi.fn(),
}));
vi.mock('@/hooks/useConversationContextLoader', () => ({
  useConversationContextLoader: () => ({ loadedStates: {}, loadConversation: vi.fn() }),
}));

const doc = (id: string, name: string, type = 'application/pdf') => ({
  id, name, type, raw: null, data: null,
});

const conversationWith = (removedDocumentIds?: string[]): Conversation =>
  ({
    id: 'c1',
    name: 'Chat',
    removedDocumentIds,
    messages: [
      newMessage({ role: 'user', content: 'one', data: { dataSources: [doc('a', 'Budget.pdf'), doc('b', 'Notes.docx')] } }),
      newMessage({ role: 'assistant', content: 'ok' }),
      newMessage({ role: 'user', content: 'two', data: { dataSources: [doc('b', 'Notes.docx'), doc('c', 'https://example.com', 'website/url')] } }),
    ],
  }) as unknown as Conversation;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let controls: SavedChatContextControls;

/** Renders the real hook so the picker is exercised against the real controls. */
function Harness({
  conversation,
  update,
  picker = true,
}: {
  conversation: Conversation | null;
  update: (conversation: Conversation) => void;
  picker?: boolean;
}) {
  controls = useSavedChatContext(conversation, update);
  return picker ? <DatasourceContextPicker controls={controls} onClose={() => {}} /> : null;
}

const render = (props: React.ComponentProps<typeof Harness>) =>
  act(() => root.render(<Harness {...props} />));
const boxes = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('DatasourceContextPicker', () => {
  it('lists each datasource once as a labelled checkbox that reflects removedDocumentIds', () => {
    render({ conversation: conversationWith(['b']), update: vi.fn() });
    expect(boxes().map((box) => box.checked)).toEqual([true, false, true]);
    const labels = Array.from(host.querySelectorAll('label')).map((l) => l.textContent);
    expect(labels).toEqual(['Budget.pdf', 'Notes.docx', 'https://example.com']);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('2 of 3 active');
  });

  it('saves the new removed-id list when a checkbox is toggled', () => {
    const update = vi.fn();
    render({ conversation: conversationWith(['b']), update });
    act(() => boxes()[0].click());
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toMatchObject({ id: 'c1', removedDocumentIds: ['b', 'a'] });
    act(() => boxes()[1].click());
    expect(update.mock.calls[1][0].removedDocumentIds).toEqual(['a']);
  });

  it('turns everything off, then back on, with the Disable all / Enable all button', () => {
    const update = vi.fn();
    render({ conversation: conversationWith(['gone']), update });
    expect(button('Disable all')).toBeTruthy();
    act(() => button('Disable all').click());
    // ids of documents that are no longer in the chat survive.
    expect(update.mock.calls[0][0].removedDocumentIds).toEqual(['gone', 'a', 'b', 'c']);

    render({ conversation: update.mock.calls[0][0], update });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('0 of 3 active');
    expect(button('Enable all')).toBeTruthy();
    act(() => button('Enable all').click());
    expect(update.mock.calls[1][0].removedDocumentIds).toEqual(['gone']);
  });

  it('does not lose a toggle made before the parent re-renders', () => {
    const update = vi.fn();
    render({ conversation: conversationWith([]), update });
    act(() => {
      boxes()[0].click();
      boxes()[2].click();
    });
    expect(update.mock.calls.at(-1)?.[0].removedDocumentIds).toEqual(['a', 'c']);
  });
});

describe('useSavedChatContext datasources', () => {
  it('has nothing to show or save for a draft chat that has no conversation yet', () => {
    const update = vi.fn();
    render({ conversation: null, update, picker: false });
    expect(controls.datasources.items).toEqual([]);
    expect(controls.datasources.counts.total).toBe(0);
    act(() => controls.datasources.toggle('a'));
    act(() => controls.datasources.setAll(false));
    expect(update).not.toHaveBeenCalled();
  });

  it('reports counts for a chat with a removed datasource', () => {
    render({ conversation: conversationWith(['a']), update: vi.fn(), picker: false });
    expect(controls.datasources.counts).toEqual({ total: 3, active: 2, disabled: 1, allDisabled: false });
  });
});
