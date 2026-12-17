/**
 * Which of a conversation's datasources are sent to the model.
 *
 * Same data semantics as the classic Conversation Context dialog
 * (components/Chat/ConversationContextManager.tsx): a datasource is every
 * unique-by-id document attached to any message, and the ones the user turned
 * off are stored as `conversation.removedDocumentIds`. The send path
 * (hooks/useChatSendService.ts) strips those ids before building the request.
 *
 * React-free so the rules can be tested without rendering.
 */
import type { Conversation } from '@/types/chat';

export interface ConversationDatasource {
  id: string;
  name: string;
  type: string;
}

export interface DatasourceCounts {
  total: number;
  active: number;
  disabled: number;
  /** True when there is at least one datasource and every one is off. */
  allDisabled: boolean;
}

type DatasourceSource = Pick<Conversation, 'messages'> | null | undefined;

/**
 * Every document attached anywhere in the conversation, first occurrence wins.
 * Entries without a string id are skipped: they can't be addressed in
 * `removedDocumentIds` (and the send path could never filter them out either).
 */
export function collectConversationDatasources(
  conversation: DatasourceSource,
): ConversationDatasource[] {
  const found = new Map<string, ConversationDatasource>();
  for (const message of conversation?.messages ?? []) {
    const sources: unknown = message?.data?.dataSources;
    if (!Array.isArray(sources)) continue;
    for (const source of sources) {
      const id = source?.id;
      if (typeof id !== 'string' || !id || found.has(id)) continue;
      found.set(id, {
        id,
        name: typeof source.name === 'string' ? source.name : '',
        type: typeof source.type === 'string' ? source.type : '',
      });
    }
  }
  return Array.from(found.values());
}

export function getRemovedDocumentIds(
  conversation: Pick<Conversation, 'removedDocumentIds'> | null | undefined,
): string[] {
  const ids = conversation?.removedDocumentIds;
  return Array.isArray(ids) ? ids : [];
}

export function isDatasourceActive(
  removedIds: readonly string[],
  id: string,
): boolean {
  return !removedIds.includes(id);
}

export function countDatasources(
  datasources: readonly ConversationDatasource[],
  removedIds: readonly string[],
): DatasourceCounts {
  const total = datasources.length;
  const disabled = datasources.filter(({ id }) => removedIds.includes(id)).length;
  return {
    total,
    active: total - disabled,
    disabled,
    allDisabled: total > 0 && disabled === total,
  };
}

/** Flip one datasource. Every other id (including ones no longer in the chat) is kept. */
export function toggleDatasource(
  removedIds: readonly string[],
  id: string,
): string[] {
  return removedIds.includes(id)
    ? removedIds.filter((removed) => removed !== id)
    : [...removedIds, id];
}

/**
 * Turn every listed datasource on or off at once. Ids that aren't in
 * `datasources` are left exactly as they were.
 */
export function setAllDatasources(
  datasources: readonly ConversationDatasource[],
  removedIds: readonly string[],
  enabled: boolean,
): string[] {
  const listed = new Set(datasources.map(({ id }) => id));
  const kept = removedIds.filter((id) => !listed.has(id));
  return enabled ? kept : [...kept, ...Array.from(listed)];
}
