/**
 * sidebarActiveChat — which chat the sidebar should treat as "open", and what to do when
 * the user clicks the chat that is already the selected one. React-free.
 *
 * `selectedConversation` is not cleared when the user opens Library, Chats, Assistants and
 * so on; only `page` changes. So "this chat is selected" and "this chat is on screen" are
 * different questions, and the sidebar must answer the second one.
 */

/** Minimal shape both helpers need; a full Conversation satisfies it. */
export interface ChatIdentity {
  id: string;
}

/**
 * The id of the chat the sidebar should shade, or undefined when no chat is on screen.
 * Only the chat view (`page === 'chat'`) counts. Settings and Customize open as a modal
 * over the chat without changing `page`, so the chat stays shaded behind them.
 */
export const getActiveChatId = (
  page: string | undefined | null,
  selectedConversation: ChatIdentity | null | undefined,
): string | undefined => {
  if (page !== 'chat') return undefined;
  return selectedConversation?.id;
};

export interface ReselectPlan {
  /** Stop here: do not reload the conversation. */
  skip: boolean;
  /** Bring the chat view back before stopping (the chat was selected but another page is showing). */
  setPageToChat: boolean;
}

/**
 * Decision for a click on a chat row, before any loading happens.
 * Re-selecting the already-selected cloud chat never needs a reload, but if the user is on
 * another page the click still has to take them back to the chat. Local chats and
 * different chats keep the normal load path.
 */
export const planReselectOfOpenChat = (
  page: string | undefined | null,
  selectedConversation: ChatIdentity | null | undefined,
  targetId: string,
  selectedIsRemote: boolean,
): ReselectPlan => {
  const sameRemoteChat = !!selectedConversation && selectedConversation.id === targetId && selectedIsRemote;
  if (!sameRemoteChat) return { skip: false, setPageToChat: false };
  return { skip: true, setPageToChat: page !== 'chat' };
};
