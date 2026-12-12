import type { DocEdit } from './docEdits';
import type { EditsBlock, OpenFileInfo } from './editsFormat';
import type { SheetEdit } from './sheets/sheetEdits';
import type { SlideEdit } from './slides/slideEdits';

export type AnyEdit = DocEdit | SheetEdit | SlideEdit;

export type OpenDocKind = 'docx' | 'xlsx' | 'pptx';

export interface AcceptOutcome {
  index: number;
  ok: boolean;
  message?: string;
}

export interface AcceptResult {
  error?: string;
  outcomes: AcceptOutcome[];
  version?: number;
}

export interface OpenDocController {
  info(): (OpenFileInfo & { kind: OpenDocKind }) | null;
  conversationId(): string | null;
  contextPrompt(): Promise<string | null>;
  acceptEdits(suggestionId: string, block: EditsBlock<AnyEdit>, indexes: readonly number[]): Promise<AcceptResult>;
  undoSuggestion(suggestionId: string): Promise<boolean>;
  reveal(edit: AnyEdit): boolean;
}

let current: OpenDocController | null = null;

export function setOpenDoc(controller: OpenDocController) {
  current = controller;
}

export function clearOpenDoc(controller: OpenDocController) {
  if (current === controller) current = null;
}

export const getOpenDoc = (): OpenDocController | null => current;

export async function openDocContextPrompt(conversationId: string | null | undefined): Promise<string | null> {
  const doc = current;
  if (!doc?.info() || !conversationId || doc.conversationId() !== conversationId) return null;
  try {
    return await doc.contextPrompt();
  } catch {
    return null;
  }
}

export function waitForOpenDoc(docId: string, timeoutMs = 20_000): Promise<OpenDocController | null> {
  const ready = () => (current?.info()?.docId === docId ? current : null);
  const now = ready();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const doc = ready();
      if (doc) return resolve(doc);
      if (Date.now() - started > timeoutMs) return resolve(null);
      setTimeout(tick, 200);
    };
    setTimeout(tick, 200);
  });
}
