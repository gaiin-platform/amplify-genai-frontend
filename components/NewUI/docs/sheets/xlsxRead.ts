import JSZip from 'jszip';

import { decodeXml } from '../ooxml';

export interface CellRead {
  value: string;
  formula?: string;
  type?: 'number' | 'string' | 'boolean' | 'error';
  format?: string;
}

export interface SheetRead {
  name: string;
  path?: string;
  cells: Map<string, CellRead>;
  maxRow: number;
  maxCol: number;
  truncated?: boolean;
}

export interface DefinedNameRead {
  name: string;
  ref: string;
  sheet?: string;
}

export interface WorkbookRead {
  sheets: SheetRead[];
  names?: DefinedNameRead[];
}

export function columnLetters(col: number): string {
  let n = col + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colNumber(letters: string): number {
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col;
}

export function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim());
  if (!m) return null;
  const col = colNumber(m[1]);
  const row = Number(m[2]);
  if (row < 1 || col < 1 || col > 16384 || row > 1048576) return null;
  return { row: row - 1, col: col - 1 };
}

export const cellRef = (row: number, col: number) => `${columnLetters(col)}${row + 1}`;

export interface CellAt {
  col: number;
  cell: CellRead;
}

export function cellsByRow(sheet: SheetRead): Array<{ row: number; cells: CellAt[] }> {
  const rows = new Map<number, CellAt[]>();
  sheet.cells.forEach((cell, ref) => {
    const pos = parseCellRef(ref);
    if (!pos) return;
    const line = rows.get(pos.row);
    if (line) line.push({ col: pos.col, cell });
    else rows.set(pos.row, [{ col: pos.col, cell }]);
  });
  return Array.from(rows, ([row, cells]) => ({ row, cells: cells.sort((a, b) => a.col - b.col) })).sort((a, b) => a.row - b.row);
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decodeXml(m[1]) : undefined;
};

const textOf = (xml: string): string => {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(clean))) out += decodeXml(m[1]);
  return out;
};

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const out: string[] = [];
  const re = /<si>([\s\S]*?)<\/si>|<si\s*\/>/g;
  let m;
  while ((m = re.exec(xml))) out.push(m[1] ? textOf(m[1]) : '');
  return out;
}

const resolveTarget = (target: string) => (target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);

export const MAX_COMPARE_CELLS = 200_000;

export interface ReadLimits {
  maxCellsPerSheet?: number;
}

export async function readWorkbook(bytes: Uint8Array | ArrayBuffer, limits: ReadLimits = {}): Promise<WorkbookRead> {
  const maxCells = limits.maxCellsPerSheet ?? 20_000;
  const zip = await JSZip.loadAsync(bytes);
  const read = async (path: string) => (await zip.file(path)?.async('string')) ?? null;

  const workbook = (await read('xl/workbook.xml')) ?? '';
  const rels = (await read('xl/_rels/workbook.xml.rels')) ?? '';
  const strings = sharedStrings(await read('xl/sharedStrings.xml'));
  const formats = cellFormats(await read('xl/styles.xml'));

  const targets = new Map<string, string>();
  for (const m of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(m, 'Id');
    const target = attr(m, 'Target');
    if (id && target && /worksheet/.test(attr(m, 'Type') ?? '')) targets.set(id, resolveTarget(target));
  }

  const sheets: SheetRead[] = [];
  const sheetNames: string[] = [];
  for (const tag of workbook.match(/<sheet\b[^>]*>/g) ?? []) {
    const name = attr(tag, 'name') ?? '';
    sheetNames.push(name);
    const rid = attr(tag, 'r:id');
    const path = rid ? targets.get(rid) : undefined;
    if (!path) continue;
    const xml = await read(path);
    if (xml === null) continue;
    sheets.push({ ...readSheet(name, xml, strings, maxCells, formats), path });
  }
  const names: DefinedNameRead[] = [];
  const nameRe = /<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g;
  let m: RegExpExecArray | null;
  while ((m = nameRe.exec(workbook))) {
    const tag = `<definedName${m[1]}>`;
    const name = attr(tag, 'name');
    if (!name || name.startsWith('_xlnm.')) continue;
    const local = attr(tag, 'localSheetId');
    names.push({ name, ref: decodeXml(m[2]).trim(), sheet: local !== undefined ? sheetNames[Number(local)] : undefined });
  }
  return { sheets, names };
}

