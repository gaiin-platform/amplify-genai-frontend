import JSZip from 'jszip';

import { escapeXml as esc } from './ooxml';
import { cellRef } from './sheets/xlsxRead';

const MAX_COL_WIDTH = 60;
const MIN_COL_WIDTH = 8;
const NUMBER = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const MAX_EXACT_DIGITS = 15;

export function storesAsNumber(value: string): boolean {
  if (!NUMBER.test(value)) return false;
  const [mantissa] = value.replace(/^-/, '').split(/[eE]/);
  const [whole, fraction = ''] = mantissa.split('.');
  if (whole.length > 1 && whole.startsWith('0')) return false;
  if (whole.length > MAX_EXACT_DIGITS) return false;
  if ((whole + fraction).replace(/^0+/, '').replace(/0+$/, '').length > MAX_EXACT_DIGITS) return false;
  return Number.isFinite(Number(value));
}

export const sheetNameFrom = (name: string): string =>
  (name || '').replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31).trim() || 'Sheet1';

function cellXml(ref: string, raw: string, header: boolean, strings: string[], index: Map<string, number>): string {
  const style = header ? ' s="1"' : '';
  const value = raw.trim();
  if (!header && value.length > 1 && value.startsWith('=')) {
    return `<c r="${ref}"${style}><f>${esc(value.slice(1))}</f></c>`;
  }
  if (!header && storesAsNumber(value)) return `<c r="${ref}"${style}><v>${Number(value)}</v></c>`;
  if (raw === '') return '';
  let i = index.get(raw);
  if (i === undefined) {
    i = strings.length;
    strings.push(raw);
    index.set(raw, i);
  }
  return `<c r="${ref}"${style} t="s"><v>${i}</v></c>`;
}

export async function rowsToXlsxBytes(rows: string[][], sheetName = 'Sheet1'): Promise<Uint8Array> {
  const strings: string[] = [];
  const index = new Map<string, number>();
  const cols = Math.max(1, ...rows.map((r) => r.length));

  const sheetRows = rows
    .map((row, r) => {
      const cells = row.map((cell, c) => cellXml(cellRef(r, c), cell, r === 0, strings, index)).join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');

  const widths = Array.from({ length: cols }, (_, c) => {
    const longest = Math.max(0, ...rows.slice(0, 200).map((row) => (row[c] ?? '').length));
    return Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, longest + 2));
  });
  const colsXml = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const freeze = rows.length > 1
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  const lastRef = cellRef(Math.max(1, rows.length) - 1, cols - 1);

  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${esc(sheetNameFrom(sheetName))}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastRef}"/>${freeze}<sheetFormatPr defaultRowHeight="15"/>${colsXml}
  <sheetData>${sheetRows}</sheetData>
</worksheet>`);
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings
    .map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`)
    .join('')}</sst>`);
  zip.file('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export const blankXlsxBytes = (): Promise<Uint8Array> => rowsToXlsxBytes([]);
