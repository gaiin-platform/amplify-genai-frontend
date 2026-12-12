import type { DocMeta } from '@/services/docsService';

import { stripDocExtension } from './docKinds';

export const docNameFromFile = (fileName: string, untitled = 'Untitled document'): string => {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const name = stripDocExtension(base).trim();
  return (name || untitled).slice(0, 200);
};

export const formatSize = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export type LibraryEntry<A> = { kind: 'artifact'; item: A } | { kind: 'doc'; doc: DocMeta };

export function mergeDocsIntoArtifacts<A>(
  artifacts: A[],
  docs: DocMeta[],
  timeOf: (artifact: A) => { ms: number; exact: boolean } | undefined,
): LibraryEntry<A>[] {
  const docTime = (d: DocMeta) => {
    const t = Date.parse(d.updatedAt);
    return Number.isNaN(t) ? -Infinity : t;
  };
  const sortedDocs = [...docs].sort((a, b) => docTime(b) - docTime(a));
  const out: LibraryEntry<A>[] = [];
  let di = 0;
  for (const item of artifacts) {
    const t = timeOf(item);
    while (di < sortedDocs.length && (!t || !t.exact || docTime(sortedDocs[di]) > t.ms)) {
      out.push({ kind: 'doc', doc: sortedDocs[di++] });
    }
    out.push({ kind: 'artifact', item });
  }
  while (di < sortedDocs.length) out.push({ kind: 'doc', doc: sortedDocs[di++] });
  return out;
}