function readSheet(name: string, xml: string, strings: string[], maxCells: number, formats: (string | undefined)[] = []): SheetRead {
  const cells = new Map<string, CellRead>();
  let maxRow = 0;
  let maxCol = 0;
  const shared = new Map<string, { formula: string; row: number; col: number }>();
  const data = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1] ?? '';
  const re = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  let lastRow = 0;
  let lastCol = -1;
  while ((m = re.exec(data)) && cells.size < maxCells) {
    const tag = `<c${m[1]}>`;
    const body = m[2] ?? '';
    let pos = attr(tag, 'r') ? parseCellRef(attr(tag, 'r')!) : null;
    if (!pos) pos = { row: lastRow, col: lastCol + 1 };
    lastRow = pos.row;
    lastCol = pos.col;
    const t = attr(tag, 't');
    const fTag = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
    const v = /<v>([\s\S]*?)<\/v>/.exec(body);
    let value = '';
    if (t === 's') value = v ? strings[Number(v[1])] ?? '' : '';
    else if (t === 'inlineStr') value = textOf(body);
    else if (t === 'b') value = v ? (v[1] === '1' ? 'TRUE' : 'FALSE') : '';
    else value = v ? decodeXml(v[1]) : '';
    let formula: string | undefined;
    if (fTag) {
      const fAttrs = `<f${fTag[1]}>`;
      const text = fTag[2] !== undefined ? decodeXml(fTag[2]) : '';
      const si = attr(fAttrs, 't') === 'shared' ? attr(fAttrs, 'si') : undefined;
      if (si !== undefined && text) shared.set(si, { formula: text, row: pos.row, col: pos.col });
      if (text) formula = text;
      else if (si !== undefined && shared.has(si)) {
        const base = shared.get(si)!;
        formula = shiftFormula(base.formula, pos.row - base.row, pos.col - base.col);
      }
    }
    if (!value && !formula) continue;
    const cell: CellRead = formula ? { value, formula } : { value };
    if (value) {
      cell.type =
        t === 's' || t === 'inlineStr' || t === 'str' || t === 'd' ? 'string' : t === 'b' ? 'boolean' : t === 'e' ? 'error' : 'number';
    }
    const format = formats[Number(attr(tag, 's') ?? 0)];
    if (format) cell.format = format;
    cells.set(cellRef(pos.row, pos.col), cell);
    maxRow = Math.max(maxRow, pos.row + 1);
    maxCol = Math.max(maxCol, pos.col + 1);
  }
  const truncated = !!m && /<v>|<f\b|<is>/.test(data.slice(m.index));
  return truncated ? { name, cells, maxRow, maxCol, truncated } : { name, cells, maxRow, maxCol };
}

export const isTruncated = (workbook: WorkbookRead) => workbook.sheets.some((s) => s.truncated);

const isWordChar = (ch: string | undefined) => !!ch && /[A-Za-z0-9_.]/.test(ch);

export function shiftFormula(formula: string, rows: number, cols: number): string {
  if (!rows && !cols) return formula;
  let out = '';
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < formula.length && !(formula[j] === ch && formula[j + 1] !== ch)) j += formula[j] === ch ? 2 : 1;
      out += formula.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/.exec(formula.slice(i));
    if (m && !isWordChar(formula[i - 1]) && !/[A-Za-z0-9_(!]/.test(formula[i + m[0].length] ?? '')) {
      const col = m[1] ? colNumber(m[2]) : colNumber(m[2]) + cols;
      const row = m[3] ? Number(m[4]) : Number(m[4]) + rows;
      out += col >= 1 && row >= 1 ? `${m[1]}${columnLetters(col - 1)}${m[3]}${row}` : '#REF!';
      i += m[0].length;
      continue;
    }
    const w = /^[A-Za-z0-9_.]+/.exec(formula.slice(i));
    if (w) {
      out += w[0];
      i += w[0].length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}


const BUILTIN_FORMATS: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00',
  14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM',
  20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm', 37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0',
  48: '##0.0E+0', 49: '@',
};

function cellFormats(xml: string | null): (string | undefined)[] {
  if (!xml) return [];
  const custom = new Map<number, string>();
  for (const tag of xml.match(/<numFmt\b[^>]*>/g) ?? []) {
    const id = Number(attr(tag, 'numFmtId'));
    const code = attr(tag, 'formatCode');
    if (Number.isFinite(id) && code !== undefined) custom.set(id, code);
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  return (xfs.match(/<xf\b[^>]*>/g) ?? []).map((tag) => {
    const id = Number(attr(tag, 'numFmtId') ?? 0);
    const code = custom.get(id) ?? BUILTIN_FORMATS[id];
    return code && code !== 'General' ? code : undefined;
  });
}
