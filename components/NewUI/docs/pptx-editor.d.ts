declare module '@pptx-editor.dev/react' {
  import type { ForwardRefExoticComponent, RefAttributes } from 'react';
  import type { PptxEditorInstance } from '@pptx-editor.dev/core/editor';

  export interface PptxEditorSnapshot {
    readonly status: 'empty' | 'loading' | 'ready' | 'error';
    readonly revision: number;
    readonly currentSlide: number;
    readonly slideWidth: number;
    readonly slideHeight: number;
    readonly readOnlyReason?: 'damaged-slide' | null;
  }

  export type PptxCommandResult = { readonly ok: true } | { readonly ok: false; readonly reason?: string };

  export interface PptxEditorRef {
    load(bytes: Uint8Array): Promise<PptxCommandResult>;
    save(): Uint8Array | null;
    getEditor(): PptxEditorInstance | null;
    focus(): void;
    exec(command: { type: string; [key: string]: unknown }): PptxCommandResult;
    snapshot(): PptxEditorSnapshot;
  }

  export interface PptxEditorProps {
    document?: Uint8Array;
    mode?: 'edit' | 'view';
    colorMode?: 'light' | 'dark' | 'system';
    className?: string;
    onReady?: (editor: PptxEditorInstance) => void;
    onChange?: (editor: PptxEditorInstance) => void;
    toolbar?: boolean;
    menu?: boolean;
    slideRail?: boolean;
    notesPane?: boolean;
  }

  export const PptxEditor: ForwardRefExoticComponent<PptxEditorProps & RefAttributes<PptxEditorRef>>;
}

declare module '@pptx-editor.dev/core/editor' {
  export interface PptxEditorInstance {
    snapshot(): import('@pptx-editor.dev/react').PptxEditorSnapshot;
  }

  export interface AutomationHandle {
    readonly kind: string;
    readonly ref: string;
  }

  export type AutomationOperation = { readonly op: string; readonly [key: string]: unknown };

  export type AutomationValue = { readonly kind: string; readonly [key: string]: unknown };

  export type AutomationOperationResult =
    | { readonly status: 'ok'; readonly value: AutomationValue }
    | { readonly status: 'error'; readonly error: { readonly code: string; readonly message: string } }
    | { readonly status: 'skipped' };

  export interface AutomationBatchResponse {
    readonly ok: boolean;
    readonly results: readonly AutomationOperationResult[];
    readonly revision: number;
    readonly changed: boolean;
  }

  export interface AutomationHost {
    revision(): number;
    execute(request: {
      operations: readonly AutomationOperation[];
      expectedRevision?: number;
      historyGroup?: string;
    }): AutomationBatchResponse;
    dispose(): void;
  }

  export function createBrowserAutomationHost(editor: PptxEditorInstance): AutomationHost;
}

declare module '@pptx-editor.dev/core/styles/editor.css';
