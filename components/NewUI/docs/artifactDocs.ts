import { createDoc, findDocForSource, getDoc, saveDocVersion, type DocMeta, type Result } from '@/services/docsService';
import { resolveNUIType } from '@/types/artifacts';

import { DOC_KINDS, stripDocExtension, type DocKind } from './docKinds';
import { docIdBySource, findSourceDoc } from './openAttachment';

export const artifactSourceKey = (artifactId: string) => `artifact:${artifactId}`;
export const artifactDocId = (artifactId: string | undefined): string | undefined =>
  artifactId ? docIdBySource.get(artifactSourceKey(artifactId)) : undefined;

export const artifactDocKind = (type: string | undefined | null): DocKind | null => {
  const nui = resolveNUIType(type ?? '');
  if (nui === 'document') return 'docx';
  if (nui === 'spreadsheet') return 'xlsx';
  return null;
};

export const unwrapMarkdownFence = (text: string): string => {
  const m = /^\s*```(?:markdown|md)?[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(text ?? '');
  return m && !m[1].includes('\n```') ? m[1] : text ?? '';
};

export const docNameForArtifact = (name: string | undefined, kind: DocKind): string => {
  const base = stripDocExtension((name ?? '').replace(/\.(md|markdown|txt|csv|tsv)$/i, '')).trim();
  return (base || DOC_KINDS[kind].untitled).slice(0, 200);
};

export async function artifactFileBytes(kind: DocKind, content: string, name: string): Promise<Uint8Array> {
  if (kind === 'xlsx') {
    const { csvToXlsxBytes } = await import('./sheets/csvToXlsx');
    return csvToXlsxBytes(content, name);
  }
  const { markdownToDocxBytes } = await import('./markdownToDocx');
  return markdownToDocxBytes(unwrapMarkdownFence(content));
}

export interface ArtifactLike {
  artifactId: string;
  name?: string;
  type?: string;
}

export interface ArtifactDocDeps {
  find?: typeof findDocForSource;
  create?: typeof createDoc;
  save?: typeof saveDocVersion;
  get?: typeof getDoc;
  toBytes?: typeof artifactFileBytes;
  propose?: (kind: DocKind, docId: string, bytes: Uint8Array, content: string, name: string) => Promise<import('./artifactRewrite').RewriteProposal>;
}

export interface ArtifactDoc {
  docId: string;
  kind: DocKind;
  created: boolean;
  suggestions?: string;
  unchanged?: boolean;
}

const defaultPropose: NonNullable<ArtifactDocDeps['propose']> = async (...args) =>
  (await import('./artifactRewrite')).proposeArtifactRewrite(...args);

export async function docForArtifact(
  artifact: ArtifactLike,
  content: string,
  options: { update?: boolean } = {},
  deps: ArtifactDocDeps = {},
): Promise<Result<ArtifactDoc>> {
  const find = deps.find ?? findDocForSource;
  const create = deps.create ?? createDoc;
  const save = deps.save ?? saveDocVersion;
  const get = deps.get ?? getDoc;
  const propose = deps.propose ?? defaultPropose;
  const toBytes = deps.toBytes ?? artifactFileBytes;

  const kind = artifactDocKind(artifact.type);
  if (!kind) return { success: false, message: 'This kind of artifact opens in the artifact viewer.' };
  const key = artifactSourceKey(artifact.artifactId);
  const name = docNameForArtifact(artifact.name, kind);
  const remember = (doc: DocMeta, created: boolean) => {
    docIdBySource.set(key, doc.docId);
    return { success: true as const, data: { docId: doc.docId, kind: (doc.type ?? kind) as DocKind, created } };
  };

  const existing = await findSourceDoc(key, find);
  if (existing && !options.update) return remember(existing, false);

  const build = async (): Promise<Result<Uint8Array>> => {
    try {
      return { success: true, data: await toBytes(kind, content, name) };
    } catch (e) {
      return { success: false, message: `Could not turn the artifact into a ${DOC_KINDS[kind].shortLabel.toLowerCase()}. ${(e as Error).message}` };
    }
  };

  if (existing) {
    let bytes: Uint8Array | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await get(existing.docId);
      if (!current.success) return current;
      let proposal: import('./artifactRewrite').RewriteProposal;
      try {
        proposal = await propose((current.data.doc.type ?? kind) as DocKind, existing.docId, current.data.bytes, content, current.data.doc.name);
      } catch (e) {
        return { success: false, message: `Could not compare the new version with the ${DOC_KINDS[kind].shortLabel.toLowerCase()}. ${(e as Error).message}` };
      }
      if (proposal.kind === 'suggest') {
        const done = remember(current.data.doc, false);
        return { ...done, data: { ...done.data, suggestions: proposal.markdown } };
      }
      if (proposal.kind === 'unchanged') {
        const done = remember(current.data.doc, false);
        return { ...done, data: { ...done.data, unchanged: true } };
      }
      if (!bytes) {
        const built = await build();
        if (!built.success) return built;
        bytes = built.data;
      }
      const saved = await save(existing.docId, current.data.doc.latestVersion + 1, bytes, 'ai');
      if (saved.success) return remember(saved.data.doc, false);
      if (saved.code !== 'conflict' || attempt > 0) return saved;
    }
    return { success: false, message: 'The document kept changing. Try again.' };
  }

  const built = await build();
  if (!built.success) return built;
  const bytes = built.data;

  const created = await create(name, bytes, 'ai-create', kind, key);
  if (!created.success) return created;
  return remember(created.data.doc, !(created.data as { existing?: boolean }).existing);
}

export async function currentArtifactDocText(
  artifact: ArtifactLike,
  deps: Pick<ArtifactDocDeps, 'find' | 'get'> = {},
): Promise<string | null> {
  const kind = artifactDocKind(artifact.type);
  if (!kind) return null;
  const find = deps.find ?? findDocForSource;
  const get = deps.get ?? getDoc;
  try {
    const docId = artifactDocId(artifact.artifactId) ?? (await findSourceDoc(artifactSourceKey(artifact.artifactId), find))?.docId;
    if (!docId) return null;
    const current = await get(docId);
    if (!current.success) return null;
    const { docToArtifactText } = await import('./artifactRewrite');
    return await docToArtifactText((current.data.doc.type ?? kind) as DocKind, current.data.bytes);
  } catch {
    return null;
  }
}
