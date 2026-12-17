import { buildEditsPrompt, isStr, parseEditsBlock, type EditOutcomeOf, type EditsBlock, type EditsParseResult, type OpenFileInfo } from '../editsFormat';
import type { AutomationHandle, AutomationOperation, AutomationValue } from '@pptx-editor.dev/core/editor';

export const SLIDE_EDITS_LANG = 'slideEdits';

export const MAX_SLIDE_CONTEXT_CHARS = 60_000;
export const MAX_SLIDE_EDITS = 200;

export type SlideEdit =
  | { op: 'text'; slide: string; shape: string; from: string; to: string }
  | { op: 'cell'; slide: string; shape: string; row: number; col: number; from: string; to: string }
  | { op: 'notes'; slide: string; from: string; to: string }
  | { op: 'addSlide'; after: string; layout?: string; title?: string; body?: string; notes?: string }
  | { op: 'deleteSlide'; slide: string; title: string };

export type SlideEditsBlock = EditsBlock<SlideEdit>;

const asId = (v: unknown): string | null => (isStr(v) && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
const asText = (v: unknown): string | null => (isStr(v) ? v : typeof v === 'number' ? String(v) : v === undefined || v === null ? '' : null);
const asIndex = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null);

export const parseSlideEdits = (raw: string): EditsParseResult<SlideEdit> =>
  parseEditsBlock<SlideEdit>(
    raw,
    'presentation',
    (input, n) => {
      const e = input ?? {};
      const op = e.op ?? (e.shape !== undefined ? 'text' : undefined);
      const slide = asId(e.slide);
      const from = asText(e.from);
      const to = asText(e.to);
      switch (op) {
        case 'text': {
          const shape = asId(e.shape);
          if (!slide || !shape) return `Edit ${n} does not name its slide and shape.`;
          if (from === null || to === null) return `Edit ${n} is missing its old or new text.`;
          return { op, slide, shape, from, to };
        }
        case 'cell': {
          const shape = asId(e.shape);
          const row = asIndex(e.row);
          const col = asIndex(e.col);
          if (!slide || !shape || !row || !col) return `Edit ${n} does not name its slide, table, row and column.`;
          if (from === null || to === null) return `Edit ${n} is missing its old or new text.`;
          return { op, slide, shape, row, col, from, to };
        }
        case 'notes':
          if (!slide) return `Edit ${n} does not name its slide.`;
          if (from === null || to === null) return `Edit ${n} is missing its old or new notes.`;
          return { op, slide, from, to };
        case 'addSlide': {
          const pick = (v: unknown) => (isStr(v) && v !== '' ? v : undefined);
          return { op, after: asId(e.after) ?? 'end', layout: pick(e.layout), title: pick(e.title), body: pick(e.body), notes: pick(e.notes) };
        }
        case 'deleteSlide':
          if (!slide) return `Edit ${n} does not name its slide.`;
          return { op, slide, title: asText(e.title) ?? '' };
        default:
          return `Edit ${n} has an unknown kind of change.`;
      }
    },
    { max: MAX_SLIDE_EDITS },
  );

export interface AutomationLike {
  execute(request: { operations: readonly AutomationOperation[]; historyGroup?: string }): {
    ok: boolean;
    results: readonly ({ status: 'ok'; value: AutomationValue } | { status: 'error'; error: { code: string; message: string } } | { status: 'skipped' })[];
  };
}

export interface ShapeRead {
  id: string;
  name: string;
  type: string;
  placeholder?: string;
  text?: string;
  table?: string[][];
  box: { left: number; top: number; width: number; height: number };
  handle: AutomationHandle;
}

export interface SlideRead {
  id: string;
  index: number;
  hidden: boolean;
  layout: string;
  shapes: ShapeRead[];
  notes: string;
  handle: AutomationHandle;
}

export interface DeckRead {
  slides: SlideRead[];
  layouts: { id: string; name: string; type: string | null }[];
}

class AutomationFailure extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

function run(host: AutomationLike, op: AutomationOperation, historyGroup?: string): AutomationValue {
  const res = host.execute({ operations: [op], historyGroup });
  const r = res.results[0];
  if (!r || r.status !== 'ok') {
    const err = r && r.status === 'error' ? r.error : { code: 'failed', message: 'The editor did not run the change.' };
    throw new AutomationFailure(err.code, err.message);
  }
  return r.value;
}

const handlesOf = (v: AutomationValue): AutomationHandle[] => (v.kind === 'handles' ? (v.handles as AutomationHandle[]) : []);
const textOf = (v: AutomationValue): string | undefined => (v.kind === 'text' ? String(v.text) : undefined);

