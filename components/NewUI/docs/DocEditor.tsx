import { useImperativeHandle, useRef, type ReactNode, type RefObject } from 'react';
import { DocxEditor, type DocxEditorRef } from '@docx-editor.dev/react';

import type { EditableDoc, ExecResultLike } from './docEdits';
import { SuggestionHighlights } from './SuggestionHighlights';
import type { MatchLike } from './suggestionsStore';
import '@docx-editor.dev/core/styles/editor.css';

export interface LiveDoc extends EditableDoc {
  getDocumentHandle(): unknown;
  findMatches(query: string, options?: { matchCase?: boolean; wholeWord?: boolean }): readonly MatchLike[];
  selectMatch(match: MatchLike): ExecResultLike;
}

export interface DocEditorHandle {
  save: (options?: { commit?: boolean | (() => boolean) }) => Promise<ArrayBuffer | null>;
  getEditor: () => LiveDoc | null;
}

interface Props {
  readOnly?: boolean;
  colorMode?: 'light' | 'dark';
  docId: string;
  bytes: Uint8Array;
  title: string;
  onEdit: () => void;
  onSaveRequest: () => void;
  onTitleChange?: (title: string) => void;
  titleBarRight?: ReactNode;
  titleBarLeft?: ReactNode;
  handleRef: RefObject<DocEditorHandle | null>;
}

export default function DocEditor({ docId, bytes, title, onEdit, onSaveRequest, onTitleChange, titleBarRight, titleBarLeft, handleRef, colorMode = 'light', readOnly = false }: Props) {
  const editorRef = useRef<DocxEditorRef>(null);

  useImperativeHandle(handleRef, () => ({
    save: async () => (editorRef.current ? editorRef.current.save() : null),
    getEditor: () => (editorRef.current?.getEditor() as unknown as LiveDoc | null) ?? null,
  }));

  return (
    <>
    <style>{KEEP_PAGES_WHITE}</style>
    <DocxEditor
      ref={editorRef}
      document={bytes}
      title={title}
      onTitleChange={onTitleChange}
      renderTitleBarLeft={titleBarLeft ? () => titleBarLeft : undefined}
      renderTitleBarRight={titleBarRight ? () => titleBarRight : undefined}
      colorMode={colorMode}
      mode={readOnly ? 'view' : 'edit'}
      onSave={onSaveRequest}
      onChange={(change) => {
        if (!change.source) onEdit();
      }}
    >
      <SuggestionHighlights docId={docId} />
    </DocxEditor>
    </>
  );
}

const PAGE_PARTS = ':is(.docx-page-content,.docx-page>.docx-hf>*,.docx-page>.docx-hf-behind-layer,.docx-page>.docx-notes,.docx-page>.docx-drawing-layer)';
const KEEP_PAGES_WHITE = `
.dark .docx-editor, .docx-editor.dark { --doc-page-bg: #fff; --doc-page-bg-rendered: #fff; --doc-page-text: #000; }
.dark ${PAGE_PARTS}, .dark ${PAGE_PARTS} :is(img,svg,canvas,video,[data-no-color-invert],[data-highlight]) { filter: none !important; }
`;
