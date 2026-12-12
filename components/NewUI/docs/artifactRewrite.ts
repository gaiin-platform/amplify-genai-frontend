import { DOC_EDITS_LANG, type DocEdit, type ParagraphStyle, type TextMark } from './docEdits';
import { markdownToDocumentXml } from './markdownToDocx';
import { unwrapMarkdownFence } from './artifactDocs';
import { parseCsv } from './sheets/csvToXlsx';
import { MAX_SHEET_EDITS, SHEET_EDITS_LANG, sameContent, shownContent, type SheetEdit } from './sheets/sheetEdits';
import { MAX_COMPARE_CELLS, cellRef, cellsByRow, isTruncated, readWorkbook, type WorkbookRead } from './sheets/xlsxRead';
import { allMatches, docxBlocks, docxParagraphRuns, docxParagraphText, runsToMarkdown, type DocxRun } from './ooxml';
import type { DocKind } from './docKinds';

export function docxParagraphs(documentXml: string): string[] {
  return allMatches(documentXml, /<w:p\b(?:[^>]*\/>|[^>]*>([\s\S]*?)<\/w:p>)/g).map((m) => docxParagraphText(m[1] ?? ''));
}

export function styleCategory(styleId: string): ParagraphStyle {
  const heading = /^heading\s*([1-6])$/i.exec(styleId);
  if (heading) return `Heading${heading[1]}` as ParagraphStyle;
  if (/^title$/i.test(styleId)) return 'Heading1';
  if (/quote/i.test(styleId)) return 'Quote';
  if (/^code$/i.test(styleId)) return 'Code';
  return 'Normal';
}

interface ParagraphInfo {
  text: string;
  plain: string;
  key: string;
  style: ParagraphStyle;
  marks: TextMark[];
  formatted: boolean;
}

const BOLD = 1;
const ITALIC = 2;

function normalizedRuns(runs: readonly DocxRun[]): { plain: string; marks: TextMark[]; formatted: boolean } {
  let plain = '';
  const flags: number[] = [];
  let pendingSpace = false;
  for (const run of runs) {
    const flag = (run.bold ? BOLD : 0) | (run.italic ? ITALIC : 0);
    for (let i = 0; i < run.text.length; i++) {
      const ch = run.text[i];
      if (/\s/.test(ch)) {
        if (plain) pendingSpace = true;
        continue;
      }
      if (pendingSpace) {
        plain += ' ';
        flags.push(0);
        pendingSpace = false;
      }
      plain += ch;
      flags.push(flag);
    }
  }
  const marks: TextMark[] = [];
  for (const [bit, name] of [[BOLD, 'bold'], [ITALIC, 'italic']] as const) {
    let start = -1;
    for (let i = 0; i <= flags.length; i++) {
      const on = i < flags.length && (flags[i] & bit) !== 0;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        marks.push({ start, end: i, [name]: true });
        start = -1;
      }
    }
  }
  return { plain, marks, formatted: flags.some((f) => f !== 0) };
}

function paragraphInfos(documentXml: string): ParagraphInfo[] {
  return allMatches(documentXml, /<w:p\b(?:[^>]*\/>|[^>]*>([\s\S]*?)<\/w:p>)/g).map((m) => {
    const body = m[1] ?? '';
    const runs = docxParagraphRuns(body);
    const style = styleCategory(/<w:pStyle w:val="([^"]+)"/.exec(body)?.[1] ?? '');
    const { plain, marks, formatted } = normalizedRuns(runs);
    return { text: docxParagraphText(body), plain, key: `${style}\u0001${norm(runsToMarkdown(runs))}`, style, marks, formatted };
  });
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

