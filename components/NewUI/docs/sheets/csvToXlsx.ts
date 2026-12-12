import Papa from 'papaparse';

import { rowsToXlsxBytes } from '../blankXlsx';

export function parseCsv(text: string): string[][] {
  const cleaned = (text ?? '').replace(/^\s*```[\w-]*[ \t]*\r?\n/, '').replace(/\n\s*```\s*$/, '');
  const firstLine = cleaned.split('\n', 1)[0] ?? '';
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const parsed = Papa.parse<string[]>(cleaned, { skipEmptyLines: false, header: false, delimiter });
  const rows = (parsed.data as string[][]).map((row) => row.map((cell) => (cell ?? '').toString()));
  const isBlank = (row: string[]) => row.every((cell) => cell === '');
  while (rows.length && isBlank(rows[rows.length - 1])) rows.pop();
  return rows.map((row) => (isBlank(row) ? [] : row));
}

export const csvToXlsxBytes = (csv: string, sheetName?: string): Promise<Uint8Array> =>
  rowsToXlsxBytes(parseCsv(csv), sheetName);
