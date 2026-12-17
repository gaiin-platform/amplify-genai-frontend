export type DocKind = 'docx' | 'xlsx' | 'pptx';

export interface DocKindInfo {
  kind: DocKind;
  extension: string;
  mime: string;
  label: string;
  shortLabel: string;
  untitled: string;
}

export const DOC_KINDS: Record<DocKind, DocKindInfo> = {
  docx: {
    kind: 'docx',
    extension: 'docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    label: 'Word document',
    shortLabel: 'Document',
    untitled: 'Untitled document',
  },
  xlsx: {
    kind: 'xlsx',
    extension: 'xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    label: 'Excel spreadsheet',
    shortLabel: 'Spreadsheet',
    untitled: 'Untitled spreadsheet',
  },
  pptx: {
    kind: 'pptx',
    extension: 'pptx',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    label: 'PowerPoint presentation',
    shortLabel: 'Presentation',
    untitled: 'Untitled presentation',
  },
};

export const ALL_KINDS: DocKind[] = ['docx', 'xlsx', 'pptx'];

export const kindOfDoc = (doc: { type?: string | null }): DocKind =>
  doc.type && doc.type in DOC_KINDS ? (doc.type as DocKind) : 'docx';

export function kindOfFile(file: { name?: string | null; type?: string | null }): DocKind | null {
  const mime = (file.type ?? '').toLowerCase();
  for (const k of ALL_KINDS) if (mime === DOC_KINDS[k].mime) return k;
  const name = (file.name ?? '').toLowerCase();
  for (const k of ALL_KINDS) if (name.endsWith(`.${DOC_KINDS[k].extension}`)) return k;
  return null;
}

export const ACCEPT_ALL = ALL_KINDS.flatMap((k) => [`.${DOC_KINDS[k].extension}`, DOC_KINDS[k].mime]).join(',');

export const stripDocExtension = (name: string): string =>
  name.replace(new RegExp(`\\.(${ALL_KINDS.map((k) => DOC_KINDS[k].extension).join('|')})$`, 'i'), '');
