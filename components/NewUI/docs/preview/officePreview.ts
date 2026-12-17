import JSZip from 'jszip';

import { kindOfFile, type DocKind } from '../docKinds';
import { computeWorkbook, formatComputed } from '../sheets/sheetFormulas';
import { decodeXml, docxBlocks, docxParagraphText } from '../ooxml';
import { cellRef, readWorkbook } from '../sheets/xlsxRead';

export interface DocxPreviewBlock {
  kind: 'title' | 'heading' | 'paragraph' | 'bullet' | 'table';
  text?: string;
  rows?: string[][];
}
export interface DocxPreview {
  type: 'docx';
  blocks: DocxPreviewBlock[];
}
export interface XlsxPreview {
  type: 'xlsx';
  sheet: string;
  sheetCount: number;
  cells: string[][];
}
export interface PptxShapePreview {
  role: 'title' | 'subtitle' | 'body';
  lines: string[];
}
export interface PptxPreview {
  type: 'pptx';
  slideCount: number;
  shapes: PptxShapePreview[];
  table?: string[][];
}
export type OfficePreview = DocxPreview | XlsxPreview | PptxPreview;

const MAX_BLOCKS = 14;
const MAX_ROWS = 12;
const MAX_COLS = 6;

const texts = (xml: string, tag: string): string =>
  Array.from(xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g')))
    .map((m) => decodeXml(m[1]))
    .join('');

const paragraphText = (p: string): string => docxParagraphText(p).replace(/\s+/g, ' ').trim();

function readDocx(documentXml: string): DocxPreview {
  const blocks: DocxPreviewBlock[] = [];
  for (const block of docxBlocks(documentXml)) {
    if (blocks.length >= MAX_BLOCKS) break;
    if ('table' in block) {
      const rows = block.table.slice(0, 6).map((row) => row.slice(0, MAX_COLS).map((c) => c.replace(/\s+/g, ' ').trim()));
      if (rows.length) blocks.push({ kind: 'table', rows });
      continue;
    }
    const text = paragraphText(block.paragraph);
    if (!text) continue;
    const { style } = block;
    const kind: DocxPreviewBlock['kind'] = /^(Title)$/i.test(style)
      ? 'title'
      : /^(Heading|Subtitle)/i.test(style)
        ? 'heading'
        : /<w:numPr>/.test(block.paragraph) || /List/i.test(style)
          ? 'bullet'
          : 'paragraph';
    blocks.push({ kind, text: text.slice(0, 300) });
  }
  return { type: 'docx', blocks };
}

async function readXlsx(bytes: Uint8Array): Promise<XlsxPreview> {
  const wb = await readWorkbook(bytes, { maxCellsPerSheet: 2000 });
  const sheet = wb.sheets[0];
  if (!sheet) return { type: 'xlsx', sheet: '', sheetCount: 0, cells: [] };
  let computed: Map<string, unknown> | undefined;
  try {
    computed = computeWorkbook(wb).get(sheet.name) as Map<string, unknown>;
  } catch {
    computed = undefined;
  }
  const rows = Math.min(Math.max(sheet.maxRow + 1, 1), MAX_ROWS);
  const cols = Math.min(Math.max(sheet.maxCol + 1, 1), MAX_COLS);
  const cells: string[][] = [];
  for (let r = 0; r < rows; r++) {
    const line: string[] = [];
    for (let c = 0; c < cols; c++) {
      const ref = cellRef(r, c);
      const cell = sheet.cells.get(ref);
      const value = computed?.get(ref);
      if (value !== undefined && value !== null) {
        line.push(formatComputed(value as never, cell?.format));
      } else if (cell && cell.value !== '') {
        const n = Number(cell.value);
        line.push(cell.type === 'number' && Number.isFinite(n) ? formatComputed(n, cell.format) : cell.value);
      } else {
        line.push('');
      }
    }
    cells.push(line);
  }
  return { type: 'xlsx', sheet: sheet.name, sheetCount: wb.sheets.length, cells };
}

const resolve = (base: string, target: string): string => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
};

async function readPptx(zip: JSZip): Promise<PptxPreview> {
  const read = async (path: string) => (await zip.file(path)?.async('string')) ?? '';
  const pres = await read('ppt/presentation.xml');
  const rels = await read('ppt/_rels/presentation.xml.rels');
  const ids = Array.from(pres.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)).map((m) => m[1]);
  const empty: PptxPreview = { type: 'pptx', slideCount: ids.length, shapes: [] };
  const rel = ids[0] && new RegExp(`<Relationship\\b[^>]*Id="${ids[0]}"[^>]*>`).exec(rels)?.[0];
  const target = rel && /Target="([^"]+)"/.exec(rel)?.[1];
  if (!target) return empty;
  const slide = await read(resolve('ppt/presentation.xml', target));

  const shapes: PptxShapePreview[] = [];
  for (const sp of Array.from(slide.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g))) {
    const xml = sp[0];
    const ph = /<p:ph\b[^>]*>/.exec(xml)?.[0];
    const type = ph ? /\btype="([^"]+)"/.exec(ph)?.[1] ?? 'body' : '';
    const lines = Array.from(xml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g))
      .map((p) => texts(p[0], 'a:t').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 8);
    if (!lines.length) continue;
    const role: PptxShapePreview['role'] = /title/i.test(type) && !/sub/i.test(type) ? 'title' : /subTitle/i.test(type) ? 'subtitle' : 'body';
    shapes.push({ role, lines });
  }
  shapes.sort((a, b) => (a.role === 'title' ? -1 : b.role === 'title' ? 1 : 0));

  let table: string[][] | undefined;
  const tbl = /<a:tbl>[\s\S]*?<\/a:tbl>/.exec(slide)?.[0];
  if (tbl) {
    table = Array.from(tbl.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/g))
      .slice(0, 6)
      .map((tr) => Array.from(tr[0].matchAll(/<a:tc\b[\s\S]*?<\/a:tc>/g)).slice(0, MAX_COLS).map((tc) => texts(tc[0], 'a:t').trim()));
  }
  return { type: 'pptx', slideCount: ids.length, shapes, table };
}

export async function buildOfficePreview(bytes: Uint8Array, kind: DocKind): Promise<OfficePreview | null> {
  try {
    if (kind === 'xlsx') return await readXlsx(bytes);
    const zip = await JSZip.loadAsync(bytes);
    if (kind === 'pptx') return await readPptx(zip);
    const xml = await zip.file('word/document.xml')?.async('string');
    return xml ? readDocx(xml) : null;
  } catch {
    return null;
  }
}

export { kindOfFile };
