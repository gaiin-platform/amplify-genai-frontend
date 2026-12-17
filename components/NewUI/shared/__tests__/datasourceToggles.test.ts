import { describe, expect, it } from 'vitest';

import { type Conversation, newMessage } from '@/types/chat';

import {
  collectConversationDatasources,
  countDatasources,
  getRemovedDocumentIds,
  isDatasourceActive,
  setAllDatasources,
  toggleDatasource,
} from '../datasourceToggles';

const doc = (id: string, name = `${id}.pdf`, type = 'application/pdf') => ({
  id,
  name,
  type,
  raw: null,
  data: null,
});

const chat = (...messages: ReturnType<typeof newMessage>[]) =>
  ({ messages }) as Conversation;

const A = { id: 'a', name: 'a.pdf', type: 'application/pdf' };
const B = { id: 'b', name: 'b.pdf', type: 'application/pdf' };
const C = { id: 'c', name: 'c.pdf', type: 'application/pdf' };

describe('collectConversationDatasources', () => {
  it('lists each document once across all messages, in first-seen order', () => {
    const conversation = chat(
      newMessage({ role: 'user', content: '1', data: { dataSources: [doc('a'), doc('b')] } }),
      newMessage({ role: 'assistant', content: '2' }),
      newMessage({ role: 'user', content: '3', data: { dataSources: [doc('b', 'renamed.pdf'), doc('c')] } }),
    );
    expect(collectConversationDatasources(conversation)).toEqual([A, B, C]);
  });

  it('copes with missing conversations, messages, and malformed sources', () => {
    expect(collectConversationDatasources(null)).toEqual([]);
    expect(collectConversationDatasources(undefined)).toEqual([]);
    expect(collectConversationDatasources({} as Conversation)).toEqual([]);
    const conversation = chat(
      newMessage({ role: 'user', content: '1', data: { dataSources: 'nope' } }),
      newMessage({ role: 'user', content: '2', data: { dataSources: [null, { name: 'no id' }, { id: 7 }, doc('a')] } }),
    );
    expect(collectConversationDatasources(conversation)).toEqual([A]);
  });

  it('defaults a missing name or type to an empty string', () => {
    const conversation = chat(
      newMessage({ role: 'user', content: '1', data: { dataSources: [{ id: 'x' }] } }),
    );
    expect(collectConversationDatasources(conversation)).toEqual([{ id: 'x', name: '', type: '' }]);
  });
});

describe('removed ids', () => {
  it('reads removedDocumentIds, tolerating absence', () => {
    expect(getRemovedDocumentIds(null)).toEqual([]);
    expect(getRemovedDocumentIds({})).toEqual([]);
    expect(getRemovedDocumentIds({ removedDocumentIds: ['a'] })).toEqual(['a']);
  });

  it('treats a datasource as active unless its id is removed', () => {
    expect(isDatasourceActive(['a'], 'a')).toBe(false);
    expect(isDatasourceActive(['a'], 'b')).toBe(true);
  });
});

describe('countDatasources', () => {
  it('counts only datasources that exist in the conversation', () => {
    expect(countDatasources([A, B, C], ['b', 'gone'])).toEqual({
      total: 3, active: 2, disabled: 1, allDisabled: false,
    });
  });

  it('reports allDisabled only when there is something to disable', () => {
    expect(countDatasources([A, B], ['a', 'b']).allDisabled).toBe(true);
    expect(countDatasources([], ['a']).allDisabled).toBe(false);
  });
});

describe('toggleDatasource', () => {
  it('adds an id to turn a datasource off and removes it to turn it back on', () => {
    expect(toggleDatasource([], 'a')).toEqual(['a']);
    expect(toggleDatasource(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('does not mutate its input and keeps unrelated ids', () => {
    const removed = ['gone', 'b'];
    expect(toggleDatasource(removed, 'a')).toEqual(['gone', 'b', 'a']);
    expect(removed).toEqual(['gone', 'b']);
  });
});

describe('setAllDatasources', () => {
  it('disables every listed datasource without duplicating ones already off', () => {
    expect(setAllDatasources([A, B, C], ['b'], false).sort()).toEqual(['a', 'b', 'c']);
  });

  it('enables every listed datasource', () => {
    expect(setAllDatasources([A, B, C], ['a', 'b', 'c'], true)).toEqual([]);
  });

  it('leaves ids of documents that are not in the conversation untouched', () => {
    expect(setAllDatasources([A, B], ['gone', 'a'], true)).toEqual(['gone']);
    expect(setAllDatasources([A, B], ['gone'], false)).toEqual(['gone', 'a', 'b']);
  });
});