export const normalizeText = (s: string): string => s.replace(/\r\n|\r|\v|\u2028|\u2029/g, '\n');
const sameText = (a: string, b: string) => normalizeText(a).replace(/[ \t]+\n/g, '\n').trim() === normalizeText(b).replace(/[ \t]+\n/g, '\n').trim();

function readShapes(host: AutomationLike, container: AutomationHandle, out: ShapeRead[], depth = 0) {
  for (const handle of handlesOf(run(host, { op: 'listShapes', container, orNull: true }))) {
    const shape = run(host, { op: 'readShape', shape: handle }).shape as {
      id: string;
      name: string;
      type: string;
      left: number;
      top: number;
      width: number;
      height: number;
      hasTextFrame: boolean;
      placeholder: { type: string } | null;
    };
    const read: ShapeRead = {
      id: shape.id,
      name: shape.name,
      type: shape.type,
      box: { left: shape.left, top: shape.top, width: shape.width, height: shape.height },
      handle,
    };
    if (shape.placeholder) read.placeholder = shape.placeholder.type;
    if (shape.type === 'table') {
      const table = run(host, { op: 'readTable', shape: handle }).table as { values: string[][] };
      read.table = table.values.map((row) => row.map(normalizeText));
    } else if (shape.hasTextFrame) {
      const t = textOf(run(host, { op: 'readText', shape: handle, orNull: true }));
      if (t !== undefined) read.text = normalizeText(t);
    }
    if (shape.type === 'group' && depth < 4) readShapes(host, handle, out, depth + 1);
    else out.push(read);
  }
}

export function readSlide(host: AutomationLike, handle: AutomationHandle, layoutNames?: Map<string, string>): SlideRead {
  const s = run(host, { op: 'readSlide', slide: handle }).slide as { id: string; index: number; hidden: boolean; layout: AutomationHandle | null };
  const shapes: ShapeRead[] = [];
  readShapes(host, handle, shapes);
  let notes = '';
  try {
    notes = normalizeText(textOf(run(host, { op: 'readSlideNotes', slide: handle })) ?? '');
  } catch {
  }
  const layout = (s.layout && layoutNames?.get(s.layout.ref)) ?? '';
  return { id: s.id, index: s.index, hidden: s.hidden, layout, shapes, notes, handle };
}

export function readSlideAt(host: AutomationLike, index: number): SlideRead | null {
  try {
    const v = run(host, { op: 'getSlide', key: { index }, orNull: true });
    return v.kind === 'handle' ? readSlide(host, v.handle as AutomationHandle) : null;
  } catch {
    return null;
  }
}

export function readDeck(host: AutomationLike): DeckRead {
  const layouts: DeckRead['layouts'] = [];
  const layoutNames = new Map<string, string>();
  for (const master of handlesOf(run(host, { op: 'listMasters' }))) {
    for (const layout of handlesOf(run(host, { op: 'listLayouts', master }))) {
      const l = run(host, { op: 'readLayout', layout }).layout as { id: string; name: string; type: string | null };
      layouts.push({ id: l.id, name: l.name, type: l.type });
      layoutNames.set(layout.ref, l.name);
    }
  }
  const slides = handlesOf(run(host, { op: 'listSlides' })).map((handle) => readSlide(host, handle, layoutNames));
  return { slides, layouts };
}

const TITLE_TYPES = new Set(['title', 'ctrTitle']);
const BODY_TYPES = new Set(['body', 'obj', 'subTitle']);

export const slideTitle = (slide: SlideRead): string =>
  slide.shapes.find((s) => s.placeholder && TITLE_TYPES.has(s.placeholder))?.text?.trim() ?? '';

function slideText(slide: SlideRead): string {
  const lines = [`Slide ${slide.index + 1} (slide "${slide.id}"${slide.layout ? `, layout "${slide.layout}"` : ''}${slide.hidden ? ', hidden' : ''})`];
  for (const s of slide.shapes) {
    const kind = s.placeholder ? `${s.placeholder} placeholder` : s.type;
    if (s.table) {
      lines.push(`  shape "${s.id}" ${JSON.stringify(s.name)} (table, ${s.table.length}x${s.table[0]?.length ?? 0}):`);
      s.table.forEach((row, r) => lines.push(`    row ${r + 1}: ${row.map((c) => JSON.stringify(c)).join(' | ')}`));
    } else if (s.text !== undefined) {
      lines.push(`  shape "${s.id}" ${JSON.stringify(s.name)} (${kind}): ${JSON.stringify(s.text)}`);
    } else {
      lines.push(`  shape "${s.id}" ${JSON.stringify(s.name)} (${kind}, no text)`);
    }
  }
  if (slide.notes.trim()) lines.push(`  notes: ${JSON.stringify(slide.notes)}`);
  return lines.join('\n');
}

