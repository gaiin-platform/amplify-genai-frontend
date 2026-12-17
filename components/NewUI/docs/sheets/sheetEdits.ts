import { buildEditsPrompt, isStr, parseEditsBlock, type EditOutcomeOf, type EditsBlock, type EditsParseResult, type OpenFileInfo } from '../editsFormat';
import { cellRef, cellsByRow, columnLetters, parseCellRef, type SheetRead, type WorkbookRead } from './xlsxRead';

export const SHEET_EDITS_LANG = 'sheetEdits';

export const MAX_SHEET_CONTEXT_CHARS = 60_000;
export const MAX_SHEET_EDITS = 500;

export interface SheetEdit {
  sheet: string;
  cell: string;
  from: string;
  to: string;
}

export type SheetEditsBlock = EditsBlock<SheetEdit>;

const asText = (v: unknown): string | null =>
  isStr(v) ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v === null ? '' : null;

export const parseSheetEdits = (raw: string): EditsParseResult<SheetEdit> =>
  parseEditsBlock<SheetEdit>(
    raw,
    'spreadsheet',
    (e, n) => {
      if (!e || !isStr(e.sheet) || !e.sheet) return `Edit ${n} does not name a sheet.`;
      if (!isStr(e.cell) || !parseCellRef(e.cell)) return `Edit ${n} does not name a single cell like B3.`;
      const from = asText(e.from === undefined ? '' : e.from);
      const to = asText(e.to);
      if (from === null || to === null) return `Edit ${n} is missing its old or new value.`;
      return { sheet: e.sheet, cell: e.cell.replace(/\$/g, '').toUpperCase(), from, to };
    },
    { max: MAX_SHEET_EDITS, tooMany: 'cell edits' },
  );

export const shownContent = (cell: { value: string; formula?: string } | undefined): string =>
  !cell ? '' : cell.formula !== undefined ? `=${cell.formula}` : cell.value;

const flat = (s: string) => s.replace(/[\t\r\n]+/g, ' ');