function lcsPairs(a: string[], b: string[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

const MAX_DIFF_CELLS = 4_000_000;

export function matchedPairs(a: string[], b: string[]): [number, number][] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const middle = midA.length * midB.length <= MAX_DIFF_CELLS ? lcsPairs(midA, midB) : [];
  return [
    ...Array.from({ length: pre }, (_, i): [number, number] => [i, i]),
    ...middle.map(([i, j]): [number, number] => [i + pre, j + pre]),
    ...Array.from({ length: suf }, (_, k): [number, number] => [a.length - suf + k, b.length - suf + k]),
  ];
}

type Labelled = ParagraphInfo & { label: string };

function replaceEdit(from: Labelled, to: ParagraphInfo): DocEdit {
  const edit: DocEdit = { type: 'replace', paragraph: from.label, find: from.text, replace: to.plain };
  if (from.style !== to.style) edit.style = to.style;
  if (from.formatted || to.formatted) edit.marks = to.marks;
  return edit;
}

function diffInfos(oldInfos: ParagraphInfo[], newInfos: ParagraphInfo[]): DocEdit[] | null {
  const olds: Labelled[] = oldInfos.map((p, index) => ({ ...p, label: `p${index + 1}` })).filter((p) => p.plain);
  const news = newInfos.filter((p) => p.plain);
  if (olds.length === 0) return null;

  const pairs = matchedPairs(olds.map((p) => p.key), news.map((p) => p.key));
  pairs.push([olds.length, news.length]);
  const edits: DocEdit[] = [];
  let oi = 0;
  let ni = 0;
  for (const [pi, pj] of pairs) {
    const dels = olds.slice(oi, pi);
    const ins = news.slice(ni, pj);
    const k = Math.min(dels.length, ins.length);
    for (let x = 0; x < k; x++) edits.push(replaceEdit(dels[x], ins[x]));
    for (let x = k; x < dels.length; x++) {
      edits.push({ type: 'delete', paragraph: dels[x].label, find: dels[x].text });
    }
    const extra = ins.slice(k).map((p) => p.plain);
    if (extra.length) {
      const anchor = k > 0 ? dels[k - 1] : oi > 0 ? olds[oi - 1] : null;
      if (anchor) {
        edits.push({ type: 'insertAfter', paragraph: anchor.label, find: anchor.text, text: extra.join('\n') });
      } else {
        const first = olds[pi];
        edits.push(replaceEdit(first, ins[k]));
        edits.push({ type: 'insertAfter', paragraph: first.label, find: first.text, text: [...extra.slice(1), first.text].join('\n') });
      }
    }
    oi = pi + 1;
    ni = pj + 1;
  }
  return edits;
}

const plainInfo = (text: string): ParagraphInfo => ({ text, plain: norm(text), key: `Normal\u0001${norm(text)}`, style: 'Normal', marks: [], formatted: false });

export function diffParagraphEdits(oldParagraphs: string[], newParagraphs: string[]): DocEdit[] | null {
  return diffInfos(oldParagraphs.map(plainInfo), newParagraphs.map(plainInfo));
}

export function diffDocumentXml(oldXml: string, newXml: string): DocEdit[] | null {
  return diffInfos(paragraphInfos(oldXml), paragraphInfos(newXml));
}

export function diffSheetEdits(current: WorkbookRead, rows: string[][]): SheetEdit[] {
  const sheet = current.sheets[0];
  if (!sheet) return [];
  const edits: SheetEdit[] = [];
  const seen = new Set<string>();
  rows.forEach((row, r) =>
    row.forEach((raw, c) => {
      const ref = cellRef(r, c);
      seen.add(ref);
      const from = shownContent(sheet.cells.get(ref));
      const to = raw.trim();
      if (!sameContent(from, to)) edits.push({ sheet: sheet.name, cell: ref, from, to });
    }),
  );
  sheet.cells.forEach((cell, ref) => {
    if (seen.has(ref)) return;
    const from = shownContent(cell);
    if (from !== '') edits.push({ sheet: sheet.name, cell: ref, from, to: '' });
  });
  return edits;
}

const fence = (lang: string, block: object) => '```' + lang + '\n' + JSON.stringify(block, null, 2) + '\n```';

async function readWholeWorkbook(bytes: Uint8Array): Promise<WorkbookRead> {
  const workbook = await readWorkbook(bytes, { maxCellsPerSheet: MAX_COMPARE_CELLS });
  if (isTruncated(workbook)) {
    throw new Error(`The spreadsheet has more than ${MAX_COMPARE_CELLS.toLocaleString('en-US')} cells in a sheet, which is too many to compare.`);
  }
  return workbook;
}

export type RewriteProposal =
  | { kind: 'suggest'; markdown: string; count: number }
  | { kind: 'unchanged' }
  | { kind: 'replace' };

export async function proposeArtifactRewrite(
  kind: DocKind,
  docId: string,
  currentBytes: Uint8Array,
  newContent: string,
  name: string,
): Promise<RewriteProposal> {
  if (kind === 'xlsx') {
    const current = await readWholeWorkbook(currentBytes);
    const edits = diffSheetEdits(current, parseCsv(newContent));
    if (edits.length === 0) return { kind: 'unchanged' };
    return { kind: 'suggest', markdown: fencedParts(SHEET_EDITS_LANG, docId, name, edits, MAX_SHEET_EDITS), count: edits.length };
  }

  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(currentBytes);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('The Word document has no body to compare against.');
  const edits = diffDocumentXml(xml, markdownToDocumentXml(unwrapMarkdownFence(newContent)).xml);
  if (!edits) {
    if (/<w:(drawing|pict|object|tbl)\b/.test(xml)) {
      throw new Error('The document only holds pictures or other objects, so the new version cannot be shown as suggestions. Edit it in the panel instead.');
    }
    return { kind: 'replace' };
  }
  if (edits.length === 0) return { kind: 'unchanged' };
  return { kind: 'suggest', markdown: fencedParts(DOC_EDITS_LANG, docId, name, edits, MAX_DOC_SUGGESTIONS), count: edits.length };
}

export const MAX_DOC_SUGGESTIONS = 200;

function fencedParts(lang: string, docId: string, name: string, edits: readonly object[], size: number): string {
  const parts: string[] = [];
  const total = Math.ceil(edits.length / size);
  for (let i = 0; i < edits.length; i += size) {
    const part = total > 1 ? ` (part ${i / size + 1} of ${total})` : '';
    parts.push(fence(lang, { docId, summary: `Updated version of "${name}"${part}`, edits: edits.slice(i, i + size) }));
  }
  return parts.join('\n\n');
}

function paragraphMarkdown(p: string, style: string, numbered: Map<string, number>): string {
  const text = runsToMarkdown(docxParagraphRuns(p));
  const heading = /^Heading([1-6])$/i.exec(style) ?? (/^Title$/i.test(style) ? [style, '1'] : null);
  if (heading) return text.trim() ? `${'#'.repeat(Number(heading[1]))} ${text.trim()}` : '';
  const num = /<w:numPr>[\s\S]*?<w:ilvl w:val="(\d+)"\/>[\s\S]*?<w:numId w:val="(\d+)"\/>/.exec(p);
  if (num) {
    const indent = '  '.repeat(Number(num[1]));
    if (num[2] === '1') return `${indent}- ${text}`;
    const key = `${num[2]}:${num[1]}`;
    const n = (numbered.get(key) ?? 0) + 1;
    numbered.set(key, n);
    return `${indent}${n}. ${text}`;
  }
  if (/^Quote$/i.test(style)) return `> ${text}`;
  if (/^Code$/i.test(style)) return '    ' + text;
  return text;
}

const tableCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

export function docxToMarkdown(documentXml: string): string {
  const numbered = new Map<string, number>();
  const blocks: string[] = [];
  for (const block of docxBlocks(documentXml)) {
    if ('table' in block) {
      const rows = block.table.map((row) => row.map(tableCell));
      if (!rows.length) continue;
      const cols = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ')} |`;
      blocks.push([line(rows[0]), `|${' --- |'.repeat(cols)}`, ...rows.slice(1).map(line)].join('\n'));
      continue;
    }
    const md = paragraphMarkdown(block.paragraph, block.style, numbered);
    if (md.trim()) blocks.push(md);
  }
  let out = '';
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    const tight = prev !== undefined &&
      ((/^\s*(-|\d+\.) /.test(prev) && /^\s*(-|\d+\.) /.test(b)) || (prev.startsWith('    ') && b.startsWith('    ')));
    out += i === 0 ? b : tight ? `\n${b}` : `\n\n${b}`;
  });
  return out;
}