export function buildSlideContextPrompt(doc: OpenFileInfo, deck: DeckRead, maxChars: number = MAX_SLIDE_CONTEXT_CHARS): string {
  const parts: string[] = [];
  let left = maxChars;
  let truncated = false;
  for (const slide of deck.slides) {
    const text = slideText(slide);
    if (text.length > left) {
      truncated = true;
      break;
    }
    parts.push(text);
    left -= text.length + 2;
  }
  const first = deck.slides[0];
  const firstText = first?.shapes.find((s) => s.text !== undefined);
  const example = {
    docId: doc.docId,
    summary: 'One sentence describing the change',
    edits: [
      { op: 'text', slide: first?.id ?? '256', shape: firstText?.id ?? '2', from: firstText?.text ?? 'Old title', to: 'New title' },
      { op: 'notes', slide: first?.id ?? '256', from: first?.notes ?? '', to: 'What to say on this slide' },
      { op: 'addSlide', after: first?.id ?? '256', layout: 'Title and Content', title: 'Next steps', body: 'First point\nSecond point' },
    ],
  };
  return buildEditsPrompt({
    doc,
    fileLabel: 'a PowerPoint presentation',
    noun: 'presentation',
    contentWord: 'This is its current content',
    howToRead: [
      'Each slide lists its shapes with their ids and text as JSON strings (\\n separates paragraphs), tables row by row, and its speaker notes.',
      deck.layouts.length ? `Layouts for new slides: ${deck.layouts.map((l) => JSON.stringify(l.name)).join(', ')}.` : '',
    ],
    body: parts.join('\n\n'),
    empty: '(the presentation has no slides)',
    truncated,
    truncatedNote: 'The presentation is longer than this; only the first slides are shown. Say so if the answer depends on the rest.',
    changeTarget: 'it',
    lang: SLIDE_EDITS_LANG,
    example,
    afterExample: [
      'Kinds of edits ("op"):',
      '- "text": replace all the text of one shape. "slide" and "shape" are the quoted ids above; "from" is the shape\'s whole current text exactly as shown; "to" is the new text, with \\n between paragraphs (bullets).',
      '- "cell": replace one table cell: "slide", "shape", "row" and "col" (counting from 1), "from" and "to".',
      '- "notes": replace a slide\'s speaker notes: "slide", "from" (current notes, "" if none) and "to".',
      '- "addSlide": a new slide after the slide "after" ("start" for the first position, "end" for the last), on one of the layouts listed, with "title", "body" (\\n between bullets) and optional "notes".',
      '- "deleteSlide": remove the slide "slide"; "title" is its current title text.',
    ],
    rules: [
      '- Slide and shape ids are the quoted ids, not slide numbers.',
      '- Keep text short enough to fit its box. Formatting (fonts, colors, positions) is kept; you change text only.',
      '- Only include what changes.',
      '- Your changes are applied to the presentation automatically and saved as a new version the user can undo or restore, so you can say you made the changes.',
    ],
  });
}

const MESSAGES: Record<string, string> = {
  'item-not-found': 'That slide or shape is no longer in the presentation.',
  'read-only': 'The presentation is read-only.',
  'not-text': 'That shape cannot hold text.',
  'invalid-handle': 'That slide or shape is no longer in the presentation.',
};
const messageOf = (e: unknown) => {
  if (!(e instanceof AutomationFailure)) return 'The editor could not make the change.';
  if (/notes master/i.test(e.message)) return 'This presentation has no speaker notes layout, so notes cannot be added.';
  return MESSAGES[e.code] ?? `The editor refused the change (${e.message}).`;
};

const findSlide = (deck: DeckRead, id: string) => deck.slides.find((s) => s.id === id);
const findShape = (slide: SlideRead | undefined, id: string) => slide?.shapes.find((s) => s.id === id);

function pickLayout(deck: DeckRead, name?: string) {
  const byName = name ? deck.layouts.find((l) => l.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined;
  return byName ?? deck.layouts.find((l) => l.type === 'obj') ?? deck.layouts.find((l) => l.type === 'tx') ?? deck.layouts[0];
}

export function applySlideEdits(host: AutomationLike, edits: readonly SlideEdit[], historyGroup: string): EditOutcomeOf<SlideEdit>[] {
  const outcomes: EditOutcomeOf<SlideEdit>[] = [];
  let deck: DeckRead | null = null;
  for (const edit of edits) {
    try {
      deck ??= readDeck(host);
      const problem = applyOne(host, deck, edit, historyGroup);
      outcomes.push(problem ? { edit, ok: false, message: problem } : { edit, ok: true });
      if (edit.op === 'addSlide' || edit.op === 'deleteSlide') deck = null;
    } catch (e) {
      outcomes.push({ edit, ok: false, message: messageOf(e) });
      deck = null;
    }
  }
  return outcomes;
}

function setTextKeepingFormat(host: AutomationLike, shape: ShapeRead, to: string, group: string) {
  const from = shape.text ?? '';
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) start++;
  let end = 0;
  while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  const span = { start, length: from.length - start - end };
  const text = to.slice(start, to.length - end);
  if (span.length === 0 && text === '') return;
  try {
    run(host, { op: 'setText', shape: shape.handle, span, text }, group);
  } catch {
    run(host, { op: 'setText', shape: shape.handle, text: to }, group);
  }
}

