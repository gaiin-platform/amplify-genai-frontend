import { useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import type { SelectedAction } from './AttachMenu';
import { getActionBindingIssues, hasManualActionBindings, refreshManualActionSchemas } from './conversationConnectorActions';

/** Keep the composer draft in place while manual values are checked against the live schema. */
export const useChatActionSendGate = (
  actions: SelectedAction[],
  conversationId: string | undefined,
  getText: () => string | undefined,
  send: (actions: SelectedAction[], text?: string) => boolean | void,
) => {
  const current = useRef({ actions, conversationId, getText, send });
  current.current = { actions, conversationId, getText, send };
  const checking = useRef(false);

  return useCallback((text?: string) => {
    const draft = current.current;
    if (!hasManualActionBindings(draft.actions)) return draft.send(draft.actions, text);
    if (checking.current) return false;
    const originalText = draft.getText();
    checking.current = true;
    const stillCurrent = () => current.current.actions === draft.actions &&
      current.current.conversationId === draft.conversationId &&
      current.current.getText() === originalText;
    void refreshManualActionSchemas(draft.actions).then((refreshed) => {
      checking.current = false;
      if (!stillCurrent()) return;
      const [issue] = getActionBindingIssues(refreshed);
      if (issue) {
        toast.error(issue);
        return;
      }
      current.current.send(refreshed, text);
    }, () => {
      checking.current = false;
      if (stillCurrent()) toast.error('Could not verify action parameters. Try again.');
    });
    return false;
  }, []);
};