function sheetGrid(sheet: SheetRead, budget: number): { text: string; truncated: boolean } {
  const lines = [`Sheet "${sheet.name}"${sheet.maxRow ? ` (cells A1:${cellRef(sheet.maxRow - 1, sheet.maxCol - 1)})` : ' (empty)'}:`];
  if (!sheet.maxRow) return { text: lines[0], truncated: false };
  const rows = cellsByRow(sheet);
  const lastCol = rows.reduce((m, r) => Math.max(m, r.cells[r.cells.length - 1]?.col ?? 0), 0);
  let used = lines[0].length;
  let header = '';
  for (let c = 0; c <= lastCol; c++) {
    header += `\t${columnLetters(c)}`;
    if (used + header.length + 1 > budget) return { text: lines[0], truncated: true };
  }
  lines.push(header);
  used += header.length + 1;
  for (const { row, cells } of rows) {
    let line = String(row + 1);
    let col = -1;
    let any = false;
    for (const { col: c, cell } of cells) {
      const shown = flat(shownContent(cell));
      if (!shown) continue;
      line += '\t'.repeat(c - col) + (cell.formula !== undefined && cell.value ? `${shown} → ${flat(cell.value)}` : shown);
      col = c;
      any = true;
      if (used + line.length + 1 > budget) return { text: lines.join('\n'), truncated: true };
    }
    if (!any) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return { text: lines.join('\n'), truncated: false };
}

export function buildSheetContextPrompt(
  doc: OpenFileInfo,
  workbook: WorkbookRead,
  maxChars: number = MAX_SHEET_CONTEXT_CHARS,
): string {
  const parts: string[] = [];
  let left = maxChars;
  let truncated = false;
  for (const sheet of workbook.sheets) {
    if (left <= 200) {
      truncated = true;
      break;
    }
    const grid = sheetGrid(sheet, left);
    parts.push(grid.text);
    left -= grid.text.length + 2;
    truncated = truncated || grid.truncated || !!sheet.truncated;
  }
  const example = workbook.sheets[0]?.name ?? 'Sheet1';
  return buildEditsPrompt({
    doc,
    fileLabel: 'an Excel spreadsheet',
    noun: 'spreadsheet',
    contentWord: 'These are its current cells',
    howToRead: [
      'Each sheet is a tab-separated grid: the first row is column letters, each line starts with its row number, and empty rows are left out.',
      'A formula cell shows as =FORMULA → its calculated value.',
    ],
    body: parts.join('\n\n'),
    empty: '(the spreadsheet is empty)',
    truncated,
    truncatedNote: 'The spreadsheet is larger than this; only the beginning is shown. Say so if the answer depends on the rest.',
    changeTarget: 'it',
    lang: SHEET_EDITS_LANG,
    example: {
      docId: doc.docId,
      summary: 'One sentence describing the change',
      edits: [
        { sheet: example, cell: 'B5', from: '', to: '=SUM(B2:B4)' },
        { sheet: example, cell: 'A5', from: '', to: 'Total' },
        { sheet: example, cell: 'C2', from: '1100', to: '1250' },
      ],
    },
    rules: [
      '- One edit per cell. "from" is exactly what the grid shows for that cell now ("" if empty, =FORMULA for a formula, without the → value part).',
      '- "to" is what to type into the cell: text, a number without thousands separators, a date as YYYY-MM-DD, or a formula starting with =. Use "" to clear a cell.',
      '- Use standard Excel functions only. Prefer formulas over hard-coded results when the value depends on other cells.',
      '- Only include cells that change.',
      '- Your changes are applied to the spreadsheet automatically and saved as a new version the user can undo or restore, so you can say you made the changes.',
    ],
  });
}

export interface SheetEditorLike {
  snapshot(): { sheets: readonly { index: number; name: string; worksheet: boolean }[]; activeSheet: number; editing?: boolean };
  setActiveSheet(index: number): boolean;
  enterValue(text: string, at?: { row: number; col: number }): { ok: true } | { ok: false; refusal: { code: string } };
  clearValues?(): unknown;
  select?(anchor: { row: number; col: number }, focus?: { row: number; col: number }): boolean;
}

const REFUSALS: Record<string, string> = {
  locked: 'That cell is locked by sheet protection.',
  'view-mode': 'The spreadsheet is read-only.',
  'unsupported-function': 'The formula uses a function the editor does not support.',
  'shared-formula': 'That cell is part of a shared or array formula.',
  'cell-alternate-content': 'That cell holds content the editor cannot change.',
  loading: 'The spreadsheet is still opening.',
};

export const sameContent = (a: string, b: string) => a.trim() === b.trim() || (isNumeric(a) && isNumeric(b) && Number(a) === Number(b));
const isNumeric = (s: string) => s.trim() !== '' && Number.isFinite(Number(s));

export function sheetIndex(editor: SheetEditorLike, name: string): number {
  const sheets = editor.snapshot().sheets;
  const exact = sheets.find((s) => s.name === name && s.worksheet);
  const loose = exact ?? sheets.find((s) => s.name.toLowerCase() === name.toLowerCase() && s.worksheet);
  return loose ? loose.index : -1;
}

export function applySheetEdits(editor: SheetEditorLike, current: WorkbookRead, edits: readonly SheetEdit[]): EditOutcomeOf<SheetEdit>[] {
  const shown = editor.snapshot().activeSheet;
  const outcomes = edits.map((edit): EditOutcomeOf<SheetEdit> => {
    const fail = (message: string): EditOutcomeOf<SheetEdit> => ({ edit, ok: false, message });
    const pos = parseCellRef(edit.cell);
    if (!pos) return fail(`"${edit.cell}" is not a cell.`);
    const index = sheetIndex(editor, edit.sheet);
    if (index < 0) return fail(`There is no sheet named "${edit.sheet}".`);
    const sheet = current.sheets.find((s) => s.name.toLowerCase() === editor.snapshot().sheets[index]?.name.toLowerCase());
    const now = shownContent(sheet?.cells.get(edit.cell));
    if (!sameContent(now, edit.from)) {
      return fail(now ? `${edit.cell} now holds "${now}", not "${edit.from}". It may have changed.` : `${edit.cell} is now empty, not "${edit.from}".`);
    }
    if (sameContent(now, edit.to)) return { edit, ok: true };
    try {
      if (editor.snapshot().activeSheet !== index && !editor.setActiveSheet(index)) return fail('Could not open that sheet.');
      const res = editor.enterValue(edit.to.replace(/\r\n/g, '\n'), pos);
      if (!res.ok) return fail(REFUSALS[res.refusal.code] ?? `The editor refused the change (${res.refusal.code}).`);
      return { edit, ok: true };
    } catch (e) {
      return fail((e as Error)?.message || 'The editor failed.');
    }
  });
  if (shown >= 0 && editor.snapshot().activeSheet !== shown) editor.setActiveSheet(shown);
  return outcomes;
}

export function revealSheetEdit(editor: SheetEditorLike, edit: SheetEdit): boolean {
  const pos = parseCellRef(edit.cell);
  const index = sheetIndex(editor, edit.sheet);
  if (!pos || index < 0 || !editor.select) return false;
  if (editor.snapshot().activeSheet !== index && !editor.setActiveSheet(index)) return false;
  return editor.select(pos);
}
