import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import { PptxEditor, type PptxEditorRef } from '@pptx-editor.dev/react';
import { createBrowserAutomationHost, type AutomationHost } from '@pptx-editor.dev/core/editor';
import '@pptx-editor.dev/core/styles/editor.css';

import { toArrayBuffer, toBytes, useEditTracker, usePendingEdits, type OfficeEditorProps, type ReloadableHandle } from './editorShared';
import type { AutomationLike, SlideEdit } from './slides/slideEdits';
import SlideHighlights from './slides/SlideHighlights';

export interface SlideEditorHandle extends ReloadableHandle {
  getAutomation: () => AutomationLike | null;
}

export default function SlideEditor({ docId, bytes, onEdit, suppressEdits, titleBar, handleRef, colorMode = 'light', readOnly = false }: OfficeEditorProps) {
  const editorRef = useRef<PptxEditorRef>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<AutomationHost | null>(null);
  const edits = useEditTracker(onEdit, suppressEdits);
  const [tick, setTick] = useState(0);

  const automation = (): AutomationHost | null => {
    const editor = editorRef.current?.getEditor();
    if (!editor || editorRef.current?.snapshot().status !== 'ready') return null;
    hostRef.current ??= createBrowserAutomationHost(editor);
    return hostRef.current;
  };
  const dropHost = () => {
    hostRef.current?.dispose();
    hostRef.current = null;
  };
  useEffect(() => dropHost, []);

  useImperativeHandle(handleRef as RefObject<SlideEditorHandle | null>, () => ({
    save: async () => {
      const out = editorRef.current?.save();
      return out ? toArrayBuffer(out) : null;
    },
    getEditor: () => null,
    getAutomation: automation,
    revision: () => edits.revision(editorRef.current?.snapshot().revision ?? 0),
    replace: async (next) => {
      edits.reloading();
      const editor = editorRef.current;
      if (!editor) return false;
      dropHost();
      const res = await editor.load(toBytes(next));
      edits.reloaded(editor.snapshot().revision);
      return res.ok;
    },
  }));

  const pending = usePendingEdits<SlideEdit>(docId);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {titleBar}
      <div ref={rootRef} style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <div style={{ position: 'absolute', inset: 0 }}>
        <PptxEditor
          ref={editorRef}
          document={bytes}
          mode={readOnly ? 'view' : 'edit'}
          colorMode={colorMode}
          onChange={(editor) => {
            const snapshot = editor.snapshot();
            setTick((t) => t + 1);
            edits.changed(snapshot.status === 'ready', snapshot.revision);
          }}
        />
        </div>
        <SlideHighlights
          rootRef={rootRef}
          edits={pending}
          automation={automation}
          slideInfo={() => {
            const snap = editorRef.current?.snapshot();
            return snap && snap.status === 'ready' ? snap : null;
          }}
          tick={tick}
        />
      </div>
    </div>
  );
}
