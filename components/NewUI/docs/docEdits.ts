import { buildEditsPrompt, isStr, parseEditsBlock, type EditOutcomeOf, type EditsBlock, type EditsParseResult, type OpenFileInfo } from './editsFormat';

export const DOC_EDITS_LANG = 'docEdits';

export const MAX_DOC_CONTEXT_CHARS = 60_000;

export interface ParagraphLike {
  readonly blockId: string;
  readonly text: string;
  readonly acceptedText: string;
}

export interface ExecResultLike {
  ok: boolean;
  code?: string;
  reason?: string;
}

export interface EditableDoc {
  getParagraphs(): readonly ParagraphLike[];
  getParagraphText(blockId: string): ParagraphLike | null;
  exec(command: any): ExecResultLike;
  getSelectionFormatting?(): { styleId?: string | null } | null | undefined;
  getDocumentStyles?(): readonly { styleId: string; name?: string; type?: string }[];
}

export const PARAGRAPH_STYLES = ['Normal', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Quote', 'Code'] as const;
export type ParagraphStyle = (typeof PARAGRAPH_STYLES)[number];

export interface TextMark {
  start: number;
  end: number;
  bold?: boolean;
  italic?: boolean;
}

export type DocEdit =
  | { type: 'replace'; paragraph: string; find: string; replace: string; style?: ParagraphStyle; marks?: TextMark[] }
  | { type: 'insertAfter'; paragraph: string; find: string; text: string }
  | { type: 'delete'; paragraph: string; find: string };

export type DocEditsBlock = EditsBlock<DocEdit>;

export const parseDocEdits = (raw: string): EditsParseResult<DocEdit> =>
  parseEditsBlock<DocEdit>(raw, 'document', (e, n) => {
    if (!e || !isStr(e.paragraph) || !/^p\d+$/.test(e.paragraph)) return `Edit ${n} has no valid paragraph label.`;
    if (!isStr(e.find) || !e.find) return `Edit ${n} does not quote the paragraph it changes.`;
    if (e.type === 'replace' && isStr(e.replace)) {
      const edit: DocEdit = { type: 'replace', paragraph: e.paragraph, find: e.find, replace: e.replace };
      if (e.style !== undefined) {
        if (!PARAGRAPH_STYLES.includes(e.style)) return `Edit ${n} has an unknown style.`;
        edit.style = e.style;
      }
      if (e.marks !== undefined) {
        const marks = parseMarks(e.marks, e.replace.length);
        if (!marks) return `Edit ${n} has invalid bold or italic ranges.`;
        edit.marks = marks;
      }
      return edit;
    }
    if (e.type === 'insertAfter' && isStr(e.text) && e.text.trim()) return { type: 'insertAfter', paragraph: e.paragraph, find: e.find, text: e.text };
    if (e.type === 'delete') return { type: 'delete', paragraph: e.paragraph, find: e.find };
    return `Edit ${n} has an unknown type or is missing its new text.`;
  });

function parseMarks(raw: unknown, length: number): TextMark[] | null {
  if (!Array.isArray(raw)) return null;
  const marks: TextMark[] = [];
  for (const m of raw) {
    if (!m || !Number.isInteger(m.start) || !Number.isInteger(m.end) || m.start < 0 || m.end <= m.start || m.end > length) return null;
    if (m.bold !== undefined && typeof m.bold !== 'boolean') return null;
    if (m.italic !== undefined && typeof m.italic !== 'boolean') return null;
    const mark: TextMark = { start: m.start, end: m.end };
    if (m.bold) mark.bold = true;
    if (m.italic) mark.italic = true;
    marks.push(mark);
  }
  return marks;
}

export const labelOf = (index: number) => `p${index + 1}`;

export function buildDocContextPrompt(
  doc: OpenFileInfo,
  paragraphs: readonly ParagraphLike[],
  maxChars: number = MAX_DOC_CONTEXT_CHARS,
): string {
  const lines: string[] = [];
  let used = 0;
  let truncated = false;
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    const text = p.acceptedText.replace(/￼/g, '[object]');
    if (!text.trim()) continue;
    const line = `[${labelOf(i)}] ${text}`;
    if (used + line.length > maxChars) {
      truncated = true;
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }

  return buildEditsPrompt({
    doc,
    fileLabel: 'a Word document',
    noun: 'document',
    contentWord: 'This is its current text',
    howToRead: [
      'Each paragraph starts with a label like [p3]. Labels are not part of the text.',
      `A replace edit can also set "style" to one of ${PARAGRAPH_STYLES.join(', ')} to change the paragraph's style.`,
    ],
    body: lines.join('\n'),
    empty: '(the document is empty)',
    truncated,
    truncatedNote: 'The document is longer than this; only the beginning is shown. Say so if the answer depends on the rest.',
    changeTarget: 'the document',
    lang: DOC_EDITS_LANG,
    example: {
      docId: doc.docId,
      summary: 'One sentence describing the change',
      edits: [
        { type: 'replace', paragraph: 'p3', find: 'exact words from p3', replace: 'new words' },
        { type: 'insertAfter', paragraph: 'p5', find: 'a few exact words from p5', text: 'New paragraph text' },
        { type: 'delete', paragraph: 'p7', find: 'a few exact words from p7' },
      ],
    },
    rules: [
      '- "find" must be copied exactly from that one paragraph (without its label). For replace, it is the text being replaced; keep it as short as possible while unique in the paragraph.',
      '- To rewrite a whole paragraph, use replace with "find" set to the full paragraph text.',
      '- insertAfter adds new paragraphs after the labelled one; separate several new paragraphs with \\n. Use plain text, no Markdown.',
      '- Only include paragraphs that change. Never repeat unchanged text.',
      '- Your edits are applied to the document automatically and saved as a new version the user can undo or restore, so you can say you made the changes.',
    ],
  });
}

type EditOutcome = EditOutcomeOf<DocEdit>;

export interface ApplyResult {
  applied: number;
  outcomes: EditOutcome[];
}

export function resolveParagraph(
  edit: DocEdit,
  paragraphs: readonly ParagraphLike[],
): { blockId: string } | { error: string } {
  const find = toModelText(edit.find);
  const index = Number(edit.paragraph.slice(1)) - 1;
  const labelled = paragraphs[index];
  if (labelled && labelled.acceptedText.includes(find)) return { blockId: labelled.blockId };
  const matches = paragraphs.filter((p) => p.acceptedText.includes(find));
  if (matches.length === 1) return { blockId: matches[0].blockId };
  if (matches.length === 0) return { error: `Could not find "${preview(edit.find)}" in the document. It may have changed.` };
  return { error: `"${preview(edit.find)}" appears in ${matches.length} places, so the edit was skipped.` };
}

const OBJECT_CHAR = '\uFFFC';
const OBJECT_LABEL = '[object]';
export const toModelText = (s: string) => s.split(OBJECT_LABEL).join(OBJECT_CHAR);
const stripObjects = (s: string) => s.split(OBJECT_LABEL).join('').split(OBJECT_CHAR).join('');

const containerOf = (blockId: string) => blockId.slice(0, Math.max(0, blockId.lastIndexOf('.')));

const HEADING_STYLE = /^(heading|title|subtitle)\b/i;

function styleAtSelection(doc: EditableDoc): string | null {
  try {
    return doc.getSelectionFormatting?.()?.styleId ?? null;
  } catch {
    return null;
  }
}

function bodyStyleId(doc: EditableDoc): string | null {
  try {
    const styles = doc.getDocumentStyles?.() ?? [];
    const normal = styles.find((st) => st.styleId === 'Normal') ?? styles.find((st) => /^normal$/i.test(st.name ?? ''));
    return normal?.styleId ?? null;
  } catch {
    return null;
  }
}

function isHeadingStyle(doc: EditableDoc, styleId: string | null): boolean {
  if (!styleId) return false;
  if (HEADING_STYLE.test(styleId)) return true;
  try {
    const st = doc.getDocumentStyles?.()?.find((x) => x.styleId === styleId);
    return !!st?.name && HEADING_STYLE.test(st.name);
  } catch {
    return false;
  }
}

const preview = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

const fail = (edit: DocEdit, message: string): EditOutcome => ({ edit, ok: false, message });

function applyOne(doc: EditableDoc, edit: DocEdit, blockId: string): EditOutcome {
  const p = doc.getParagraphText(blockId);
  if (!p) return fail(edit, 'The paragraph no longer exists.');
  const find = toModelText(edit.find);

  if (edit.type === 'replace') {
    const start = p.acceptedText.indexOf(find);
    if (start < 0) return fail(edit, `Could not find "${preview(edit.find)}".`);
    const text = stripObjects(edit.replace).replace(/\r?\n/g, ' ');
    if (text !== find) {
      if (find.includes(OBJECT_CHAR)) return fail(edit, 'That text contains an image or other object, which chat edits cannot change.');
      const res = doc.exec({
        type: 'replaceAcceptedText',
        match: { blockId, start, length: find.length, expectedText: find },
        text,
      });
      if (!res.ok) return fail(edit, res.reason || res.code || 'The editor refused the change.');
    }
    return formatReplaced(doc, edit, blockId, start, text.length);
  }

  if (edit.type === 'insertAfter') {
    const end = { blockId, offset: p.text.length };
    const sel = doc.exec({ type: 'setSelection', range: { anchor: end, head: end } });
    if (!sel.ok) return fail(edit, sel.reason || sel.code || 'Could not place the cursor.');
    const sourceStyle = styleAtSelection(doc);
    const text = stripObjects(edit.text).replace(/\r\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
    if (!text) return fail(edit, 'There is no text to add.');
    const res = doc.exec({ type: 'replaceText', text: `\n${text}` });
    if (!res.ok) return fail(edit, res.reason || res.code || 'The editor refused the insertion.');
    if (isHeadingStyle(doc, sourceStyle)) {
      const body = bodyStyleId(doc);
      const added = doc.getParagraphs();
      const i = added.findIndex((x) => x.blockId === blockId);
      const count = text.split('\n').length;
      if (body && i >= 0) {
        const first = added[i + 1];
        const last = added[i + count];
        if (first && last) {
          doc.exec({ type: 'setSelection', range: { anchor: { blockId: first.blockId, offset: 0 }, head: { blockId: last.blockId, offset: last.text.length } } });
          doc.exec({ type: 'setParagraphStyle', styleId: body });
        }
      }
    }
    return { edit, ok: true };
  }

  const all = doc.getParagraphs();
  const i = all.findIndex((x) => x.blockId === blockId);
  const home = containerOf(blockId);
  const prev = i > 0 && containerOf(all[i - 1].blockId) === home ? all[i - 1] : null;
  const next = i >= 0 && i < all.length - 1 && containerOf(all[i + 1].blockId) === home ? all[i + 1] : null;
  let range;
  let keepStyle: string | null = null;
  if (prev) range = { anchor: { blockId: prev.blockId, offset: prev.text.length }, head: { blockId, offset: p.text.length } };
  else if (next) {
    const at = { blockId: next.blockId, offset: 0 };
    if (doc.exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok) keepStyle = styleAtSelection(doc) ?? bodyStyleId(doc);
    range = { anchor: { blockId, offset: 0 }, head: at };
  } else range = { anchor: { blockId, offset: 0 }, head: { blockId, offset: p.text.length } };
  const sel = doc.exec({ type: 'setSelection', range });
  if (!sel.ok) return fail(edit, sel.reason || sel.code || 'Could not select the paragraph.');
  const res = doc.exec({ type: 'replaceText', text: '' });
  if (!res.ok) return fail(edit, res.reason || res.code || 'The editor refused the deletion.');
  if (keepStyle && keepStyle !== styleAtSelection(doc)) doc.exec({ type: 'setParagraphStyle', styleId: keepStyle });
  return { edit, ok: true };
}

function resolveStyleId(doc: EditableDoc, style: ParagraphStyle): string | null {
  if (style === 'Normal') return bodyStyleId(doc);
  const key = (s: string | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, '');
  try {
    const styles = doc.getDocumentStyles?.() ?? [];
    const wanted = key(style);
    const found = styles.find((st) => key(st.styleId) === wanted) ?? styles.find((st) => key(st.name) === wanted);
    return found?.styleId ?? null;
  } catch {
    return null;
  }
}

function formatReplaced(doc: EditableDoc, edit: Extract<DocEdit, { type: 'replace' }>, blockId: string, start: number, length: number): EditOutcome {
  const select = (from: number, to: number) =>
    doc.exec({ type: 'setSelection', range: { anchor: { blockId, offset: start + from }, head: { blockId, offset: start + to } } });
  if (edit.marks && length > 0) {
    const steps: [number, number, Record<string, boolean>][] = [[0, length, { bold: false, italic: false }]];
    for (const m of edit.marks) {
      const marks: Record<string, boolean> = {};
      if (m.bold) marks.bold = true;
      if (m.italic) marks.italic = true;
      if (Object.keys(marks).length && m.end <= length) steps.push([m.start, m.end, marks]);
    }
    for (const [from, to, marks] of steps) {
      const sel = select(from, to);
      const res = sel.ok ? doc.exec({ type: 'applyFormatting', marks }) : sel;
      if (!res.ok) return fail(edit, `The text changed, but its bold or italic could not be set: ${res.reason || res.code || 'the editor refused'}.`);
    }
  }
  if (edit.style) {
    const styleId = resolveStyleId(doc, edit.style);
    if (!styleId) return fail(edit, `The text changed, but this document has no ${styleLabel(edit.style)} style.`);
    const sel = select(0, 0);
    const res = sel.ok ? doc.exec({ type: 'setParagraphStyle', styleId }) : sel;
    if (!res.ok) return fail(edit, `The text changed, but the style could not be set: ${res.reason || res.code || 'the editor refused'}.`);
  }
  return { edit, ok: true };
}

export const styleLabel = (style: ParagraphStyle) =>
  style === 'Normal' ? 'body text' : style.startsWith('Heading') ? `heading ${style.slice(7)}` : style.toLowerCase();

export function applyDocEdits(doc: EditableDoc, edits: readonly DocEdit[]): ApplyResult {
  const snapshot = doc.getParagraphs();
  const targets = edits.map((e) => resolveParagraph(e, snapshot));
  const outcomes = edits.map((edit, i) => {
    const t = targets[i];
    if ('error' in t) return fail(edit, t.error);
    try {
      return applyOne(doc, edit, t.blockId);
    } catch (e) {
      return fail(edit, (e as Error)?.message || 'The editor failed.');
    }
  });
  return { applied: outcomes.filter((o) => o.ok).length, outcomes };
}

export function describeEdit(edit: DocEdit): { label: string; before?: string; after?: string } {
  if (edit.type === 'replace') {
    const restyle = edit.style ? ` (as ${styleLabel(edit.style)})` : '';
    if (edit.replace === edit.find && (edit.style || edit.marks)) return { label: 'Change formatting', before: edit.find, after: `${edit.replace}${restyle}` };
    return { label: 'Replace', before: edit.find, after: `${edit.replace}${restyle}` };
  }
  if (edit.type === 'insertAfter') return { label: 'Add after', before: edit.find, after: edit.text };
  return { label: 'Delete paragraph', before: edit.find };
}
