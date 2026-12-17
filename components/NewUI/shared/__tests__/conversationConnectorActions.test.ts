import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_CONNECTOR_ACTIONS_KEY,
  getConfiguredToolsForActions,
  getActionBindingIssues,
  getConversationConnectorActions,
  withConversationConnectorActions,
} from '@/components/NewUI/shared/conversationConnectorActions';
import type { SelectedAction } from '@/components/NewUI/shared/AttachMenu';

const boundAction = (id: string, value?: string): SelectedAction => ({
  fnId: id,
  name: id,
  ops: [{
    name: 'getResults',
    operation: { parameters: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 10 } } } },
    ...(value !== undefined ? { parameters: { limit: { mode: 'manual', value } } } : {}),
  }],
});

it('sends a single operation and keeps manual values when selected composites overlap', () => {
  const selected = [boundAction('first'), boundAction('second', '4')];
  expect(getConfiguredToolsForActions(selected)).toEqual([expect.objectContaining({
    parameters: { limit: { mode: 'manual', value: '4' } },
  })]);
  expect(getActionBindingIssues(selected)).toEqual([]);
  expect(getActionBindingIssues([...selected, boundAction('third', '8')])[0]).toContain('different manual value');
});

it('blocks manual values that no longer match the operation schema', () => {
  expect(getActionBindingIssues([boundAction('saved set', '20')])[0]).toContain('at most 10');
});

const action = (fnId: string, name = fnId): SelectedAction => ({
  fnId,
  name,
  ops: [{ name: `${fnId}_operation`, operation: { name: `${fnId}_operation` } }],
});

const conversation = (id: string, data: Record<string, unknown> = {}) => ({
  id,
  data,
  messages: [],
});

describe('conversationConnectorActions', () => {
  it('stores and reloads connector selections on the owning conversation', () => {
    const original = conversation('chat-a', { reasoningLevel: 'high' });
    const selected = [action('read-email')];
    const updated = withConversationConnectorActions(original, selected);

    expect(getConversationConnectorActions(updated)).toEqual(selected);
    expect(updated.data).toMatchObject({
      reasoningLevel: 'high',
      [CONVERSATION_CONNECTOR_ACTIONS_KEY]: selected,
    });
    expect(original.data).toEqual({ reasoningLevel: 'high' });
  });

  it('does not carry actions into a different conversation or retain removed actions', () => {
    const chatA = withConversationConnectorActions(conversation('chat-a'), [action('read-email')]);
    const chatB = conversation('chat-b');
    const clearedChatA = withConversationConnectorActions(chatA, []);

    expect(getConversationConnectorActions(chatB)).toEqual([]);
    expect(getConversationConnectorActions(clearedChatA)).toEqual([]);
    expect(getConversationConnectorActions(chatA)).toEqual([action('read-email')]);
  });

  it('flattens each active action into the configuredTools sent on a user message', () => {
    const selected = [action('read-email'), action('write-draft')];
    const outgoingUserMessage = {
      role: 'user',
      content: 'Use the selected connector actions',
      configuredTools: getConfiguredToolsForActions(selected),
    };

    expect(outgoingUserMessage.configuredTools).toEqual([
      ...selected[0].ops,
      ...selected[1].ops,
    ]);
    expect(getConfiguredToolsForActions([])).toEqual([]);
  });

  it('ignores malformed stored selections', () => {
    const malformed = conversation('chat-a', {
      [CONVERSATION_CONNECTOR_ACTIONS_KEY]: [
        null,
        { fnId: 'bad', name: 'Bad action', ops: 'not-an-array' },
      ],
    });

    expect(getConversationConnectorActions(malformed)).toEqual([]);
  });
});
