import type { DocEdit, DocEditsBlock, ParagraphLike } from './docEdits';
import { resolveParagraph, toModelText } from './docEdits';

export type EditStatus = 'pending' | 'accepted' | 'rejected' | 'failed';

export interface Suggestion {
  id: string;
  docId: string;
  summary?: string;
  edits: DocEdit[];
  status: EditStatus[];
  messages: (string | undefined)[];
}

type Listener = () => void;

const suggestions = new Map<string, Suggestion>();
const shown = new Map<string, number>();
const listeners = new Set<Listener>();
let revision = 0;

const notify = () => {
  revision++;
  listeners.forEach((l) => l());
};

export function suggestionIdFor(content: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 + c, 2654435761);
  }
  return `s${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function registerSuggestion(
  id: string,
  block: Pick<DocEditsBlock, 'docId' | 'summary'> & { edits: readonly unknown[] },
): Suggestion {
  const existing = suggestions.get(id);
  if (existing) return existing;
  const s: Suggestion = {
    id,
    docId: block.docId,
    summary: block.summary,
    edits: block.edits as DocEdit[],
    status: block.edits.map(() => 'pending'),
    messages: block.edits.map(() => undefined),
  };
  suggestions.set(id, s);
  notify();
  return s;
}

export function retainSuggestion(id: string): () => void {
  shown.set(id, (shown.get(id) ?? 0) + 1);
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (shown.get(id) ?? 1) - 1;
    if (n > 0) shown.set(id, n);
    else shown.delete(id);
    notify();
  };
}

export const getSuggestion = (id: string): Suggestion | undefined => suggestions.get(id);

export function setEditStatus(id: string, index: number, status: EditStatus, message?: string) {
  const s = suggestions.get(id);
  if (!s || index < 0 || index >= s.edits.length) return;
  s.status = s.status.map((v, i) => (i === index ? status : v));
  s.messages = s.messages.map((v, i) => (i === index ? message : v));
  suggestions.set(id, { ...s });
  notify();
}

export function pendingEditsFor(docId: string): { suggestionId: string; index: number; edit: DocEdit }[] {
  const out: { suggestionId: string; index: number; edit: DocEdit }[] = [];
  suggestions.forEach((s) => {
    if (s.docId !== docId || !shown.has(s.id)) return;
    s.edits.forEach((edit, index) => {
      if (s.status[index] === 'pending') out.push({ suggestionId: s.id, index, edit });
    });
  });
  return out;
}

export function subscribeSuggestions(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const suggestionsRevision = () => revision;

let lastStreamingAt = 0;
const autoApplied = new Set<string>();

export const noteStreaming = (now: number = Date.now()) => {
  lastStreamingAt = now;
};

export const streamedRecently = (windowMs = 20_000, now: number = Date.now()) => now - lastStreamingAt < windowMs;

export function claimAutoApply(id: string): boolean {
  if (autoApplied.has(id)) return false;
  autoApplied.add(id);
  return true;
}

export function resetSuggestions() {
  autoApplied.clear();
  lastStreamingAt = 0;
  suggestions.clear();
  shown.clear();
  notify();
}

export interface MatchLike {
  readonly blockId: string;
  readonly start: number;
  readonly length: number;
}

export interface SuggestionRanges {
  replace: MatchLike[];
  delete: MatchLike[];
  insert: MatchLike[];
}

export function suggestionRanges(
  edits: readonly DocEdit[],
  paragraphs: readonly ParagraphLike[],
  findMatches: (query: string) => readonly MatchLike[],
): SuggestionRanges {
  const out: SuggestionRanges = { replace: [], delete: [], insert: [] };
  for (const edit of edits) {
    const target = resolveParagraph(edit, paragraphs);
    if ('error' in target) continue;
    const match = findMatches(toModelText(edit.find)).find((m) => m.blockId === target.blockId);
    if (!match) continue;
    const range = { blockId: match.blockId, start: match.start, length: match.length };
    if (edit.type === 'replace') out.replace.push(range);
    else if (edit.type === 'delete') out.delete.push(range);
    else out.insert.push(range);
  }
  return out;
}
