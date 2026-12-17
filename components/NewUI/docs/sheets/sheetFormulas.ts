import FormulaParser, { SSF } from 'fast-formula-parser';
import JSZip from 'jszip';

import { escapeXml } from '../ooxml';
import { contextFunctions, extraFunctions } from './formulaFunctions';
import { cellRef, colNumber, readWorkbook, type CellRead, type SheetRead, type WorkbookRead } from './xlsxRead';

export const MAX_RANGE_CELLS = 1_000_000;

export type Computed = number | string | boolean | { error: string };
export type ComputedWorkbook = Map<string, Map<string, Computed | null>>;

const isError = (v: unknown): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v;

const MAX_DEPTH = 100;

class Unknown extends Error {}

function storedValue(cell: CellRead | undefined): Computed | null {
  if (!cell || cell.value === '') return null;
  switch (cell.type) {
    case 'number': {
      const n = Number(cell.value);
      return Number.isFinite(n) ? n : cell.value;
    }
    case 'boolean':
      return cell.value === 'TRUE';
    case 'error':
      return { error: cell.value };
    default:
      return cell.value;
  }
}

export function computeWorkbook(wb: WorkbookRead): ComputedWorkbook {
  const byName = new Map<string, SheetRead>();
  for (const s of wb.sheets) byName.set(s.name.toLowerCase(), s);
  const results: ComputedWorkbook = new Map(wb.sheets.map((s) => [s.name, new Map()]));
  const inProgress = new Set<string>();

  const sheetOf = (name: string | undefined, fallback: SheetRead): SheetRead => {
    if (!name) return fallback;
    const s = byName.get(name.replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
    if (!s) throw new Unknown('unknown sheet');
    return s;
  };

  const valueOf = (sheet: SheetRead, row: number, col: number): unknown => {
    const ref = cellRef(row, col);
    const cell = sheet.cells.get(ref);
    if (!cell) return null;
    if (cell.formula === undefined) return toEngine(storedValue(cell));
    const r = evaluate(sheet, ref, cell);
    return toEngine(r === null ? storedValue(cell) : r);
  };

  const toEngine = (v: Computed | null): unknown => (isError(v) ? new FormulaParser.FormulaError(v.error) : v);

  let current: SheetRead = wb.sheets[0];
  const parsers: FormulaParser[] = [];
  let depth = 0;
  const makeParser = () => {
    const parser = new FormulaParser({
      functions: extraFunctions,
      functionsNeedContext: contextFunctions,
      onCell: ({ sheet, row, col }: { sheet?: string; row: number; col: number }) => valueOf(sheetOf(sheet, current), row - 1, col - 1),
      onRange: ({ sheet, from, to }: { sheet?: string; from: { row: number; col: number }; to: { row: number; col: number } }) => {
        const s = sheetOf(sheet, current);
        const lastRow = Math.min(to.row, Math.max(s.maxRow, from.row));
        const lastCol = Math.min(to.col, Math.max(s.maxCol, from.col));
        if ((lastRow - from.row + 1) * (lastCol - from.col + 1) > MAX_RANGE_CELLS) throw new Unknown('range too large');
        const out: unknown[][] = [];
        for (let r = from.row; r <= lastRow; r++) {
          const line: unknown[] = [];
          for (let c = from.col; c <= lastCol; c++) line.push(valueOf(s, r - 1, c - 1));
          out.push(line);
        }
        return out;
      },
      onVariable: (name: string) => {
        const ref = resolveName(wb, name, current.name);
        if (!ref) throw new Unknown('unsupported defined name');
        sheetOf(ref.sheet, current);
        return ref;
      },
    });
    const index = parser.functions.INDEX;
    parser.functions.INDEX = (context: unknown, range: any, ...rest: unknown[]) => {
      const res: any = index(context, range, ...rest);
      const sheet = range?.ref?.sheet;
      if (sheet && res?.ref && res.ref.sheet === undefined) res.ref.sheet = sheet;
      return res;
    };
    return parser;
  };

  function evaluate(sheet: SheetRead, ref: string, cell: CellRead): Computed | null {
    const memo = results.get(sheet.name)!;
    if (memo.has(ref)) return memo.get(ref)!;
    const key = `${sheet.name}!${ref}`;
    if (inProgress.has(key)) throw new Unknown('circular reference');
    if (depth >= MAX_DEPTH) throw new Unknown('chain too deep');
    inProgress.add(key);
    const outer = current;
    current = sheet;
    depth++;
    let result: Computed | null;
    try {
      const pos = /^([A-Z]+)(\d+)$/.exec(ref)!;
      let col = 0;
      for (const ch of pos[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
      const parser = (parsers[depth - 1] ??= makeParser());
      result = fromEngine(parser.parse(cell.formula!, { sheet: sheet.name, row: Number(pos[2]), col }));
    } catch {
      result = null;
    } finally {
      current = outer;
      depth--;
      inProgress.delete(key);
    }
    memo.set(ref, result);
    return result;
  }

  for (const sheet of wb.sheets) {
    const refs = Array.from(sheet.cells.entries()).filter(([, c]) => c.formula !== undefined);
    for (const [ref, cell] of refs) evaluate(sheet, ref, cell);
  }
  return results;
}

type EngineRef =
  | { sheet?: string; row: number; col: number }
  | { sheet?: string; from: { row: number; col: number }; to: { row: number; col: number } };

export function resolveName(wb: WorkbookRead, name: string, sheetName: string): EngineRef | null {
  const lower = name.toLowerCase();
  const candidates = (wb.names ?? []).filter((n) => n.name.toLowerCase() === lower);
  const found =
    candidates.find((n) => n.sheet !== undefined && n.sheet.toLowerCase() === sheetName.toLowerCase()) ??
    candidates.find((n) => n.sheet === undefined);
  if (!found) return null;
  const m = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(found.ref);
  if (!m) return null;
  const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2] ?? found.sheet;
  const from = { row: Number(m[4]), col: colNumber(m[3]) };
  if (!m[5]) return { sheet, ...from };
  return { sheet, from, to: { row: Number(m[6]), col: colNumber(m[5]) } };
}

function fromEngine(v: unknown): Computed | null {
  while (Array.isArray(v)) v = v[0]?.[0] ?? v[0];
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : { error: '#NUM!' };
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof FormulaParser.FormulaError) return { error: v.error ?? String(v) };
  return null;
}

export function sameAsStored(computed: Computed, cell: CellRead | undefined): boolean {
  const stored = storedValue(cell);
  if (stored === null) return false;
  if (typeof computed === 'number' && typeof stored === 'number') {
    return computed === stored || Math.abs(computed - stored) <= 1e-9 * Math.max(1, Math.abs(computed));
  }
  if (isError(computed) || isError(stored)) return isError(computed) && isError(stored) && computed.error === stored.error;
  return computed === stored;
}

export function formatComputed(v: Computed, format?: string): string {
  if (isError(v)) return v.error;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return v;
  try {
    return String(SSF.format(format || 'General', v)).trim();
  } catch {
    return String(v);
  }
}

function withValue(open: string, body: string, v: Computed): string {
  let tag = open.replace(/\s+t="[^"]*"/, '');
  let text: string;
  if (typeof v === 'number') text = String(v);
  else if (typeof v === 'boolean') {
    tag = tag.replace(/^<c\b/, '<c t="b"');
    text = v ? '1' : '0';
  } else if (isError(v)) {
    tag = tag.replace(/^<c\b/, '<c t="e"');
    text = v.error;
  } else {
    tag = tag.replace(/^<c\b/, '<c t="str"');
    text = v;
  }
  const rest = body.replace(/<v>[\s\S]*?<\/v>|<v\s*\/>/g, '').replace(/<is>[\s\S]*?<\/is>/g, '');
  const withV = rest.replace(/(<f\b[^>]*\/>|<f\b[^>]*>[\s\S]*?<\/f>)/, `$1<v>${escapeXml(text)}</v>`);
  return `${tag}${withV}</c>`;
}

export function injectSheetValues(xml: string, values: Map<string, Computed | null>): string {
  return xml.replace(/(<sheetData\b[^>]*>)([\s\S]*?)(<\/sheetData>)/, (_, open: string, data: string, close: string) => {
    const cells = data.replace(/(<c\b[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (whole: string, open: string, body?: string) => {
      if (body === undefined || !/<f\b/.test(body)) return whole;
      const tag = `${open}>`;
      const ref = /\sr="([^"]+)"/.exec(tag)?.[1];
      const v = ref ? values.get(ref) : undefined;
      return v === undefined || v === null ? whole : withValue(tag, body, v);
    });
    return open + cells + close;
  });
}

export async function withComputedValues(bytes: Uint8Array): Promise<Uint8Array> {
  try {
    const wb = await readWorkbook(bytes, { maxCellsPerSheet: 200_000 });
    const computed = computeWorkbook(wb);
    const zip = await JSZip.loadAsync(bytes);
    let changed = false;
    for (const sheet of wb.sheets) {
      const values = computed.get(sheet.name);
      if (!sheet.path || !values) continue;
      const stale = new Map<string, Computed | null>();
      values.forEach((v, ref) => {
        if (v !== null && !sameAsStored(v, sheet.cells.get(ref))) stale.set(ref, v);
      });
      if (!stale.size) continue;
      const xml = await zip.file(sheet.path)?.async('string');
      if (xml === undefined) continue;
      zip.file(sheet.path, injectSheetValues(xml, stale));
      changed = true;
    }
    if (!changed) return bytes;
    if (zip.file('xl/calcChain.xml')) {
      zip.remove('xl/calcChain.xml');
      const types = await zip.file('[Content_Types].xml')?.async('string');
      if (types) zip.file('[Content_Types].xml', types.replace(/<Override\b[^>]*calcChain[^>]*\/>/g, ''));
      const rels = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
      if (rels) zip.file('xl/_rels/workbook.xml.rels', rels.replace(/<Relationship\b[^>]*calcChain[^>]*\/>/g, ''));
    }
    return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  } catch {
    return bytes;
  }
}
