import { useCallback, useEffect } from 'react';
import { useHighlights, type Editor } from '@docx-editor.dev/react';

import { pendingEditsFor, subscribeSuggestions, suggestionRanges, type MatchLike } from './suggestionsStore';

const COLORS = {
  replace: 'rgba(245, 158, 11, 0.35)',
  delete: 'rgba(239, 68, 68, 0.30)',
  insert: 'rgba(34, 197, 94, 0.30)',
};

export function SuggestionHighlights({ docId }: { docId: string }) {
  const rangesFor = useCallback(
    (editor: Editor) => {
      const pending = pendingEditsFor(docId).map((p) => p.edit);
      if (pending.length === 0) return { replace: [], delete: [], insert: [] };
      return suggestionRanges(pending, editor.getParagraphs(), (q) =>
        editor.findMatches(q, { matchCase: true }) as readonly MatchLike[],
      );
    },
    [docId],
  );

  const replace = useHighlights('ai-suggest-replace', useCallback((e: Editor) => rangesFor(e).replace, [rangesFor]), {
    color: COLORS.replace,
    className: 'ai-suggestion ai-suggestion--replace',
    priority: 5,
  });
  const remove = useHighlights('ai-suggest-delete', useCallback((e: Editor) => rangesFor(e).delete, [rangesFor]), {
    color: COLORS.delete,
    className: 'ai-suggestion ai-suggestion--delete',
    priority: 5,
  });
  const insert = useHighlights('ai-suggest-insert', useCallback((e: Editor) => rangesFor(e).insert, [rangesFor]), {
    color: COLORS.insert,
    className: 'ai-suggestion ai-suggestion--insert',
    priority: 5,
  });

  const refreshReplace = replace.refresh;
  const refreshRemove = remove.refresh;
  const refreshInsert = insert.refresh;
  useEffect(
    () =>
      subscribeSuggestions(() => {
        refreshReplace();
        refreshRemove();
        refreshInsert();
      }),
    [refreshReplace, refreshRemove, refreshInsert],
  );

  return null;
}

export default SuggestionHighlights;
