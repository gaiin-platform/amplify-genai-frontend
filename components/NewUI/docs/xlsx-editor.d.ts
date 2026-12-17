declare module '@xlsx-editor.dev/react' {
  import type { CSSProperties, ForwardRefExoticComponent, RefAttributes } from 'react';

  export interface XlsxEditorSnapshot {
    readonly status: string;
    readonly revision: number;
    readonly sheets: readonly { readonly index: number; readonly name: string; readonly visible: boolean; readonly worksheet: boolean }[];
    readonly activeSheet: number;
    readonly editing: boolean;
    readonly activeCell: { readonly ref: string; readonly content: string } | null;
    readonly zoom: number;
  }

  export type XlsxEditResult = { readonly ok: true } | { readonly ok: false; readonly refusal: { readonly code: string } };

  export interface XlsxEditorInstance {
    snapshot(): XlsxEditorSnapshot;
    setActiveSheet(index: number): boolean;
    select(anchor: { row: number; col: number }, focus?: { row: number; col: number }): boolean;
    enterValue(text: string, at?: { row: number; col: number }): XlsxEditResult;
  }

  export interface XlsxEditorRef {
    save(): Uint8Array | null;
    load(bytes: Uint8Array | ArrayBuffer): Promise<XlsxEditorSnapshot | null>;
    getEditor(): XlsxEditorInstance | null;
    snapshot(): XlsxEditorSnapshot;
    focus(): void;
  }

  export interface XlsxEditorProps {
    document?: Uint8Array | ArrayBuffer;
    mode?: 'edit' | 'view';
    colorMode?: 'light' | 'dark' | 'system';
    className?: string;
    style?: CSSProperties;
    onSave?: (bytes: Uint8Array) => void;
    onChange?: (snapshot: XlsxEditorSnapshot) => void;
  }

  export const XlsxEditor: ForwardRefExoticComponent<XlsxEditorProps & RefAttributes<XlsxEditorRef>>;
}

declare module '@xlsx-editor.dev/react/styles.css';