function applyOne(host: AutomationLike, deck: DeckRead, edit: SlideEdit, group: string): string | null {
  const exec = (op: AutomationOperation) => run(host, op, group);
  switch (edit.op) {
    case 'text': {
      const shape = findShape(findSlide(deck, edit.slide), edit.shape);
      if (!shape) return 'That slide or shape is no longer in the presentation.';
      if (shape.text === undefined) return 'That shape has no text to change.';
      if (!sameText(shape.text, edit.from)) return 'The text changed since this was suggested.';
      setTextKeepingFormat(host, shape, normalizeText(edit.to), group);
      shape.text = normalizeText(edit.to);
      return null;
    }
    case 'cell': {
      const shape = findShape(findSlide(deck, edit.slide), edit.shape);
      if (!shape?.table) return 'That table is no longer in the presentation.';
      const current = shape.table[edit.row - 1]?.[edit.col - 1];
      if (current === undefined) return 'That cell is outside the table.';
      if (!sameText(current, edit.from)) return 'The cell changed since this was suggested.';
      exec({ op: 'setTableCell', shape: shape.handle, row: edit.row - 1, column: edit.col - 1, text: normalizeText(edit.to) });
      shape.table[edit.row - 1][edit.col - 1] = normalizeText(edit.to);
      return null;
    }
    case 'notes': {
      const slide = findSlide(deck, edit.slide);
      if (!slide) return 'That slide is no longer in the presentation.';
      if (!sameText(slide.notes, edit.from)) return 'The notes changed since this was suggested.';
      exec({ op: 'setSlideNotes', slide: slide.handle, text: normalizeText(edit.to) });
      slide.notes = normalizeText(edit.to);
      return null;
    }
    case 'deleteSlide': {
      const slide = findSlide(deck, edit.slide);
      if (!slide) return 'That slide is no longer in the presentation.';
      if (!sameText(slideTitle(slide), edit.title)) return 'The slide changed since this was suggested.';
      if (deck.slides.length === 1) return 'A presentation needs at least one slide.';
      exec({ op: 'deleteSlide', slide: slide.handle });
      return null;
    }
    case 'addSlide': {
      let index = deck.slides.length;
      if (edit.after === 'start') index = 0;
      else if (edit.after !== 'end') {
        const after = findSlide(deck, edit.after);
        if (!after) return 'The slide to add after is no longer in the presentation.';
        index = after.index + 1;
      }
      const layout = pickLayout(deck, edit.layout);
      const added = exec({ op: 'addSlide', index, ...(layout ? { layoutId: layout.id } : {}) });
      const slide = added.kind === 'handle' ? (added.handle as AutomationHandle) : null;
      if (!slide) return 'The editor did not add the slide.';
      const shapes: ShapeRead[] = [];
      readShapes(host, slide, shapes);
      const title = shapes.find((s) => s.placeholder && TITLE_TYPES.has(s.placeholder));
      const body = shapes.find((s) => s.placeholder && BODY_TYPES.has(s.placeholder));
      if (edit.title) {
        if (title) exec({ op: 'setText', shape: title.handle, text: normalizeText(edit.title) });
        else return 'The slide was added, but its layout has no title box.';
      }
      if (edit.body) {
        if (body) exec({ op: 'setText', shape: body.handle, text: normalizeText(edit.body) });
        else return 'The slide was added, but its layout has no box for the text.';
      }
      if (edit.notes) {
        try {
          exec({ op: 'setSlideNotes', slide, text: normalizeText(edit.notes) });
        } catch {
        }
      }
      return null;
    }
  }
}

export function revealSlideEdit(host: AutomationLike, edit: SlideEdit): boolean {
  try {
    const deck = readDeck(host);
    const id = edit.op === 'addSlide' ? (edit.after === 'start' || edit.after === 'end' ? undefined : edit.after) : edit.slide;
    const slide = id ? findSlide(deck, id) : edit.op === 'addSlide' && edit.after === 'end' ? deck.slides[deck.slides.length - 1] : deck.slides[0];
    if (!slide) return false;
    run(host, { op: 'selectSlides', slides: [slide.handle] });
    const shape = edit.op === 'text' || edit.op === 'cell' ? findShape(slide, edit.shape) : undefined;
    if (shape) run(host, { op: 'selectShapes', shapes: [shape.handle] });
    return true;
  } catch {
    return false;
  }
}