const csvCell = (s: string) => (/[",\n\r]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export const MAX_CSV_CHARS = 2_000_000;

export function sheetToCsv(workbook: WorkbookRead): string {
  const sheet = workbook.sheets[0];
  if (!sheet) return '';
  let out = '';
  let lastRow = -1;
  for (const { row, cells } of cellsByRow(sheet)) {
    let line = '';
    let col = 0;
    for (const { col: c, cell } of cells) {
      const shown = csvCell(shownContent(cell));
      if (!shown) continue;
      if (line.length + c - col + shown.length > MAX_CSV_CHARS) throw new Error(SHEET_TOO_SPREAD);
      line += ','.repeat(c - col) + shown;
      col = c;
    }
    if (!line) continue;
    const gap = lastRow < 0 ? row : row - lastRow;
    if (out.length + gap + line.length > MAX_CSV_CHARS) throw new Error(SHEET_TOO_SPREAD);
    out += '\n'.repeat(gap) + line;
    lastRow = row;
  }
  return out;
}

const SHEET_TOO_SPREAD = 'This spreadsheet is too large or too spread out to rewrite as text.';

export async function docToArtifactText(kind: DocKind, bytes: Uint8Array): Promise<string> {
  if (kind === 'xlsx') return sheetToCsv(await readWholeWorkbook(bytes));
  const JSZip = (await import('jszip')).default;
  const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')?.async('string');
  return xml ? docxToMarkdown(xml) : '';
}
