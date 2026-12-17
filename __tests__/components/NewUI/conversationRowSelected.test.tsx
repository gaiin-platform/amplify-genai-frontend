/**
 * ConversationRow paints the shaded row background purely from its `isSelected` flag; the
 * sidebar decides the flag (see sidebarActiveChat.ts). This pins that the flag drives it.
 */

import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import HomeContext from '@/components/Home/home.context';
import { ConversationRow } from '@/components/NewUI/sidebar/ConversationRow';

const conversation: any = { id: 'c1', name: 'Quarterly plan', messages: [], folderId: null };

const render = (isSelected: boolean) => {
  const ctx: any = {
    state: { conversations: [conversation], folders: [] },
    dispatch: () => {},
    handleUpdateConversation: () => {},
    handleCreateFolder: () => {},
    getCompleteConversation: () => conversation,
  };
  return renderToStaticMarkup(
    <HomeContext.Provider value={ctx}>
      <ConversationRow
        conversation={conversation}
        isSelected={isSelected}
        onSelect={() => {}}
        onDelete={() => {}}
      />
    </HomeContext.Provider>,
  );
};

describe('ConversationRow selected styling', () => {
  it('shades the row when isSelected is true', () => {
    expect(render(true)).toContain('bg-[--bg-active]');
  });

  it('does not shade the row when isSelected is false', () => {
    const html = render(false);
    expect(html).not.toContain('bg-[--bg-active]');
    expect(html).toContain('Quarterly plan');
  });
});
